# Slice 55c — table grants match intent

**Status:** in review.
**Part of:** grant hygiene after slice 55b. The owner approved "do the
TRUNCATE revoke as the next slice"; the rest is grant hygiene of the same
kind.

**Changes for visitors, clients and suppliers:** none visible. Visitors and
signed-in users can no longer empty, reference, trigger or maintain a table
through the API, and visitors can no longer update or delete anything.
Neither can write through a view that skips RLS or forge a consent record.
No screen changes.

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
- Found in review of this slice, on a local database with the platform
  defaults:
  - views that run as their owner (no `security_invoker`: `legal_current`,
    `provider_health`) kept INSERT, UPDATE and DELETE for `authenticated`
    and INSERT for `anon`. Neither is auto-updatable today, so the grants
    did nothing, but a new owner-run view made safe the way
    `provider_health` was (revoke SELECT only) would let a signed-in user
    write the base table with no RLS. Shown with a scratch view over
    `providers`: a plain client unpublished all six suppliers;
  - `newsletter_consent_events` granted INSERT to `anon` and
    `authenticated`, and its policy `newsletter_consent_insert` (0011) is
    `with check (true)`. A visitor could insert a forged consent record.
    Only `lib/newsletter.ts` `recordConsent()` writes it, as `service_role`.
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
   **2b. No writes through a view that runs as its owner.** INSERT, UPDATE
   and DELETE are revoked from `anon` and `authenticated` on every view in
   public without `security_invoker`, found when 0062 runs, not listed.
   Such a view skips the caller's RLS. None is meant to be written.
   `security_invoker` views keep their grants: the caller's RLS applies.

   **2c. The consent ledger is written by the server only.** INSERT on
   `newsletter_consent_events` is revoked from `anon` and `authenticated`,
   and the `with check (true)` policy is dropped. `service_role` bypasses
   RLS and keeps its grants, so `recordConsent()` is unaffected.

   2b and 2c are the only changes to `authenticated`'s INSERT, UPDATE and
   DELETE, and both remove writes no user path makes.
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

`tests/sql/20_table_grants.sql` keeps the allowlist as an empty table. A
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

1. **Merge.** #78, #79 and #77 (0059, 0060, 0061) are merged and applied
   on live; main is merged into this branch, with `spec/schema.sql`
   regenerated and 0062 rehearsed on a database built through 0061.
2. **Apply 0062 after 0061**:
   `./scripts/apply-migrations-from.sh 0062 0062`. It needs no deploy, in
   either order. No code reads or writes through what it removes.
3. Expect one NOTICE, *"supabase_admin's default privileges left as they
   are"*. `postgres` cannot alter `supabase_admin`'s defaults. This does not
   matter, because `supabase_admin` creates no tables of ours.
4. `scripts/live-migration-status.sh` counts 0062 as applied when all of
   these hold:
   - `anon` and `authenticated` hold TRUNCATE on no relation in public;
   - `anon` holds UPDATE or DELETE on no relation in public;
   - neither holds UPDATE on any sequence in public;
   - neither can insert into `newsletter_consent_events`;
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
  added to the allowlist in `tests/sql/20_table_grants.sql`.
- **If a supplier or admin path breaks** on an owner-run view (`legal_current`,
  `provider_health`) or on the consent ledger, the same symptom applies.
  No such path exists today; the fix is the server role, not a re-grant.

**Reversible** by re-granting, in a new migration (never by editing 0062),
**only the table and privilege a broken path needs**, for example:

```sql
grant update on <table> to anon;   -- and an allowlist row in tests/sql/20_table_grants.sql
```

There is no sweeping inverse. Before 0062 the grants differed table by
table, because earlier migrations had already closed some of them:

- not truncatable by `anon` or `authenticated` before 0062: `payment_events`,
  `rate_limit_hits`, `profiles`, `projects`, `project_items`,
  `project_answers`, `newsletter_sendable`, and after the rebase
  `legal_documents`, `legal_drafts`, `session_activity`;
- `anon`'s UPDATE/DELETE covered the 24 tables listed above, and not
  evenly: on `profiles` it had UPDATE but no DELETE.

So `grant truncate ... on all tables` or `grant update, delete on all
tables ... to anon` would give more than ever existed. Never run either.
If a full rollback were ever needed, take the exact pre-0062 grants from
`pg_class.relacl` on a database rebuilt at 0061 with
`tests/bootstrap/00_platform_grants.sql`, which reproduces live.

## Acceptance

- [x] No table, view or materialized view in public grants TRUNCATE,
  REFERENCES, TRIGGER or MAINTAIN to `anon` or `authenticated`
  (`tests/sql/20_table_grants.sql` §1).
- [x] `anon` has no UPDATE or DELETE, table-level or on a column, on any
  relation in public. The allowlist is empty, and any entry must have a
  policy behind it (§2).
