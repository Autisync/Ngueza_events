# Slice 58b — security hardening after slice 58

**Status:** in review.
**Migration:** `supabase/migrations/0064_report_mail_ip_limit.sql` (after 0063, slice 58).
**Owner decisions:** 17 December 2026. Visitor report confirmation emails get
a separate per-IP limit that counts only emails actually sent, held in the
database next to the mailbox limit. Suggested numbers: 3 an hour, 10 a day.

**Changes for visitors, clients and parceiros:** none on screen. The
`/denunciar` form looks and answers exactly as in slice 58. Fewer
confirmation emails go out from one sender. Analytics no longer records
secret links.

Three pieces of work, one branch:

1. A per-IP allowance of report confirmation **mails sent** (0064).
2. Vercel Web Analytics and Speed Insights redact every secret in a URL
   before anything leaves the browser.
3. Dependabot alert #49 (vite, critical) and the other open advisories.

## The problem

- **The visitor form could still be used to send mail to anyone.** 0063 caps
  what one *mailbox* receives (3 attempts an hour, 10 a day) and the server
  caps what one *IP* attempts (`report:ip:h` / `:d`, 10 and 40). Nothing
  capped how many *different* addresses one sender could have NGUEZA mail.
  One IP typing a fresh address each time got up to 10 mails an hour and 40
  a day sent from `ngueza.co.ao` to people who never asked. That spends the
  domain's sending reputation and makes NGUEZA a spam relay.
- **Analytics recorded secrets.** `app/layout.tsx` mounted `<Analytics />`
  and `<SpeedInsights />` with no `beforeSend`. Both send the page's full
  URL to Vercel. Some NGUEZA URLs carry something that can be replayed:
  - path segments: `/confirmar/<token>` (confirms a newsletter address) and
    `/cancelar/<token>` (unsubscribes it);
  - query parameters: `/denunciar/confirmar?token=…` (files a visitor's
    report), a PKCE `?code=`, `?token_hash=`;
  - the fragment: Supabase sends sessions as `#access_token=…&refresh_token=…`
    to `/nova-palavra-passe` (password recovery), `/auth/google` and, after
    an email confirmation, the site root;
  - redirect parameters (`?next=…`) whose value is one of the above.
  Administrator pages also carry people's data in the query (the console's
  search by email or phone, list cursors).
- **Dependabot #49:** vite 7.0.0–7.3.7 has a critical flaw: anyone who can
  reach a running dev server can read or run files on it. vite is in the
  dev and test toolchain only (vitest, `@sentry/cloudflare`), so production
  never shipped it, but a dev server on a shared network was exposed.
  `npm audit` also reported semver 6.3.1 and 7.8.5 (ReDoS,
  GHSA-rfgr-cjwv-66j6; lint toolchain only).

## Decisions

1. **The per-IP mail allowance lives in the database, in the same call as
   the mailbox allowance.** `request_report_confirmation()` takes an 8th
   parameter, `p_ip text default null`. The 7-argument function is dropped,
   so only one exists. It still answers `(outcome, send_mail)`:
   `send_mail` is true only when the mailbox has allowance left (as in 0063)
   **and** the IP has had fewer than 3 mails this hour and fewer than 10
   today. Only a call that answers `send_mail = true` counts toward the IP.
   An attempt on a spent mailbox, or from an IP that already had its mails,
   costs that IP nothing.
   - **Numbers in one place each side, held equal by tests.**
     `REPORT_RULES.mailPerIpHour` / `mailPerIpDay` (`lib/report-labels.ts`)
     and `LIMITS.reportMailIpHour` / `reportMailIpDay`
     (`lib/rate-limit.ts`, buckets `report:mailip:h` / `report:mailip:d`).
     These two must agree with the function's literals. The SQL test pins
     the literals (3 and 10); the integration test asserts that the two TS
     constants agree and drives the function to both numbers through
     `REPORT_RULES` (the hour by sending, the day by seeding its window one
     short), so changing either side alone fails a test.
   - **Same bucket format as everything else.** Rows go in
     `rate_limit_hits` (0036). The key is the one `lib/rate-limit.ts`
     `rateLimitKey()` gives, which is now exported for this: sha256 of
     bucket, a zero byte, and the trimmed, lower-cased value. The table
     never holds a raw address. `prune_rate_limits()` (the existing job)
     removes windows older than a day.
   - **Two windows checked and counted in one locked step**, not
     `rate_limit_hit()` twice. Counting the hour and then finding the day
     spent would charge the hour for a mail that never went. Both IP
     windows are created if new (hits 0), locked `for update`, read, and
     then both updated (by 1 or by 0). Locks are always taken in the same
     order (mailbox hour, mailbox day, IP hour, IP day), so two calls never
     deadlock.
