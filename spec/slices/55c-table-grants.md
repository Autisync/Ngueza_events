# Slice 55c — table grants match intent

**Status:** in review.
**Part of:** grant hygiene after slice 55b. The owner approved "do the
TRUNCATE revoke as the next slice"; the rest is grant hygiene of the same
kind.

**Changes for visitors, clients and suppliers:** none visible. Visitors and
signed-in users can no longer empty, reference, trigger or maintain a table
through the API, and visitors can no longer update or delete anything. No
screen changes.

## The problem

Checked read-only on live, 8 December 2026.

- Supabase sets default privileges in schema public, for role `postgres`
  and for role `supabase_admin`:
  - tables (`r`): `arwdDxtm` (SELECT, INSERT, UPDATE, DELETE, TRUNCATE,
    REFERENCES, TRIGGER, MAINTAIN) to `anon`, `authenticated` and `service_role`;
  - sequences (`S`): `rwU` (SELECT, UPDATE, USAGE) to `anon` and `authenticated`;
  - functions (`f`): EXECUTE.
- 0012 (application roles) only adds narrower defaults. Supabase's platform
  defaults remain in force, so every table our migrations created got the
  full set.
- Live table grants in public:

  | | SELECT | INSERT | UPDATE | DELETE | REFERENCES | TRIGGER | TRUNCATE | MAINTAIN |
  |---|---|---|---|---|---|---|---|---|
  | `anon` | 41 | 26 | 24 | 21 | 43 | 43 | 43 | 43 |
  | `authenticated` | 44 | 39 | 37 | 32 | 46 | 46 | 46 | not counted (46 locally) |

  Only `payment_events` and `rate_limit_hits` could not be truncated by
  `authenticated`.
- `anon` held UPDATE or DELETE on: bookings, cancellation_policies,
  categories, events, legal_current, locations, media,
  newsletter_consent_events, newsletter_subscribers, payment_documents,
  payments, platform_switches, profiles, provider_documents,
  provider_health, providers, quote_offers, quote_requests, refunds,
  reports, resources, reviews, services, support_requests. 0012's stated
  intent is that `anon` has SELECT and INSERT only.
- **TRUNCATE skips row-level security.** Nothing reaches it through
  PostgREST today, but grants are the second wall, and they did not say
  what 0012 meant.
- On live the migration runner is `postgres`. It is not a superuser and not
  a member of `supabase_admin`, so `ALTER DEFAULT PRIVILEGES FOR ROLE
  supabase_admin` is refused there.
- The local and CI databases did not show any of this. Plain Postgres has
  no platform defaults, so a table there got only what 0012 grants.

## The design

**0062_table_grants.sql.** Every sweeping statement is "on all tables" or
"on all sequences" in schema public, never a list. So it is correct
whichever tables exist when it runs: those of 0059–0061, and any added later.
"All tables" also covers views, materialized views, and partitioned and
foreign tables.

1. **No TRUNCATE, REFERENCES, TRIGGER or MAINTAIN for session roles.** They
   are revoked from `anon` and `authenticated` on every relation in public.
   MAINTAIN exists only from Postgres 17, so its revoke runs only there;
   live and CI both run 17. The owner and `service_role` keep everything.
2. **Visitors read and insert only.** UPDATE and DELETE are revoked from
   `anon` on every relation in public. A table-level revoke also revokes
   the same privilege on every column. `authenticated`'s SELECT, INSERT,
   UPDATE and DELETE do not change: RLS and the column grants from 0052
   and 0058 govern those.
3. **Sequences.** UPDATE is revoked from `anon` and `authenticated`,
   because it allows `setval()`. USAGE and SELECT stay, so serial and
   identity defaults still work for both roles.
4. **New tables are created with the right grants.** `ALTER DEFAULT
   PRIVILEGES IN SCHEMA public` runs for the current role (the migration
   runner, `postgres` on live) and revokes:
   - on tables, TRUNCATE, REFERENCES, TRIGGER and MAINTAIN from `anon` and `authenticated`;
   - on tables, UPDATE and DELETE from `anon`;
   - on sequences, UPDATE from both.

   A default-ACL revoke only subtracts from the entry of the role it names,
   in that schema. That entry is where Supabase put its grant. It was checked
   in `pg_default_acl` after 0062. The entry now reads:
   - tables: `anon=ar`, `authenticated=arwd`, `service_role=arwdDxtm`;
   - sequences: `anon=rU`, `authenticated=rU`, `service_role=rwU`.
