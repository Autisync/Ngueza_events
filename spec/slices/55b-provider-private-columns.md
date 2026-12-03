# Slice 55b — a supplier's private fields

**Status:** done.
**Part of:** the marketplace pivot (`spec/pivot/plan.md`), a fix to slice 55.

**Changes for visitors, clients and suppliers:** none visible. A signed-in
account can no longer read, through the API, who owns each supplier, its
contact email, its social links, which administrator verified it, or why it
was once rejected.

## The problem

Checked read-only on live, 2 December 2026.

- 0052 (slice 55) replaced `authenticated`'s table-wide SELECT on
  `providers` with a column-level grant. That grant still names five
  private columns: `owner_id`, `email`, `social`, `verified_by` and
  `rejection_reason`.
- `providers_public_read` lets anyone read a row for which
  `provider_is_public(id)` is true.
- So every signed-in user could read those five columns of every published
  supplier through PostgREST, with the anon key and their own JWT.
- Visitors (`anon`) never had them. Their 0031 grant is display columns,
  `phone` and `whatsapp`.

## The design

**`provider_private(id)` (0057)** returns the five fields. It answers the
owner (`owns_provider`) and administrators (`is_admin`), and returns no row
to anyone else.
- It is SECURITY DEFINER with `search_path = public`, like `provider_address`.
- `anon` cannot execute it, so it is not on the visitor allowlist
  (`tests/sql/06_function_grants.sql`).

**`owned_provider_ids()` (0057)** returns the caller's own suppliers as a
set. It replaces `where owner_id = $1` filters.
- `owns_provider(p.id)` as a row filter would call a function once for every
  published supplier: a full scan. Measured locally with 100 000 suppliers,
  that took about 820 ms. `p.id in (select owned_provider_ids())` took
  0.6 ms: an index lookup on `providers_owner_idx`, then a primary-key join.
- `owns_provider(id)` stays the answer for a single id: the upload routes
  and service areas use it.
- It is on the visitor allowlist because an RLS policy calls it, as with
  `owns_provider`. For a visitor it returns nothing.

**Closing the columns (0058):**
`revoke select (owner_id, email, social, verified_by, rejection_reason) on providers from authenticated`.
- This revoke takes effect. `authenticated` has had no table-level SELECT
  since 0052, PUBLIC has none, and `authenticated` inherits from no role.
  `tests/sql/16_provider_private_columns.sql` checks all three.
- `authenticated` keeps INSERT and UPDATE on the five. Registering sets
  `owner_id`, and an administrator's decision sets `verified_by` and
  `rejection_reason`. An `UPDATE … SET` needs no SELECT; a WHERE or
  RETURNING on these columns would.

**Readers moved off the columns.** Every query that runs as the signed-in
user (`asUser`), administrators included, changed:

| Where | Before | Now |
|---|---|---|
| `lib/painel.ts` `ownedProviders` | `p.rejection_reason`, `where p.owner_id = $1` | `provider_private(p.id)`, `where p.id in (select owned_provider_ids())` |
| `app/api/painel/foto`, `app/api/painel/documento` | `select 1 … where id = $1 and owner_id = $2`, in each route | `ownsProvider()` in `lib/painel.ts`: `owns_provider($1)` |
| `lib/onboarding.ts` `setServiceAreas` | `… and owner_id = $2` | `owns_provider($1)` |
| `lib/admin.ts` `verificationQueue`, `providerForReview` | `join profiles pr on pr.id = p.owner_id`, `p.owner_id`, `p.rejection_reason` | `cross join lateral provider_private(p.id) pv`, `join profiles pr on pr.id = pv.owner_id` |
| `lib/console.ts` supplier search | `email ilike $1` | `exists (select 1 from provider_private(p.id) pv where pv.email ilike $1)` |

Writes stay where they were. `verifyProvider`, `rejectProvider`,
`suspendProvider` and `reinstateProvider` run as the administrator, and
`submitForVerification` runs as the owner. Their UPDATEs set the columns and
do not read them. No path moved to `asSystem`.

