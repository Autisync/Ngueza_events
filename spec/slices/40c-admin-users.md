# Slice 40c — administrators: every account, and the administrator role with guards

**Status:** in review; screens hand-checked at 390px on 2026-12-08 against a seeded local database (mock JWKS, aal1 and aal2 tokens).
**Migration:** `supabase/migrations/0060_admin_users_roles.sql` (additive, plus tightenings on `profiles` for signed-in users: see Rollout).
**Follows:** slice 40b (sessions), which it is stacked on: the role guard reads
the `aal` claim 40b passes to the database, and the user page uses 40b's
`admin_user_sessions` / `admin_end_user_sessions`.

## Why

An administrator could find a person only through the support console's
search, could not see when they last signed in or what they had accepted, and
the only way to make someone an administrator was `scripts/bootstrap-admin.sh`
or a hand-written `UPDATE` — which nothing stopped from removing the last
administrator, or from being done on a session that never passed a second
factor.

## Owner decisions

1. **`/admin/utilizadores`**: every account (profiles joined with
   `auth.users`, since `last_sign_in_at` lives there, through a definer
   function): email, name, role, status, created, last sign-in. Search by
   email, name or phone (at least 2 characters); filter by role and status;
   keyset pagination on `(created_at desc, id desc)`, no `OFFSET`.
   "Utilizadores" in the admin navigation.
2. **`/admin/utilizadores/[id]`**: profile, role, status, counts (bookings as
   client, suppliers owned, reviews written), legal acceptances (kind,
   version, when, context), sessions (`admin_user_sessions`) with "Terminar
   todas as sessões" (`admin_end_user_sessions`), and role actions.
3. **Roles**: any administrator may promote or demote, with every guard in the
   database (`admin_set_role(p_target, p_role)`): the caller is an
   administrator on an **aal2** session (from `request.jwt.claims`); allowed
   are client|provider → admin, admin → client, and admin → provider when the
   account owns a supplier; never the caller's own role; never the last
   administrator, under a lock so two concurrent demotions cannot leave none;
   recorded in `audit_log` (actor, target, before, after); the account's
   sessions end (40b's trigger). The screen says why when refused, in
   Portuguese, with its confirmation step on the page (no `confirm()`).
4. **Suspension** already exists (the supplier page's "Conta do responsável",
   `setAccountStatus`): the user page links to it rather than duplicating it.

## The design

**The list** is `admin_users(q, role, status, after_created, after_id, limit)`,
SECURITY DEFINER, raising 42501 unless `is_admin()`. Search is a
case-insensitive substring of the email or the name, or of the phone's digits
when the query looks like a phone number; under two characters it is ignored.
LIKE wildcards in the query are escaped. Pages are at most 100 rows; the next
page starts strictly after the last row's `(created_at, id)`.
`lib/admin-users.ts` asks for one row more than the page to know whether there
is a next one, and makes the cursor from the row's `created_at` **to the
microsecond** as Postgres formats it (a JS `Date` would drop the
microseconds and lose or repeat rows at a page boundary). A cursor that does
not parse is the first page. Three indexes: the keyset
`(created_at desc, id desc)`, and trigram on `lower(email)` and
`lower(full_name)` so `'%ana%'` does not scan 100k rows.

**One account** is `admin_user(id)`: the profile, `last_sign_in_at`, counts of
bookings as client, suppliers owned and reviews written, and up to 50 owned
suppliers (`owner_id` is a column no signed-in role reads since 0058, hence
the definer). Legal acceptances are read under RLS (0042 lets an
administrator read them), newest first, up to 50.

**The role** is `admin_set_role(target, role)`, SECURITY DEFINER. In order:

| Check | Refusal (SQLSTATE, constraint) |
|---|---|
| caller is `is_admin()` (active administrator) | 42501 `admin_set_role_admin` |
| the claims' `aal` is `aal2` | 42501 `admin_set_role_aal2` |
| role is one of client, provider, admin | 22023 `admin_set_role_role` |
| *lock* — every active administrator's row and the target's `FOR UPDATE`, in id order; `is_admin()` checked again | |
| the account exists | P0002 `admin_set_role_target` |
| the role changes | 23514 `admin_set_role_unchanged` |
| the account is not the caller | 23514 `admin_set_role_self` |
| → admin: the account is active | 23514 `admin_set_role_inactive` |
| admin → provider: the account owns a supplier | 23514 `admin_set_role_no_supplier` |
| admin → anything: another active administrator remains (a backstop, see below) | 23514 `admin_set_role_last_admin` |
| anything else (client ↔ provider) | 23514 `admin_set_role_transition` |

Every refusal names itself in the error's constraint field;
`lib/admin-users.ts` turns that into a reason and the page into a sentence.

*Why the locks.* One at a time, the self rule already keeps the caller as an
administrator, so the last one can never be demoted. Two at once could: A
demotes B while B demotes A, each sees two administrators, both succeed.
`admin_set_role` locks every active administrator's row, and the target's,
`FOR UPDATE` in id order, then checks `is_admin()` again. Anything else that
takes an administrator's powers away writes one of those rows, so it either
committed before (and the re-check, on a fresh READ COMMITTED snapshot, sees
it) or waits: another `admin_set_role`, a suspension by an administrator, or
a server path suspending the caller. The loser is refused as
`admin_set_role_admin`, "no longer an administrator".

The last-administrator count is a **backstop**: with self-demotion refused and
the caller re-checked under the locks, it is reached only if one of those
steps is weakened (removing the re-check turns case (a) below into
`last_admin`). The page keeps a sentence for it all the same.

The `UPDATE` also takes `FOR KEY SHARE` on the caller's row through
`audit_log.actor_id`'s foreign key (0018's `profiles_audit`). Before the
review fixes that lock, not the advisory lock, was what actually serialised
two administrators demoting each other; the argument above no longer depends
on it, and the 0060 comment says so, so a change to `audit_log` is not made
blind.