5. **supabase_admin.** The same default revokes are tried `FOR ROLE
   supabase_admin`, inside a block that catches `insufficient_privilege`
   (and `undefined_object`, where the role does not exist) and raises a
   NOTICE.
   - **This will not take effect on live.** `postgres` is not a member of
     `supabase_admin`. Live prints the notice and goes on.
   - It matters only for tables that `supabase_admin` itself creates in
     public. Our migrations never do.

### What needs the revoked privileges: nothing

Searched before revoking: `lib/`, `app/`, `scripts/`, `seed/`, the
migrations, and the catalogue (`pg_proc` where `not prosecdef`, and
triggers on the tables visitors write).

- **LOCK TABLE.** The only one at runtime is `lib/taxonomy.ts` `inUse()`.
  It takes SHARE mode as an administrator (`authenticated`).
  - That mode needs UPDATE, DELETE, TRUNCATE or MAINTAIN.
  - `authenticated` keeps table-level UPDATE and DELETE on `providers`,
    `services` and `quote_requests`, so it still works.
  - Covered by `tests/integration/taxonomy.test.ts` and `tests/migration-0062.sh`.
  - `0054`'s lock runs as the migration runner.
- **REFRESH MATERIALIZED VIEW.** No materialized view exists.
- **CREATE TRIGGER, or a foreign key.** No session role creates either.
  Foreign-key checks run as the table owner and need no REFERENCES from
  the caller.
- **Row locks (FOR UPDATE / FOR SHARE) and ON CONFLICT DO UPDATE.** Both
  need UPDATE.
  - `lib/quotes.ts`, `lib/projects.ts` and `lib/cancellation-policy.ts` use
    them as `authenticated`, which keeps UPDATE.
  - `lib/notifications.ts` uses them as `service_role`.
  - No `asVisitor` path uses either.
- **Visitor writes.** `asVisitor` writes only three things:
  - an INSERT into `events` (`lib/search.ts`, `lib/provider.ts`);
  - an INSERT into `newsletter_subscribers` (`lib/newsletter.ts`);
  - an INSERT into `support_requests` (`lib/support.ts`).

  Their triggers either set `updated_at` on the new row (`set_updated_at`)
  or are SECURITY DEFINER (`enqueue_support_request_notification`). Every
  other `asVisitor` call only reads.

### Exceptions to "visitors read and insert only": none

Every UPDATE, DELETE or ALL policy in public was listed from `pg_policies`.
No `anon` path needs one:

- 38 policies apply to `public` (the default when a policy names no role).
  Every one has a condition `anon` can never meet:
  - `auth.uid()`, which is null for a visitor;
  - `is_admin()`, `owns_provider()` or `owns_quote_request()`;
  - an owner check on a parent row: `project_answers`, `project_items`,
    `refund_attestations`, `resource_amenities`.
- No policy names `anon` for UPDATE or DELETE.
- No `asVisitor` path updates or deletes. The waitlist's follow-up writes
  (`last_sent_at`, the confirmation, unsubscribing) run as `service_role`.

`tests/sql/17_table_grants.sql` keeps the allowlist as an empty table. A
future exception needs two things:
- a row in that table, with its reason;
- a policy that lets `anon` or PUBLIC write. The test fails on an
  allowlist entry without one.

### Making local and CI match live

`tests/bootstrap/00_platform_grants.sql` reproduces Supabase's defaults.
- It creates `anon`, `authenticated` and `service_role` if missing, as
  Supabase has them before any migration.
- It sets Supabase's default privileges in schema public, for the role that
  runs the migrations:
  - all on tables to all three roles;
  - all on sequences to all three roles;
  - EXECUTE on functions to all three roles.
- `scripts/db-reset.sh` runs it first, before the auth shim and the
  migrations (`WITH_PLATFORM_GRANTS=1` by default). So `db:test`, CI's
  database job, and the seeded database the integration tests use all
  carry the grants live has.
- Built this way from main (0001–0058), the local counts are exactly live's
  table above: `anon` UPDATE 24, TRUNCATE 43; `authenticated` TRUNCATE 46.
  The list of 24 tables also matches.
- It does not reproduce `supabase_admin`'s entry. That role does not exist
  locally, and our migrations never run as it.

## Rollout (a person, on live)

1. **Merge after #78, #79 and #77** (0059, 0060, 0061), rebased on main
   then, with `spec/schema.sql` regenerated.
2. **Apply 0062 after 0061**:
   `./scripts/apply-migrations-from.sh 0062 0062`. It needs no deploy, in
   either order. No code reads or writes through what it removes.
3. Expect one NOTICE, *"supabase_admin's default privileges left as they
   are"*. `postgres` cannot alter `supabase_admin`'s defaults. This does not
   matter, because `supabase_admin` creates no tables of ours.
