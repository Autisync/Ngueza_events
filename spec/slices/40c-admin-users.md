# Slice 40c — administrators: every account, and the administrator role with guards

**Status:** in review; screens hand-checked at 390px on 2026-12-08 against a seeded local database (mock JWKS, aal1 and aal2 tokens).
**Migration:** `supabase/migrations/0060_admin_users_roles.sql` (additive, plus one tightening no screen relies on: see Rollout).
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
| *lock* — `pg_advisory_xact_lock`, then every active administrator's row `FOR UPDATE`; `is_admin()` checked again | |
| the account exists | P0002 `admin_set_role_target` |
| the role changes | 23514 `admin_set_role_unchanged` |
| the account is not the caller | 23514 `admin_set_role_self` |
| → admin: the account is active | 23514 `admin_set_role_inactive` |
| admin → provider: the account owns a supplier | 23514 `admin_set_role_no_supplier` |
| admin → anything: another active administrator remains | 23514 `admin_set_role_last_admin` |
| anything else (client ↔ provider) | 23514 `admin_set_role_transition` |

Every refusal names itself in the error's constraint field;
`lib/admin-users.ts` turns that into a reason and the page into a sentence.

*Why the lock.* One at a time, the self rule already keeps the caller as an
administrator, so the last one can never be demoted. Two at once can: A
demotes B while B demotes A, each sees two administrators, both succeed. With
the lock the second waits, then finds it is no longer an administrator (the
re-check; READ COMMITTED takes a new snapshot per statement). The row locks
also wait out a suspension of an administrator in flight.
`tests/concurrency-admins.sh` fires every administrator at every other one at
once (6 administrators, 30 sessions) and asserts exactly one is left, then two
administrators demoting each other ten times over; with the lock removed it
fails on the first round.

*Nobody steps around it.* `profiles_admin_all` lets an administrator update
any profile and 0017's `profiles_guard_role` lets an administrator change any
role, so a plain `UPDATE profiles SET role = 'admin'` would skip every guard
above. A new trigger, `profiles_guard_admin_role` (not SECURITY DEFINER, so
`current_user` is whoever issued the UPDATE), refuses a change to or from
`'admin'` by `authenticated` or `anon`. `admin_set_role`'s own UPDATE runs as
its owner. Client → provider (onboarding, 0017) and administrators changing
roles that do not involve `'admin'` are untouched; the service role and the
migration owner are held only by 0017, as before.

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
   (40b) build keeps working: it calls nothing 0060 adds or changes. The one
   tightening — a signed-in user can no longer change a role to or from
   `'admin'` with a plain UPDATE — refuses only what no screen does.
   Rehearsed: the branch's whole integration suite, 40b's included, passes
   against a database with 0060 applied.
3. Merge; Vercel deploys the 40c build.
4. Run `scripts/live-migration-status.sh` again: 0060 is applied when
   `admin_users`, `admin_user`, `admin_set_role` and the
   `profiles_guard_admin_role` trigger all exist.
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
   drop index profiles_created_keyset_idx, profiles_email_trgm, profiles_name_trgm;
   ```

## Open

- **Suspending an account that owns no supplier** has no screen; only the
  supplier page's "Conta do responsável" calls `setAccountStatus`. The user
  page is the natural home for it; owner decision 4 said to link rather than
  duplicate, so it is not added here.
- **Suspending the last active administrator** is not guarded:
  `setAccountStatus` (and a plain status UPDATE by an administrator) can
  suspend one, and a suspended administrator is not `is_admin()` (0059). The
  same lock and count could guard status; out of this slice's scope.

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
      leaving no active administrator, under a lock.
- [ ] Two (or more) administrators demoting each other at once leave exactly
      one (`tests/concurrency-admins.sh`).
- [ ] A role change to or from `'admin'` cannot be made by a signed-in user
      with a plain UPDATE, administrators included.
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