`tests/concurrency-admins.sh` (1) fires every administrator at every other one
at once (6 administrators, 30 sessions), asserts exactly one is left, then
repeats two administrators demoting each other ten times; (2) runs five
deterministic pairs, A's change held open for two seconds while B's starts,
and asserts B's exact refusal and the state after: (a) A demotes B / B
demotes A, (b) A suspends B / B demotes A, (c) A demotes B / B suspends A,
(d) A suspends B / B suspends A, (e) the service role suspends B / B demotes
A. Mutation-checked on a local database: removing the row locks fails
(1)'s ten rounds and (a), (b), (c), (e) (the 30-session run still ends with
one); removing the re-check fails (a), (b) and (e) (B is refused as
`last_admin` instead); removing the trigger's advisory lock fails (d);
removing the trigger's re-check fails (d). (1) passes with the re-check or
the trigger's advisory lock removed, which is why (2) exists.

*Nobody steps around it.* `profiles_admin_all` lets an administrator update
any profile and 0017's `profiles_guard_role` lets an administrator change any
role, so a plain `UPDATE profiles SET role = 'admin'` would skip every guard
above. A new trigger, `profiles_guard_admin_role` (not SECURITY DEFINER, so
`current_user` is whoever issued the UPDATE), refuses a change to or from
`'admin'` by `authenticated` or `anon`. `admin_set_role`'s own UPDATE runs as
its owner. Client → provider (onboarding, 0017) and administrators changing
roles that do not involve `'admin'` are untouched; the service role and the
migration owner are held only by 0017, as before.

Two more ways around it were found in review and are closed in 0060:

- **DELETE then INSERT.** `profiles_admin_all` is `for all`, and 0012 grants
  `authenticated` INSERT and DELETE, so an administrator on aal1 could delete
  any profile (every administrator's included) and insert it again as
  `'admin'`, with no trigger, no audit row, and the delete cascading through
  the account's rows. Nothing signed in inserts or deletes a profile (0016's
  definer trigger creates them; §37 deletion is a status), so 0060 revokes
  INSERT, DELETE and TRUNCATE on `profiles` from `authenticated` and `anon`.
