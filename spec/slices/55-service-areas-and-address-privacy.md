# Slice 55 — service areas and address privacy

**Status:** done.
**Part of:** the marketplace pivot (`spec/pivot/plan.md`, slice 55 of 51–70).
**Decision used:** the plan's default for owner decision 9, "show the area
only; reveal the street after acceptance", for suppliers who are not
venues.

**Changes for visitors, clients and suppliers:**
- A supplier can say where else it works. Search and quote requests in
  those zones find it.
- A supplier who is not a venue no longer publishes its street to the
  internet.
- Existing venues look the same as before. Existing suppliers that are not
  venues stop publishing their street, the same default new registrations
  get.

## 1. Service areas (0051)

- **The `provider_service_areas(provider_id, location_id)` table.**
  - It is public exactly when its supplier is.
  - Only the owner or an administrator writes it.
  - The app accepts active municípios and províncias only.
- **`provider_serves_zone(provider, location, zone)`** answers "is this
  supplier in the zone, or working in it". A zone and an area match when
  either contains the other: serving "Luanda" matches Talatona, and serving
  Talatona matches Luanda. It is INVOKER, so a visitor's search reads only
  public suppliers' areas.
- **One rule everywhere.** Search, `quote_request_open_and_matches`, the
  supplier read policy and the quote fan-out all use it. If they disagreed,
  a supplier could be found but never told about a request, or told but
  unable to read it.
- **The painel profile form** has "Onde também atende", municípios grouped
  by província. The public profile says "Atende também em …".

## 2. Whose street is shown

**`providers.address_visibility`:**

| Value | Who sees the street |
|---|---|
| `public` | Everyone: premises open to the public. Every existing row, and the default for a venue. |
| `after_booking` | The client of an accepted booking (accepted, awaiting payment, confirmed, completed), and nobody else. The default for anyone else. |
| `area_only` | Nobody. The profile names the areas served. |

The owner and administrators always see it.

**The columns are closed (0052).**
- Before this slice, `address_line`, `lat` and `lng` were readable:
  - by visitors, through the 0031 column grant;
  - by every signed-in user, through the table-wide SELECT.
- A column revoke under a table-level grant does nothing in Postgres. So
  `authenticated` lost the table-wide SELECT and got every other column
  back by name.
- `provider_address()` is SECURITY DEFINER and on the function allowlist on
  purpose. It is now the only way to read the three columns.
- `tests/sql/13_service_areas.sql` fails in two cases:
  - the street becomes readable as a column again;
  - a column added to `providers` later is left out of the grant.

**Readers moved to `provider_address()`:**
- the public profile;
- the painel;
- the admin review page;
- the booking page, which shows the client the street once the supplier
  has accepted.

**The supplier's choice.**
- The painel profile form has "Quem vê a morada", with three choices.
- On registration, a venue starts `public`. Anyone else starts
  `after_booking`. 0051 gives existing rows the same rule.

**Structured data.** Public premises stay a schema.org `LocalBusiness` with
street and coordinates. Anyone else is a `Service` with `areaServed` and no
street.

## 3. `?zona` by path

`/procurar?zona=` accepts:
- an id;
- a path, such as `luanda/talatona`;
- a bare slug, while that slug names only one município.

Location slugs are unique only under one parent, so a second province could
bring a second "centro". An ambiguous bare slug now resolves to no filter
rather than to whichever row came first.

## Rollout (a person, on live): expand, deploy, contract

The build live runs today reads the street columns directly. The slice-55
build reads them through `provider_address()`. So:

1. **Before merging this PR,** apply **0051** from this branch. It is
   additive, and today's build keeps working with it.
   `scripts/audit-provider-columns.sql` section 5 lists the non-venue
   listings whose street 0051 stops publishing.
2. **Merge.** Vercel deploys the slice-55 build.
3. **After the deploy,** apply **0052**. It closes the columns.
4. `live-migration-status.sh` knows both.

Once 0052 is in, a Vercel rollback to a build from before slice 55 breaks
the supplier pages. `docs/runbooks.md` says to roll forward instead.

## Review

Three reviewers (privacy and grants, matching, app), with a skeptic on each
finding. They confirmed seven findings, which come down to four problems:

1. **Live data.** Non-venue suppliers already on live would have kept a
   public street. 0051 now gives them `after_booking`.
2. **Order of rollout.** Closing the columns in the same migration would
   have broken the build running on live, whichever came first. The change
   is now split into expand (0051) and contract (0052).
3. **Search and fan-out cost.** Both called `provider_serves_zone` once per
   supplier. They now apply the same rule as a set.
4. **Planner links.** These used a bare zone slug, which can be ambiguous.
   They now pass the id.

Six findings were refuted.

## Not in this slice

- **A registration step for areas and visibility.** Both are set in the
  painel, and registration applies the defaults. The full "o que oferece"
  step is slice 59.
- **Delivery zones and pickup points** for products: slice 63.
- **Location level as rows** (inventory §2): the four levels are a closed
  mechanic today, so this waits until a fifth is needed.
- **Erasable client addresses** (`booking_addresses`): slice 59.
- **Privacidade.** The Privacidade text should say that a home-based
  supplier's street is shown only after acceptance. That is a human's change
  to the legal text.

## Acceptance

- [x] A supplier lists areas it serves; search and quote matching (function, policy and notification) find it there, with the same rule (`tests/sql/13_service_areas.sql`, `tests/integration/service-areas.test.ts`).
- [x] Only the owner or an administrator writes a listing's areas; they are public with the listing.
- [x] The street, latitude and longitude are not readable as columns by anon or authenticated; `provider_address()` returns them by `address_visibility`, to the owner and to administrators.
- [x] An accepted booking reveals an `after_booking` street to its client; a request not yet accepted does not; `area_only` reveals it to nobody else.
- [x] Every other `providers` column stays readable by signed-in users; a column added later without a grant fails `db:test`.
- [x] Existing suppliers keep a public street; new non-venue suppliers start `after_booking`.
- [x] JSON-LD publishes a street and coordinates only for public premises.
- [x] `?zona` resolves an id, a path, or an unambiguous slug.
- [x] Gates pass: typecheck, lint (0 errors), unit 181, integration 342, `db:test`; `spec/schema.sql` in sync.
