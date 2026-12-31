# Slice 86 — the full walk: what it found and fixed

On 31 December 2026 every journey was walked on a local build at 390 and
1440 px (visitor, client, parceiro, administrator): each page loaded, every
link followed, and the booking loop done by hand (search, profile, request,
accept, ask for payment, cancel, quote request). The live site was read
only. No route, permission, price, legal text or migration changes.

## Fixed

1. **Two headers after a form.** A form that lands on the other side of the
   site (a booking request from a public profile lands on `/reservas/…`, a
   quote request on `/conta/pedidos`) left the public header and footer
   around the dashboard: the root layout is not drawn again on such a
   redirect, and it chose by the address. The header and footer are now
   always in the page (`ngz-site`) and `globals.css` hides them while a
   dashboard is on screen (`.ngz-dash`, `.ngz-admin`). A browser without
   `:has()` goes by the address the page was loaded at, as before.
2. **A client cancelled in one tap.** Now two steps, as the parceiro's side
   has been since slice 47: what it costs is read first.
3. **The number of people was asked twice.** `?pessoas=` goes from the
   search results to the profile and starts the request form, through days,
   months and sign-in.
4. **A booking linked to a page that no longer opens.** The parceiro's name
   is a link only while the listing is public (`providerPublic`).
5. **«Pessoas (opcional)» ran under the search button** between 860 and
   1139 px.
6. Client booking page: whole Kwanzas without «,00», as the parceiro's side.
7. «Pedir pagamento» starts at the price the client saw when asking.
8. A request that was just sent: the notice arrives with a tick
   (`ngz-enviado`), inside `--duracao-3`; nothing moves with reduced motion.

## Security check (code and the live site, read only)

- Every server action and route handler names who may call it; the cron
  routes refuse without their secret; no file outside `public/` is served.
- Live: HSTS, CSP, frame, sniffing, referrer and permissions policies are
  sent; the session cookie is not readable by scripts; the health check is
  green.
- Added: `object-src 'none'`. A `Cross-Origin-Opener-Policy` was tried and
  taken out: with it the speed check's browser lost the page load one run
  in three (NO_NAVSTART), and the frame policy already covers the case.
- `js-yaml` and `ws` (build and test tools only) updated past their high
  advisories. Left: four moderate advisories in `glob`, inside Sentry's
  build plugin, which only reads this repository's own files at build time;
  the fix is a Sentry major version, its own slice.
- Not checked here: the live database's settings (the owner actions of
  slice e11: Data API, administrators' second factor), which need the
  project's Supabase account.

## Acceptance criteria

- [ ] After a booking or quote request, one header: the dashboard's.
- [ ] Cancelling as a client takes two steps and says the refund first.
- [ ] A search for N people starts the request form at N.
- [ ] `npm run gates` green.