- **Suspension.** Since 0059 a suspended administrator is no administrator, so
  suspending one is a demotion in all but name, and `profiles_admin_all`
  allowed it on aal1, of anyone including oneself, down to zero active
  administrators. `profiles_guard_admin_role` now also fires on `status`: when
  a signed-in user moves an administrator's account out of `active` (or back
  into it) it needs an aal2 session (42501 `admin_status_aal2`), never the
  caller's own account (23514 `admin_status_self`), takes an advisory lock
  (two administrators suspending each other each hold the other's row, so
  the rows cannot serialise them), re-checks `is_admin()` (42501
  `admin_status_admin`) and refuses leaving no active administrator (23514
  `admin_status_last_admin`, a backstop). `setAccountStatus` returns these as
  reasons and the supplier page's "Conta do responsável" shows them in
  Portuguese. A client's or supplier's account is suspended on aal1 as before.

*The audit row.* 0018's `profiles_audit` trigger already records a role change
with the caller as actor and `{role: old}` → `{role: new}`. `admin_set_role`
does not write a second row: one decision, one entry in *Registo de
alterações*. The SQL and integration tests assert exactly that row.

*Sessions.* 0059's `profiles_end_sessions` ends every session of the account
on the role change, as for any role change by an administrator.

**The screens** are server components with server actions and no client
JavaScript. The list's filters are a GET form; "Seguinte" is a link with the
cursor, "Primeira página" goes back to the start (keyset has no cheap
"previous"). On the user page the role buttons and "Terminar todas as
sessões" are links to `?confirmar=<role>` / `?confirmar=sessoes`, which render
a confirmation box with the consequence spelled out and a form posting to the
action, plus "Cancelar". The page offers only the changes the database would
allow (`roleChoices`), says why when there are none (own account, suspended
account), and on an aal1 session explains that a second factor is needed and
links to `/conta/seguranca` instead of showing buttons. A refusal comes back
as `?erro=<reason>` and is shown as a sentence. An administrator's own
sessions are ended from `/conta/sessoes`, not here.

**Suspension** stays where it is. The user page lists the account's suppliers
with a link to each one's "Conta do responsável" (now `#conta`); the supplier
page links back to the account ("Ver a conta"); the console's people results
link to the account too. *An account with no supplier has no suspension
screen* — the page says so. That gap predates this slice; see Open.

## Rollout (a person, on live)

1. **Before applying,** run `scripts/live-migration-status.sh`. With 0060
   missing it says whether the connecting user can read
   `auth.users.last_sign_in_at`. 0060 checks this itself and refuses to apply
   without it.
2. **After 0059 is applied, before merging 40c,** apply **0060**. The running
   (40b) build keeps working: it calls nothing 0060 adds or changes. The
   tightenings: a signed-in user can no longer change a role to or from
   `'admin'` with a plain UPDATE, nor insert, delete or truncate a profile
   (no screen does either); and suspending or reactivating an
   **administrator's** account from "Conta do responsável" needs an aal2
   session (the 40b build shows its generic error page for that refusal; the
   40c build shows the reason).
   Rehearsed: the branch's whole integration suite, 40b's included, passes
   against a database with 0060 applied.
3. Merge; Vercel deploys the 40c build.
4. Run `scripts/live-migration-status.sh` again: 0060 is applied when
   `admin_users`, `admin_user`, `admin_set_role` and the
   `profiles_guard_admin_role` trigger all exist, `authenticated` no longer
   holds DELETE on `profiles`, and `reviews_author_idx` exists.
5. To change roles an administrator needs an aal2 session (slice 40's
   two-factor sign-in) **even when `ADMIN_REQUIRE_MFA` is off**: the owner's
   decision puts the check in the database. Until an administrator has
   enrolled a factor, roles are changed only the old way
   (`scripts/bootstrap-admin.sh` for the first administrator).

## Rollback

1. **The deploy alone:** revert it in Vercel. The 40b build runs with 0060
   applied.
2. **0060 itself,** after the 40c build is gone, in one transaction:

   ```sql
   drop trigger profiles_guard_admin_role on profiles;
   drop function profiles_guard_admin_role(), admin_set_role(uuid, text), admin_user(uuid),
     admin_users(text, text, text, timestamptz, uuid, integer);
   drop index profiles_created_keyset_idx, profiles_email_trgm, profiles_name_trgm, reviews_author_idx;
   -- Only if the DELETE + INSERT bypass is acceptable again (it is not):
   -- grant insert, delete on profiles to authenticated; grant insert on profiles to anon;
   ```