2. **No oracle, as in slice 58.** Every call runs the same statements
   whatever the mailbox's and the IP's state. The report is held either
   way, the visitor sees `pending` with the same status, cookies and body,
   and the mail still goes after the response (`after()`). The function is
   still `service_role` only.
3. **A missing IP is not a free pass.** `clientIp()` returns null when
   neither `x-real-ip` nor `x-forwarded-for` is present. The database maps
   null or blank to the key `unknown`: **one allowance shared by every
   request without an IP**. On Vercel the edge always sets `x-real-ip`, so
   in production a request without an IP is misrouted (or a local dev
   server). Sharing one small allowance means stripping the header gets an
   attacker nothing. At worst it stops mail for others in the same state,
   and it never sends more than 3 an hour. The alternative, refusing to
   mail at all without an IP, would break local development and change
   nothing in production. (The attempt limit in `lib/rate-limit.ts allow()`
   still skips a request with no IP, as before; that limit is visible and
   not about mail.)
4. **Analytics: redact in the browser, before sending.** `lib/telemetry.ts`
   is pure and client-safe. `app/Telemetry.tsx` (a client component, because
   a function cannot cross from the server layout) passes `redactTelemetry`
   to both `<Analytics beforeSend>` and `<SpeedInsights beforeSend>`. The
   rules:
   - the fragment is always dropped;
   - a secret path segment becomes its route name (`/cancelar/[token]`);
   - a secret parameter's value becomes `redacted` (`token`, `token_hash`,
     `code`, `state`, `nonce`, `otp`, every `*_token`, `key`, `secret`,
     `signature`, `password`, `email`, …; names are matched case-insensitively);
   - a redirect parameter (`next`, `redirect`, `redirect_to`, `return_to`,
     …) is redacted as a URL of its own, up to 3 levels deep, and dropped
     whole beyond that;
   - an `/admin` page keeps no query;
   - a URL that cannot be parsed is not sent at all.
   **The list is held to the code:** `tests/unit/telemetry.test.ts` walks
   `app/` and fails if any dynamic route segment or any query parameter the
   code writes (in `app/` or `lib/`) is not classified as secret, redirect
   or public. A new token route fails the build until someone classifies it.
5. **Dependencies.** vite 7.3.7 → 7.3.8 (same dependency set, so only the
   lock entry moves); semver 6.3.1 → 6.3.2 and 7.8.5 → 7.8.6. On 17 December
   2026 `gh api …/dependabot/alerts?state=open` listed only #49, and
   `npm audit` reports 0 vulnerabilities after the change.

## Accepted trade-offs

- **Carrier NAT.** Angolan mobile networks put many people behind one IP.
  Ten confirmation mails a day per IP could, in principle, stop an honest
  visitor's mail on a busy carrier address. It is still the right default:
  reporting as a visitor is rare, a signed-in account with a confirmed email
  reports without mail and without this limit, and the alternative is an
  open mail relay. If it bites, raise the numbers in a new migration (the
  three places named in decision 1).
- **The `unknown` key can be spent by others.** See decision 3. In
  production it is never reached through Vercel's edge.
- **What the IP's count says about a mailbox.** Because only mails that go
  are counted, whether an attempt was mailed is visible later through the
  sender's own IP allowance: from one IP, try a stranger's address, then
  three of your own, and count what arrives. Three means the stranger's
  attempt was not mailed, so that address had at least 3 attempts this hour
  (or 10 today). Slice 58 kept the mailbox's state out of the answer and
  its timing; this is a slower, indirect way to read it. Accepted because:
  - it is what the owner chose (17 December 2026: count only mails sent).
    The fix, charging the IP whenever the IP allows whatever the mailbox
    says, makes the IP limit a limit on attempts, which the owner did not
    choose;
  - each probe costs the prober one of their own 3 mails an hour, and
    reveals one bit: "at least 3 attempts on this address this hour" (or
    10 today);
  - to learn that the real person used the form once, the prober first has
    to spend the mailbox down from other IPs, which mails that person the
    confirmation links and warns them.
  Recorded as an open question for the owner in the PR.
