# Slice e11 — the security pass

The internal security review of December 2026 (four lenses: row-level
security, SECURITY DEFINER functions, route handlers, attack surface)
reported 28 distinct findings, each verified by a second pass. This slice
fixes every confirmed one that code can fix, and lists what needs the
owner.

Branch `slice/e11-security-pass`. One migration, **0081**
(`supabase/migrations/0081_security_pass.sql`). 0072–0076 belong to the
visitor redesign and 0077–0080 to slices 59a–59d.

This file names each fix, its severity and the test that guards it. It
deliberately carries no reproduction steps: the detailed findings, proofs
and refutations are kept for the owner outside the repository until every
fix is live.

## Why the database, when the app never calls PostgREST

Every query this app makes goes through `lib/db.ts`, and the anon key is
read only in server modules. The database fixes are still made in the
database, because RLS is the boundary this project chose (CLAUDE.md),
Supabase treats the anon key as publishable, and 0057/0058/0062 already
treat the Data API as reachable. The cheapest extra defence is the
owner's: turn the Data API off for `public` (see Owner actions).

## Fixes

"Test" names the assertion that fails without the fix.
`tests/sql/27_security_pass.sql` was run against a database built to the
migration before 0081 and failed in every section 1–12; 13–15 are
catalogue checks.

| # | Sev. | Area | Fix | Test |
|---|---|---|---|---|
| 1 | high | New listings | `providers_00_guard_admin_columns`: a session role's new listing is unverified and unpublished with no verifier; verification fields are an administrator's to write. | 27 §1 |
| 2 | high | Manual blocks | A block names no client: policy branch plus CHECK `bookings_block_has_no_client` (NOT VALID) for every writer. | 27 §2 |
| 3 | medium | Reviews | `reviews_author_insert` requires `booking_reviewable()` (own, completed, at that business), no reply, `status = 'published'`. | 27 §3, `reviews.test.ts` |
| 4 | medium | Quote offers | An offer is born `submitted`. | 27 §4, `quotes.test.ts` |
| 5 | low | Legal acceptances | Own booking only; `accepted_at` set by the database for session roles. | 27 §5 |
| 6 | medium | Help requests | Written by the server only, after the per-IP limit; no session-role INSERT. | 27 §6, `support.test.ts` |
| 7 | medium | Quote requests | `quote_requests_rate_limit`: 10 an hour, 30 a day per account; the form says «Já enviou muitos pedidos…». | 27 §7, `quotes.test.ts` |
| 8 | medium | Newsletter sign-up | Session roles insert only the form's columns; the server sets the token. | 27 §8, `waitlist.test.ts` 10 |
| 9 | low | Newsletter tokens | Stored as sha256, renewed on resend, valid 7 days; tokens from the old mail still found. | `waitlist.test.ts` 11–14, `migration-0081.sh` |
| 10 | low | Analytics events (§32) | No visitor writes events; the server records views, searches and reveals; the contact route counts only same-origin calls within a per-IP limit. An account writes only its own `booking_requested`, naming its own booking, once, timed by the database (review B1). Older browsers without Fetch Metadata are recognised by a same-origin Referer on the WhatsApp link (review B2). | 27 §9, `analytics.test.ts`, `route-guards.test.ts` |
| 11 | low | Payment proofs | CHECK `payment_documents_key_in_booking_prefix` (NOT VALID). | 27 §10 |
| 12 | medium | Verification papers | CHECK `provider_documents_key_in_provider_prefix` (NOT VALID). | 27 §10 |
| 13 | medium | Suspended accounts | `account_is_active()` and a RESTRICTIVE `<table>_active_account_<cmd>` policy on every authenticated write (not `profiles`, `notification_outbox`). Reads untouched. | 27 §11 |
| 14 | medium | Admin second factor | `platform_settings.admin_requires_aal2` (default off, no session role changes it); on, `is_admin()` needs an aal2 session. | 27 §12 |
| 15 | low | `resource_is_free` | Answers a session role only for an active space at a public business, or its owner/admin. | 27 §13 |
| 16 | low | `booking_fulfilment` | Answers a session role only for a public business, owner, counterparty or admin. | 27 §13 |
| 17 | low | `review_display_name`, `quote_request_open_and_matches` | Name only for a published review's author; matching only for the owner or an admin; EXECUTE revoked from anon. | 27 §13, `reviews.test.ts` |
| 18 | low | Function grants | `expire_stale_bookings()` and `admin_provider_health()` not callable by visitors. | 27 §14, `06_function_grants.sql` |
| 19 | low | Definer search path | Every SECURITY DEFINER function in `public` uses `search_path = public, pg_temp`. | 27 §15 |
| 20 | high | Error reports | `lib/sentry-scrub.ts` as `beforeSend` on server, edge and browser: no cookies, body, env, IP or user identifiers; allowlisted headers; URLs redacted. | `sentry-scrub.test.ts` |
| 21 | medium | Error reports | Same scrubber, for query strings and secret path segments. | `sentry-scrub.test.ts` |
| 22 | medium | Sign-in flows | Google sign-in carries an httpOnly state cookie checked once by `/api/auth/callback`; a recovery link becomes a session only after the new password is set. | `auth-fragment.test.ts` |
| 23 | low | MFA | `LIMITS.mfaUser` and `LIMITS.mfaIp` before any code reaches Supabase; the visitor's IP forwarded. | `route-guards.test.ts`, `mfa.test.ts` |
| 24 | low | `/sair` | Same-origin check. | `route-guards.test.ts` |
| 25 | nit | Cron auth | `lib/cron-auth.ts cronRefusal()`: constant-time comparison on all three cron routes. | `cron-auth.test.ts` |
| 26 | medium | CI | `permissions: contents: read`; actions pinned to commit SHAs. | config |
| 27 | low | Headers | `Permissions-Policy` on every page. Nonce-based CSP is a later slice. | `security-headers.test.ts` |
| 28 | low | Bundle scan | The build runs with canary values for server-only secrets; CI greps the client bundle for names and values. | config |