## Open

- **Suspending an account that owns no supplier** has no screen; only the
  supplier page's "Conta do responsável" calls `setAccountStatus`. The user
  page is the natural home for it; owner decision 4 said to link rather than
  duplicate, so it is not added here.
- **A server path suspending an administrator** (service role, migration
  owner) is trusted and takes no lock in the trigger. `admin_set_role` waits
  it out (case (e)); two such paths, or one racing a signed-in suspension,
  are not guarded. No code suspends anyone as the service role today.
- **Deleting an administrator's account through the §37 flow** runs as a
  definer and is not held by the status guard; it cannot leave zero
  administrators unless the last one deletes their own account.
- **TRUNCATE on other tables.** 0060 revokes TRUNCATE on `profiles`; on
  Supabase the default grants may give `authenticated` TRUNCATE on every
  public table (0059 revoked it on `session_activity`). TRUNCATE skips RLS.
  Worth checking on live (read-only) and revoking across the schema in its
  own migration.

## Acceptance

- [ ] `/admin/utilizadores` lists every account with email, name, role,
      status, created and last sign-in; search by email, name or phone (2+
      characters), filters by role and status; keyset pagination on
      `(created_at desc, id desc)`, no `OFFSET`; "Utilizadores" in the admin
      navigation. No client JavaScript.
- [ ] `/admin/utilizadores/[id]` shows profile, role, status, counts (bookings
      as client, suppliers owned, reviews written), legal acceptances (kind,
      version, when, context), sessions with "Terminar todas as sessões"
      behind a confirmation step, and the role actions behind a confirmation
      step. No client JavaScript, no `confirm()`.
- [ ] `admin_users`, `admin_user` and `admin_set_role` are SECURITY DEFINER
      with `search_path` set, not executable by `anon`, and refuse every
      non-administrator themselves.
- [ ] `admin_set_role` requires an aal2 session; allows exactly client|provider
      → admin, admin → client, admin → provider with a supplier; refuses the
      caller's own role, an inactive account becoming an administrator, and
      leaving no active administrator, under row locks.
- [ ] Two (or more) administrators demoting each other at once leave exactly
      one; deterministic pairs (demote/demote, suspend/demote, demote/suspend,
      suspend/suspend, service role/demote) end with the second refused as no
      longer an administrator (`tests/concurrency-admins.sh`).
- [ ] A role change to or from `'admin'` cannot be made by a signed-in user
      with a plain UPDATE, administrators included, nor by DELETE then INSERT
      of the profile (no INSERT, DELETE or TRUNCATE on `profiles` for
      `authenticated` or `anon`).
- [ ] Suspending or reactivating an administrator's account by a signed-in
      user needs an aal2 session, never the caller's own account, and never
      leaves no active administrator; "Conta do responsável" shows the reason
      in Portuguese.
- [ ] A role change is in `audit_log` once, with the administrator as actor and
      the role before and after, and ends every session of the account.
- [ ] The page shows the reason for a refusal in Portuguese.
- [ ] Suspension is linked (supplier page "Conta do responsável"), not
      duplicated; the console and the supplier page link to the account.
- [ ] Tests: `tests/sql/18_admin_users.sql` per role (anon, client, supplier,
      admin aal1, admin aal2, suspended admin) for listing, detail and every
      `admin_set_role` guard; `tests/concurrency-admins.sh` for the race;
      `tests/sql/06_function_grants.sql` covers the new functions;
      `tests/integration/admin-users.test.ts` for the loaders and the role
      action; unit tests for the labels, the offered choices and the cursor.
- [ ] `scripts/live-migration-status.sh` knows 0060 and its privilege;
      `spec/schema.sql` regenerated.
- [x] Both screens checked by hand at 390px against a seeded database: the list (search, role filter, "Seguinte" to page 2 of 64 accounts), a user page (facts, counts, sessions, acceptances), make administrator through the confirmation step (sessions ended, one audit row), a real database refusal shown as a sentence (the role changed elsewhere between the confirmation and the click: "A conta já tem essa função."), the aal1 page offering no role buttons and linking to the second factor, the own-account page, and ending a user's sessions through its confirmation step.