- **"Sent" means "the database decided to mail".** The IP is charged in
  the same transaction that decides, before the mail goes (after the
  response, `after()`). A mail the mailer then fails to deliver, or an
  `after()` task that dies, still costs the IP its allowance. Giving it
  back would need a second database call on the mail path for a rare
  failure, and the mailer logs every failure.
- **IPv6 rotation.** The key is the whole address. A client holding an
  IPv6 /64 could rotate addresses for a fresh allowance each time. On 18
  December 2026 `ngueza.co.ao` publishes an A record and no AAAA (`dig`),
  so no visitor reaches the site over IPv6 and the key is always an IPv4
  address. If IPv6 is ever switched on, every IP limit (sign-in, sign-up,
  reset, waitlist, help, reports, report mail) should key an IPv6 address
  on its /64, in one place (`clientIp` or a key function beside it); that
  is a change to all limits, not to this one.
- **Hot rows.** Every call from one IP locks that IP's two rows for the
  length of one short transaction. That is the point: it is what stops
  simultaneous requests from all reading "2 sent".

## Rollout

**Apply 0064 immediately before the deploy.** That order is safe; the
other breaks the visitor form until 0064 is applied. Keep the gap between
the two to minutes and out of a busy hour: in it, every visitor report on
the site shares the one `unknown` allowance (below).

- The build deployed today calls `request_report_confirmation` with 7
  arguments. After 0064 that still resolves to the new function (the 8th
  parameter has a default), and those requests share the `unknown`
  allowance until the deploy: at most 3 confirmation mails an hour, and 10
  that day, for every visitor together. A visitor past that is told
  `pending` as ever but gets no mail, so that report can never be confirmed
  (the sweep deletes it at expiry); they can report again after the
  deploy. `tests/migration-0064.sh` runs main's own call before and after.
- The new build passes 8 arguments and needs 0064. Before it, the visitor
  form would fail with a server error.

1. `./scripts/live-migration-status.sh` shows `0064  EM FALTA`.
2. `./scripts/apply-migrations-from.sh 0064 0064`; the status then shows
   `0064  aplicada`, meaning the 8-argument function exists and the
   7-argument one is gone. No table changes; the counters of 0063 (mailbox)
   keep counting, and a link mailed before 0064 still confirms.
3. Deploy straight away (promote the build that was ready before step 2).
   Analytics begins sending redacted URLs at once; nothing to
   configure in Vercel.

To reverse the limit: a new migration that re-creates the function without
the IP check. The analytics redaction is code only.

## What the owner/lawyer must add (not written here)

Legal text is a person's job (CLAUDE.md, "never automate"). Nothing legal
was touched. For the Privacy text, the owner may want to state:

- that NGUEZA keeps, for up to a day, a one-way hash of the IP address that
  asked for a report confirmation email, to limit abuse of the form;
- that the analytics NGUEZA uses (Vercel Web Analytics and Speed Insights)
  record pages visited with secret links and personal data removed from the
  address.

## Acceptance

- [x] `request_report_confirmation(…, p_ip)` is the only function by that
      name; `service_role` only (`tests/sql/06_function_grants.sql`,
      `tests/sql/21_reports.sql`, `tests/migration-0064.sh`).
- [x] One IP gets 3 mails an hour and 10 a day; the 4th (or 11th) attempt is
      answered `pending`, held, and not mailed (SQL, integration).
- [x] Only mails that go are counted: an attempt on a spent mailbox costs
      the IP nothing (SQL, integration); a refused day does not charge the
      hour (SQL, integration).
- [x] Both numbers are held to `REPORT_RULES` against the function itself:
      the hour by sending 3 + 2, the day by seeding its window at
      `mailPerIpDay - 1` and seeing one mail, then none (integration).
- [x] The key is the one `lib/rate-limit.ts` gives: the integration test
      reads the row under `rateLimitKey(bucket, ip)`; the SQL test checks
      whitespace and IPv6 case.
- [x] A missing IP (null, blank, or the old 7-argument call) shares one
      allowance under `unknown` (SQL, integration, migration rehearsal).
