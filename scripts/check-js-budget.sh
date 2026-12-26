#!/usr/bin/env bash
# =====================================================================
# The route JS budget CLAUDE.md claims — "Route JS budget is 180KB...
# CI fails the build on either" — was never actually checked by CI. It
# checked that no secret reached the client bundle, and stopped there.
# Found doing a launch-hardening pass: every page measured, static or
# dynamic, sits at 169–175KB gzipped, almost entirely the shared React /
# Next.js runtime — meaning any route has 5–11KB of headroom before a
# single line of page-specific code, and nothing was catching a
# regression past that.
#
# Static pages are measured straight off disk — the prerendered HTML
# under .next/server/app already lists every chunk it needs, no server
# required. Dynamic pages need a live one; this script starts `next
# start` itself, with DATABASE_URL if the caller has one (CI's database
# job does, from its seeded test database — the seed includes
# 'salao-horizonte-talatona'), and skips the dynamic pass entirely
# without one rather than fail on an unrelated missing prerequisite.
#
#   npm run build && ./scripts/check-js-budget.sh
#   DATABASE_URL=... ./scripts/check-js-budget.sh   # also checks dynamic routes
# =====================================================================
set -uo pipefail

BUDGET_BYTES=$((180 * 1024))
FAIL=0

if [ ! -d .next/static/chunks ]; then
  echo "::error::.next/static/chunks not found — run 'npm run build' first" >&2
  exit 1
fi

# gzip -c on the built asset is what a real server serves compressed
# content as, at minimum — Vercel's edge additionally offers brotli,
# which only shrinks this further, so gzip is the honest worst case.
chunk_size() {
  gzip -c ".next/static/chunks/$1" 2>/dev/null | wc -c | tr -d ' '
}

# A static page that is no longer prerendered is not "nothing to check":
# it has become dynamic, and is measured from the live server below.
# Skipping it silently measured nothing and passed (slice 51).
STATIC_MISSING=()
check_html_file() {
  local label="$1" html_file="$2"
  if [ ! -f "$html_file" ]; then
    echo "  (not prerendered: $label is measured as a dynamic route below)"
    STATIC_MISSING+=("$label")
    return
  fi
  local total=0
  for f in $(grep -oE '/_next/static/chunks/[a-zA-Z0-9_.-]+\.js' "$html_file" | sort -u | sed 's#/_next/static/chunks/##'); do
    total=$((total + $(chunk_size "$f")))
  done
  report "$label" "$total"
}

report() {
  local label="$1" total="$2"
  local kb=$((total / 1024))
  if [ "$total" -gt "$BUDGET_BYTES" ]; then
    echo "::error::$label — ${kb}KB gzipped, over the 180KB budget"
    FAIL=1
  else
    local headroom=$(( (BUDGET_BYTES - total) / 1024 ))
    echo "  PASS: $label — ${kb}KB gzipped (${headroom}KB headroom)"
  fi
}

echo "── static routes (measured from the prerendered build output) ──"
check_html_file "/termos"        ".next/server/app/termos.html"
check_html_file "/privacidade"   ".next/server/app/privacidade.html"
check_html_file "/cancelamento"  ".next/server/app/cancelamento.html"
check_html_file "/condicoes-fornecedores" ".next/server/app/condicoes-fornecedores.html"
check_html_file "/cookies"       ".next/server/app/cookies.html"
check_html_file "/regras-de-conteudo" ".next/server/app/regras-de-conteudo.html"

if [ -z "${DATABASE_URL:-}" ]; then
  echo
  echo "── dynamic routes: skipped, no DATABASE_URL ──"
  if [ ${#STATIC_MISSING[@]} -gt 0 ]; then
    echo "::error::not measured at all without DATABASE_URL: ${STATIC_MISSING[*]}"
    exit 1
  fi
  exit $FAIL
fi

echo
echo "── dynamic routes (measured against a live server) ──"
PORT=$((30000 + RANDOM % 10000))
npx next start -p "$PORT" >/tmp/check-js-budget-server.log 2>&1 &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null; wait $SERVER_PID 2>/dev/null' EXIT

ready=0
for _ in $(seq 1 30); do
  if curl -sS -o /dev/null "http://localhost:$PORT/" 2>/dev/null; then ready=1; break; fi
  sleep 1
done
if [ "$ready" -eq 0 ]; then
  echo "::error::the local server never came up on port $PORT — see /tmp/check-js-budget-server.log"
  cat /tmp/check-js-budget-server.log >&2
  exit 1
fi

check_live_route() {
  local label="$1" path="$2"
  local html; html=$(mktemp)
  # The status matters: a renamed slug or a crashing page used to be
  # measured as the 404 or 500 page, which is small, and passed.
  local status; status=$(curl -sS -o "$html" -w '%{http_code}' "http://localhost:$PORT$path")
  if [ "$status" != "200" ]; then
    echo "::error::$label — HTTP $status, expected 200. Nothing was measured."
    FAIL=1
    rm -f "$html"
    return
  fi
  local total=0
  for f in $(grep -oE '/_next/static/chunks/[a-zA-Z0-9_.-]+\.js' "$html" | sort -u | sed 's#/_next/static/chunks/##'); do
    total=$((total + $(chunk_size "$f")))
  done
  rm -f "$html"
  report "$label" "$total"
}

for missing in ${STATIC_MISSING[@]+"${STATIC_MISSING[@]}"}; do
  check_live_route "$missing" "$missing"
done
check_live_route "/"                                     "/"
check_live_route "/procurar"                              "/procurar"
check_live_route "/fornecedor/salao-horizonte-talatona"   "/fornecedor/salao-horizonte-talatona"
# The landing pages (slice 77): the shared base only. Both are seeded:
# Eventos has every demo venue, Salões de festas has one in Talatona.
check_live_route "/categorias/eventos"                    "/categorias/eventos"
check_live_route "/categorias/saloes-de-festas/talatona"  "/categorias/saloes-de-festas/talatona"

exit $FAIL