**Database code that read `owner_id` as the caller.** A policy's subquery
on another table, and an INVOKER function, are checked with the caller's
column privileges. A policy on `providers` itself is not, because Postgres
checks only the columns a query names. Two had to change in 0057:

1. **`quote_requests_matching_supplier_read`.** Its subquery read
   `providers.owner_id`. After 0058 every signed-in read of
   `quote_requests` failed with "permission denied for table providers": a
   client's own request, an INSERT … RETURNING, and a supplier's matching
   list. It now asks `owned_provider_ids()`.
2. **`reviews_derive_verified()`.** This trigger runs as the review's author
   and compared `providers.owner_id` with them. After 0058 a review on a
   booking failed to insert. It is now SECURITY DEFINER with the same body.
   It derives one boolean for the row being written.

Both were found by querying the catalogue (`pg_policies`, and `pg_proc`
where `not prosecdef`) on a database built from the migrations. The tests
prove each one: with either change reverted, `16_provider_private_columns.sql`
fails with "permission denied for table providers". No view reads the
columns for `authenticated`. `provider_health` has no grant to it.

## Rollout (a person, on live): expand, deploy, contract

The build live runs today reads `owner_id` and `rejection_reason` directly.
The slice-55b build calls `provider_private()` and `owned_provider_ids()`,
which exist only once 0057 is in. So:

1. **Before merging this PR,** apply **0057** from this branch. It is
   additive. Today's build keeps working with it (`tests/migration-0058.sh`
   runs the old queries on 0057). The new build cannot run without it.
2. **Merge.** Vercel deploys the slice-55b build.
3. **After the deploy,** apply **0058**. It closes the five columns.
   The leak stays open until this step.
4. `scripts/live-migration-status.sh` knows both.

Once 0058 is in, a Vercel rollback to a build from before slice 55b breaks
the painel, uploads and admin review. `docs/runbooks.md` says to roll
forward, or to roll back only to slice 55b or later.

## Acceptance

- [x] `anon` cannot select any of the five columns, and cannot execute `provider_private()` (42501) (`tests/sql/16_provider_private_columns.sql` §1–2).
- [x] A signed-in stranger cannot select or filter on any of the five, and `select *` is refused (42501). `provider_private()` returns no row for someone else's supplier, published or not (§3).
- [x] No table-level SELECT on `providers` reaches `anon`, `authenticated` or PUBLIC, and neither role inherits from another (§1).
- [x] The owner gets their own row from `provider_private()`, rejection reason included. `owned_provider_ids()` lists exactly their suppliers, unpublished ones included. They can edit, resubmit after a rejection, and register another supplier (§4).
- [x] An administrator cannot read the columns directly, but gets any supplier's row from `provider_private()`. They can verify (setting `verified_by`) and reject (setting `rejection_reason`) (§5).
- [x] A matching supplier still reads an open quote request, and a non-matching one does not (§6). A review on a completed booking is still verified (§7).
- [x] `authenticated`'s column grant on `providers` is exactly the intended list (`tests/sql/13_service_areas.sql`).
- [x] Each of these works as the right user (`tests/integration/provider-private.test.ts`): the painel list, ownership checks for uploads and service areas, the admin review page, queue, console and verification, and onboarding's resubmit.
- [x] With 0057 alone, the slice-55 build's queries work and the new build's queries give the same answers. With 0058, the old queries are refused, the new ones still work, and a stranger cannot read `owner_id` (`tests/migration-0058.sh`, run by `db:test`).
- [ ] The painel, a photo upload, a document upload, and the admin review page and queue have been checked by hand at 390px against a seeded database. There is no end-to-end suite yet.

## Not in this slice

- **`verificationQueue('all')`** calls `provider_private()` once per
  supplier and has no limit. That is fine at today's size, but it needs
  keyset pagination before the catalogue is large. The unbounded list was
  already there before this slice.
- **The console's supplier search** can now call `provider_private()` once
  per supplier whose name and phone do not match. It runs for
  administrators only and returns at most 20 rows.