- [x] No view in public that runs as its owner can be written (INSERT,
  UPDATE or DELETE, table or column level) by `anon` or `authenticated`
  (§2b). A writable owner-run view created after every migration is caught
  (§4).
- [x] `anon` and `authenticated` insert into none of the tables only the
  server writes: `newsletter_consent_events`, `audit_log`,
  `booking_events`, `job_runs`, `notification_outbox`, `payment_events`,
  `rate_limit_hits`, `session_activity` (0059) and `legal_documents`
  (0061); the consent ledger has no insert policy (§2c).
- [x] No sequence in public grants UPDATE (`setval`) to `anon` or
  `authenticated`. Each keeps USAGE on every sequence behind a column of a
  table it can insert into. Inserts that draw from an identity column, and
  from a serial default, still work as both (§3).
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
  - only the sequence default;
  - a write grant on an owner-run view (table level and column level);
  - INSERT on the consent ledger, or its `with check (true)` policy, back;
  - INSERT on `audit_log` for `authenticated`;
  - USAGE removed from `events_id_seq` (fails) and from
    `audit_log_id_seq` (passes: nobody inserts there).
- [x] The local and CI databases carry Supabase's platform defaults
  (`tests/bootstrap/00_platform_grants.sql`, run first by
  `scripts/db-reset.sh`). Built from main, they reproduce live's counts.
- [x] `tests/migration-0062.sh` (run by `db:test`) shows three things:
  - **Before 0062, the problems are there.** A signed-in user can truncate
    a table and holds UPDATE on the owner-run views; a visitor holds
    UPDATE/DELETE, can `setval` and can forge a consent record.
  - **After 0062, each is refused (42501).** A signed-in user cannot add a
    trigger or write the consent ledger. `service_role` still truncates and
    records consent. No session role can write an owner-run view. `anon`
    keeps exactly its SELECT/INSERT, and `authenticated`'s
    SELECT/INSERT/UPDATE/DELETE are unchanged, table and column grants
    alike, except for 2b and 2c. New tables are created
    without the grants. 0062 re-runs cleanly.
  - **Visitor and user paths give the same answers before and after.**
    Visitor reads; `resource_is_free`; the three visitor inserts; a
    client's profile edit and quote request; a supplier's edit, document
    withdrawal and cancellation-policy upsert (ON CONFLICT DO UPDATE); an
    administrator's taxonomy lock (LOCK … IN SHARE MODE) and category edit;
    and the paths 0059–0061 added: a visitor reading `legal_current`, a
    session's `session_check()` and its activity row, `my_sessions()`,
    `admin_users()`, `admin_set_role()` on a second factor, a legal draft
    saved twice (ON CONFLICT DO UPDATE) and published.
- [x] The whole integration suite passes on a seeded database built with
  the platform defaults and 0062, as visitor, user and system.
- [x] `scripts/live-migration-status.sh` knows 0062, read-only, and checks
  every part. Re-granted by hand, each of TRUNCATE on one table, DELETE on
  one table to `anon`, UPDATE on one sequence, or INSERT on the consent
  ledger reads as missing.
- [x] No screen changes, so there was nothing to check at 390px. There is
  no end-to-end suite yet.

## Not in this slice, and what remains

- **Function defaults.** Supabase also grants EXECUTE on new functions to
  `anon`. `tests/sql/06_function_grants.sql` already holds visitors to an
  allowlist of functions.
- **`supabase_admin`'s default entry.** Only `supabase_admin` or a
  superuser can change it, and only tables `supabase_admin` creates would
  use it.
- **`authenticated`'s DML.** Narrowing UPDATE/DELETE per table to where a
  policy exists is the same kind of work, with more call sites to check.
- **ACCESS EXCLUSIVE locks for `authenticated`.** On Postgres 17, LOCK
  modes above ROW EXCLUSIVE are allowed to holders of UPDATE, DELETE,
  TRUNCATE or MAINTAIN. After 0062 a signed-in user can still
  `lock table bookings in access exclusive mode`, because they keep UPDATE
  and DELETE there. No path reaches it (no PostgREST, no raw SQL for
  users). It goes away with narrowing `authenticated`'s DML, above.
- **Sequence SELECT and USAGE.** `anon` and `authenticated` keep both on
  every sequence, including those of server-only tables (`audit_log_id_seq`):
  they can read `last_value` (a row count) and burn ids with `nextval`.
  Decision 3 kept USAGE and SELECT; trimming them to the sequences behind
  tables each role inserts into is a follow-up. §3 of the test already
  allows it.
- **`reports_insert_any`.** `reports` takes inserts from anyone (`with
  check (true)`, 0011), and no app path writes it yet. Left as is:
  whether visitors may report a listing is a product decision, and this
  slice closed only the consent ledger, a legal record.
- **Owner-run views are still born writable.** A default ACL cannot tell a
  view from a table, so a new view without `security_invoker` starts with
  `anon=ar`, `authenticated=arwd`. §2b of the test fails such a migration
  until it revokes them.