- [x] A refused report (bad target, reason or detail) touches no counter.
- [x] The answer is the same, and no mail task is queued during the
      response, whether or not the IP is spent (integration).
- [x] 20 simultaneous requests from one IP: all 20 held, exactly 3 mailed,
      counters 3/3 (`tests/concurrency-reports.sh`).
- [x] Applying 0064 over a database with a pending report and 0063 counters
      keeps both working (`tests/migration-0064.sh`); status line in
      `scripts/live-migration-status.sh`.
- [x] Every secret route and parameter is redacted, unit-tested one by one
      (newsletter confirm and unsubscribe, report confirmation, password
      recovery fragment and code, Google callback fragment, code and state,
      root fragment, token_hash, `next` carrying a token, admin queries,
      email in any query, capitalised names, unparseable URLs, deep nesting).
- [x] The sweep of `app/` fails on any unclassified dynamic segment or query
      parameter; the layout mounts analytics only through the wrapper.
- [x] vite 7.3.8, semver patched; `npm audit`: 0 vulnerabilities; no other
      open Dependabot alert.
- [x] Gates: typecheck, lint, test:unit, test:integration, db:test green;
      route JS within 180KB (177KB, 2KB headroom on every measured route).

Also on this branch: `tests/integration/booking.test.ts` «completes
confirmed bookings a day after they end» inserted a booking at
`now() - 3 days`, which collides with the demo seed's booking of the same
salão on 15 December 2026 for two days of the calendar (17–18 Dec) and
failed every run on main during them. It now uses a fixed date in 2021.

## Hand check at 390px

17 December 2026, against a local database seeded with migrations,
reference and demo data (`ngz_mailip_dev`), a dev server on port 3064 with
every Supabase, mail and image key blank and mail going to a local outbox
file. No sign-in was needed: every screen here is a visitor's. Viewport
emulated at 390×844 in the app's browser pane; facts read as page text and
measured in the page. Server, outbox and database were removed afterwards.

- **Visitor reports a parceiro, four times from one IP**, four fresh
  addresses (`visitante1…4@exemplo.ao`): each time the same «Confirme no seu
  email — Enviámos um link para …» page (`r=pendente`), each POST answered
  200 in about 100ms. The outbox held **3** mails (1, 2, 3); the database
  held **4** pending reports; `report:mailip:h` and `:d` held 3, while
  `report:ip:h` / `:d` (attempts) held 4.
- **The first link still confirms:** opening it and pressing «Confirmar
  denúncia» gave «Denúncia confirmada». No horizontal scroll
  (`scrollWidth` 390).
- **Analytics redaction, read from the SDKs' debug log** (in development
  both log every event instead of sending it). The page's `console.log` was
  wrapped and each URL below opened by client-side navigation. Every
  `[view]` event was checked for the raw secret (none found), and logged:
  - `/cancelar/<48 hex>` → `http://localhost:3064/cancelar/[token]`
  - `/confirmar/<48 hex>` → `…/confirmar/[token]`
  - `/denunciar/confirmar?token=<64 hex>&r=confirmed` →
    `…/denunciar/confirmar?token=redacted&r=confirmed`
  - `/entrar?next=/denunciar/confirmar?token=<64 hex>` →
    `…/entrar?next=%2Fdenunciar%2Fconfirmar%3Ftoken%3Dredacted`
  - `/nova-palavra-passe#access_token=<jwt>&refresh_token=…` →
    `…/nova-palavra-passe`
  - `/admin/consola?q=ana@exemplo.ao` → `…/admin/consola`
  Speed Insights' `[vitals]` beacon goes through the same function (unit
  test); it was not triggered by hand.
- **Route JS budget:** production build plus `scripts/check-js-budget.sh`
  against the seeded database: every measured route is 177KB gzipped (2KB
  headroom). The wrapper and `lib/telemetry.ts` replace two client
  components that were already there.

**18 December 2026, after review:** the review fixes changed a test, a
code comment and this spec, and no screen, component or client code, so
the check above stands and was not repeated. Gates re-run on fresh local
databases: typecheck, lint (0 errors), test:unit (282), test:integration
(432), db:test including `tests/migration-0064.sh` and
`tests/concurrency-reports.sh`; `spec/schema.sql` unchanged by
`npm run schema:dump`.