4. `scripts/live-migration-status.sh` counts 0062 as applied when two
   things hold:
   - `anon` and `authenticated` hold TRUNCATE on no relation in public;
   - the runner's default ACL for tables in public no longer gives TRUNCATE
     (`D`) to either.

   The check is read-only.

**If a visitor path breaks.**
- **The symptom** is `permission denied for table <name>` (SQLSTATE 42501)
  from an `asVisitor` path. Before 0062 the same request would have been
  silently filtered by RLS.
- **Find the cause.** The failing query is an UPDATE, DELETE, `SELECT …
  FOR UPDATE`, `ON CONFLICT DO UPDATE` or `LOCK TABLE` run as `anon`.
- **The right fix** is usually to run that write as the system role, or
  through a SECURITY DEFINER function, as the waitlist does.
- **The quick fix** is a narrow re-grant in a new migration, with the table
  added to the allowlist in `tests/sql/17_table_grants.sql`.

**Reversible** by re-granting, in a new migration (never by editing 0062):

```sql
grant truncate, references, trigger, maintain on all tables in schema public to anon, authenticated;
grant update, delete on all tables in schema public to anon;
grant update on all sequences in schema public to anon, authenticated;
alter default privileges in schema public grant truncate, references, trigger, maintain on tables to anon, authenticated;
alter default privileges in schema public grant update, delete on tables to anon;
alter default privileges in schema public grant update on sequences to anon, authenticated;
```

A wholesale reversal re-opens what this slice closed. Re-grant only the
table and privilege a broken path needs.

## Acceptance

- [x] No table, view or materialized view in public grants TRUNCATE,
  REFERENCES, TRIGGER or MAINTAIN to `anon` or `authenticated`
  (`tests/sql/17_table_grants.sql` §1).
- [x] `anon` has no UPDATE or DELETE, table-level or on a column, on any
  relation in public. The allowlist is empty, and any entry must have a
  policy behind it (§2).
- [x] No sequence in public grants UPDATE (`setval`) to `anon` or
  `authenticated`. Both keep USAGE. Inserts that draw from an identity
  column, and from a serial default, still work as both (§3).
- [x] A table, view, materialized view and sequence created after every
  migration, by the migration role, are created without those grants, and
  still get 0012's intent (§4).
- [x] The test fails when any part of 0062 is removed. Mutation-checked
  locally, one variant at a time, each failing its section:
  - the whole migration;
  - the TRUNCATE/REFERENCES/TRIGGER revoke;
  - the MAINTAIN revoke;
  - the `anon` UPDATE/DELETE revoke;
  - the sequence revoke;
  - all default-privilege changes;
  - only the sequence default.
- [x] The local and CI databases carry Supabase's platform defaults
  (`tests/bootstrap/00_platform_grants.sql`, run first by
  `scripts/db-reset.sh`). Built from main, they reproduce live's counts.
- [x] `tests/migration-0062.sh` (run by `db:test`) shows three things:
  - **Before 0062, the problems are there.** A signed-in user can truncate
    a table, and a visitor holds UPDATE/DELETE and can `setval`.
  - **After 0062, each is refused (42501).** A signed-in user cannot add a
    trigger. `service_role` still truncates. `anon` keeps exactly its
    SELECT/INSERT, and `authenticated`'s SELECT/INSERT/UPDATE/DELETE are
    unchanged, table and column grants alike. New tables are created
    without the grants. 0062 re-runs cleanly.
  - **Visitor and user paths give the same answers before and after.**
    Visitor reads; `resource_is_free`; the three visitor inserts; a
    client's profile edit and quote request; a supplier's edit, document
    withdrawal and cancellation-policy upsert (ON CONFLICT DO UPDATE); an
    administrator's taxonomy lock (LOCK … IN SHARE MODE) and category edit.
- [x] The whole integration suite passes on a seeded database built with
  the platform defaults and 0062, as visitor, user and system.
- [x] `scripts/live-migration-status.sh` knows 0062, read-only. A TRUNCATE
  re-granted by hand on one table reads as missing.
- [x] No screen changes, so there was nothing to check at 390px. There is
  no end-to-end suite yet.

## Not in this slice

- **Function defaults.** Supabase also grants EXECUTE on new functions to
  `anon`. `tests/sql/06_function_grants.sql` already holds visitors to an
  allowlist of functions.
- **`supabase_admin`'s default entry.** Only `supabase_admin` or a
  superuser can change it, and only tables `supabase_admin` creates would
  use it.
- **`authenticated`'s DML.** Narrowing UPDATE/DELETE per table to where a
  policy exists is the same kind of work, with more call sites to check.
