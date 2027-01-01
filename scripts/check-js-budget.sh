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
# The only public page with a component of its own in the browser (slice 90).
check_html_file "/ajuda" ".next/server/app/ajuda.html"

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
# A random port can already be taken on the runner (EADDRINUSE on
# 32824 failed a PR's CI once): when the server dies of that, try another
# port, up to three times, instead of failing the budget.
ready=0
SERVER_PID=
trap 'kill $SERVER_PID 2>/dev/null; wait $SERVER_PID 2>/dev/null' EXIT
for _attempt in 1 2 3; do
  PORT=$((30000 + RANDOM % 10000))
  npx next start -p "$PORT" >/tmp/check-js-budget-server.log 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 30); do
    if curl -sS -o /dev/null "http://localhost:$PORT/" 2>/dev/null; then ready=1; break; fi
    kill -0 "$SERVER_PID" 2>/dev/null || break
    sleep 1
  done
  [ "$ready" -eq 1 ] && break
  grep -q EADDRINUSE /tmp/check-js-budget-server.log || break
  wait "$SERVER_PID" 2>/dev/null || true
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

# ---------------------------------------------------------------------
# Signed-in routes (slice 73, decision 10). Without a session they redirect
# to /entrar, so their HTML cannot be fetched here; the build's own
# manifests list what each route loads (scripts/route-chunks.mjs). Before
# trusting that, check it gives exactly the chunks the rendered HTML of a
# public route carries; if Next changes its manifests, this fails loudly
# instead of measuring the wrong thing.
# ---------------------------------------------------------------------
echo
echo "── signed-in routes (measured from the build's route manifests) ──"
same_as_html() {
  local route="$1" path="$2"
  local html; html=$(mktemp)
  curl -sS -o "$html" "http://localhost:$PORT$path"
  if ! diff -q <(node scripts/route-chunks.mjs "$route") \
                <(grep -oE '/_next/static/chunks/[a-zA-Z0-9_.-]+\.js' "$html" | sort -u | sed 's#/_next/static/chunks/##') >/dev/null; then
    echo "::error::scripts/route-chunks.mjs disagrees with the HTML of $path — the manifest format changed; fix the script before trusting the signed-in figures"
    FAIL=1
  fi
  rm -f "$html"
}
same_as_html "/procurar"           "/procurar"
same_as_html "/fornecedor/[slug]"  "/fornecedor/salao-horizonte-talatona"

check_manifest_route() {
  local route="$1"
  local chunks
  if ! chunks=$(node scripts/route-chunks.mjs "$route"); then
    echo "::error::$route — no build manifest; was the route renamed?"
    FAIL=1
    return
  fi
  local total=0
  for f in $chunks; do
    total=$((total + $(chunk_size "$f")))
  done
  report "$route" "$total"
}
check_manifest_route "/conta"
check_manifest_route "/conta/projectos/[id]"
check_manifest_route "/reservas/[id]"
check_manifest_route "/painel"
check_manifest_route "/painel/[providerId]"
check_manifest_route "/painel/[providerId]/calendario"
check_manifest_route "/painel/[providerId]/reservas"
check_manifest_route "/painel/[providerId]/servicos"
check_manifest_route "/painel/[providerId]/espacos"
check_manifest_route "/painel/[providerId]/documentos"
check_manifest_route "/painel/[providerId]/dados"
check_manifest_route "/painel/[providerId]/reservas/[bookingId]"
check_manifest_route "/admin"
check_manifest_route "/admin/estado"
check_manifest_route "/admin/configuracao"

exit $FAIL