## Migration and rollout

1. **Deploy this build first.** It works with or without 0081
   (`tests/migration-0081.sh` runs the e11 build's writes before and after).
2. Then apply 0081 from a checkout of this branch. Its line in
   `scripts/live-migration-status.sh` reads «aplicada» only when every
   part is there.
3. 0081 must not run before the deploy: it removes the previous build's
   visitor writes (help requests, analytics events, newsletter sign-up),
   and the previous build's booking-request event, written in the
   booking's own transaction, is refused, so **booking requests would fail**
   on the old build. The rehearsal asserts both.
4. Data 0081 meets on live: rows the new CHECKs forbid stay as they are
   (NOT VALID) and are still updatable; pending newsletter tokens are
   hashed once.

## Hand check (390×844, local DB, dev build)

Checked: `/entrar` (the Google button links to `/auth/google/iniciar`,
which answered 303 with the state cookie); `/nova-palavra-passe` with an
invalid link («A ligação expirou ou já foi usada»);
`/pedir-orcamento?erro=limite` signed out (unchanged sign-in prompt); `/`
carries the Permissions-Policy header; a cross-site POST to `/sair` cleared
nothing.

Not checked by hand: the signed-in states (quote-limit and MFA-limit
messages, the recovery page naming the account), and a WhatsApp tap from
an older iPhone. Covered by `route-guards.test.ts` and
`auth-fragment.test.ts`; check them by hand before merging.

## Likely conflicts with the visitor redesign (V3–V5)

- `lib/search.ts` (`recordSearch`) and `lib/provider.ts`
  (`recordProviderView`, `recordContactReveal`): one-line role swaps.
- `lib/safe.ts`: one new function; `app/api/contacto/[providerId]/route.ts`.
- `app/pedir-orcamento/page.tsx`: one new entry in `ERRORS`.
- `app/entrar/page.tsx`, `app/criar-conta/page.tsx`: the Google URL line.
- `spec/schema.sql`: regenerate after merging (`./scripts/schema-dump.sh`).

## Owner actions

1. **Free disk space on the Mac.** It filled twice during this slice.
2. **Supabase Auth → URL Configuration → Redirect URLs**: allow
   `https://ngueza.co.ao/auth/google` with a query (for example
   `https://ngueza.co.ao/auth/google**`) before deploying, or Google
   sign-in fails.
3. **Supabase → Settings → Data API**: this app never uses it. Removing
   `public` from the exposed schemas (or turning the Data API off) is the
   strongest single defence. Check nothing else uses it first.
4. **Sentry**: if `NEXT_PUBLIC_SENTRY_DSN` was ever set in production,
   delete the stored events, add `ngz_at` and `ngz_rt` to server-side
   scrubbing, and end every session (administrators first).
5. **GitHub → Settings → Actions → General**: workflow permissions
   read-only; turn off "Allow GitHub Actions to create and approve pull
   requests". Consider protecting `main`.
6. **Administrators' second factor in the database**: once every
   administrator has enrolled, turn it on through the migration path:
   `update platform_settings set admin_requires_aal2 = true;`.
7. **Suspension in Supabase Auth**: banning in Auth as well is a later
   slice (needs the service role key).
8. **Before applying 0081**, run the read-only live checks in the owner's
   notes (outside the repository).

## For the lawyer

No legal text was written. To add, if the lawyer agrees:

- The Privacy text should say that error reports go to Sentry, and what
  they carry (no cookies, no IP, no email, redacted addresses).
- The newsletter consent flow: a confirmation link works for 7 days.

## Acceptance criteria

- [ ] A session role cannot insert a listing that is verified, published
      or carries a verifier; an owner cannot write the verification record.
- [ ] No block names a client, whoever writes it.
- [ ] A review needs the author's own completed booking at that business
      and carries no reply.
- [ ] An offer is born `submitted`.
- [ ] A legal acceptance names only the person's own booking and carries
      the database's time.
- [ ] No session role writes a help request; the form still files one and
      the administrators are told.
- [ ] An account posts at most 10 quote requests an hour (30 a day); the
      eleventh mails nobody.
- [ ] A visitor writes neither newsletter token nor profile; tokens are
      stored as sha256, renewed on resend, valid 7 days.
- [ ] A visitor writes no event; an account only the booking request of
      its own booking, once, timed by the database; the contact counter
      takes only same-origin calls within a limit, older browsers included.
- [ ] Payment proofs and verification papers carry their prefix.
- [ ] A suspended account writes nothing and still reads.
- [ ] With `admin_requires_aal2` on, an aal1 administrator is an ordinary
      account; it is off by default and no session role changes it.
- [ ] `resource_is_free`, `booking_fulfilment`, `review_display_name` and
      `quote_request_open_and_matches` answer only what the caller may know.
- [ ] Every SECURITY DEFINER function searches `pg_temp` last.
- [ ] No Sentry event carries a cookie, a query string, a secret path
      segment or an IP.
- [ ] Google sign-in completes only a flow this browser began; a recovery
      link signs nobody in until the new password is set.
- [ ] MFA codes are limited per account and IP; `/sair` refuses other
      sites; cron secrets compare in constant time.
- [ ] Permissions-Policy on every page; CI token read-only, actions pinned
      to SHAs, the bundle scan looks for secret values.
- [ ] `npm run gates` green; `tests/migration-0081.sh` green.

## Review record

**25 Dec 2026 — branch review, two findings, both confirmed and fixed.**

- B1 (low), analytics events: the booking-request event (the §32
  denominator) was not tied to a booking. Fixed in 0081 §9
  (`booking_request_event_ok`, unique index `events_one_booking_request`,
  column-level INSERT so `created_at` is the database's) and
  `lib/booking.ts` (writes `props.booking_id`). Guarded by 27 §9,
  `analytics.test.ts` («takes an account's booking request only for its
  own booking, once»), `20_table_grants.sql` and `migration-0081.sh`. The
  new tests failed on the branch's original migration.
- B2 (low), contact counter: WhatsApp taps from browsers without Fetch
  Metadata were not counted. Fixed with `isSameOriginNavigation()` in
  `lib/safe.ts`, used only by the contact counter. Guarded by
  `route-guards.test.ts` («counts a WhatsApp tap from an older browser…»),
  which failed on the original route.
- Also: the migration was renumbered 0080 → 0081 (slice 59d owns 0080);
  nothing had been applied anywhere.

Gates after the review: typecheck clean; lint 0 errors (34 existing
warnings); unit 408/408; integration 545/545; db:test all assertions
passed, `migration-0081.sh` 14/14.
