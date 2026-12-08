# Slice 40b — sessions: see and end your devices, time limits, sign-out on sensitive changes

**Status:** in review; hand-checked at 390px on 2026-12-05 and again after review fixes on 2026-12-08, against a seeded local database (mock JWKS).
**Migration:** `supabase/migrations/0059_sessions.sql` (additive, plus two tightenings: see Rollout).
**Follows:** slice 40 (two-factor sign-in for administrators). **Followed by:**
slice 40c (the admin screens: users, roles, and ending someone's sessions).

## Why

Until now the app trusted an access token for its whole hour on the strength
of its signature alone, and a session lived as long as its refresh token kept
being used. Nobody could see which devices were signed in to their account,
end one they did not recognise, or be sure that a password change or a
suspension signed anyone out before the next refresh. An administrator's
session lasted as long as anyone else's.

## Owner decisions (OWASP ASVS-style defaults)

| Account | Ends after this long without activity | Ends this long after signing in |
|---|---|---|
| Regular (`client`, `provider`) | 14 days | 30 days |
| Administrator (`profiles.role = 'admin'`) | 30 minutes | 12 hours |

Activity is written at most once per session per 60 seconds.

## The design

**Every signed-in request checks its session in the database.**
- `verifyAccessToken()` reads the token's `session_id` (Supabase puts it in
  every access token) and `aal`. `lib/db.ts` forwards all three in
  `request.jwt.claims`: `sub`, `session_id`, `aal`. Calls that pass
  `claimsOf(identity)` do so explicitly; every other `asUser(userId, …)` call
  gets them from the request's verified token when `userId` is the signed-in
  person (`setRequestClaims`, registered by `lib/auth.ts`, the token verified
  once per request). Outside a request (jobs, tests), or for any other id, the
  claims stay `{ sub }`.
- `currentUser()` is memoised per request (React `cache`) and calls
  `session_check(session_id)` once. The function answers `ok`, `missing`
  (ended, signed out, not the caller's), `expired` (absolute limit or
  Supabase's own `not_after`) or `idle`. An expired or idle session is
  deleted there and then, so its refresh tokens die with it (cascade).
- Anything but `ok` signs the request out: the cookies are cleared and the
  `ngz_expired` note is set. A page cannot change cookies while it renders,
  so it is sent through `/sessao-terminada?next=<path and query>`, a route
  handler that checks again, clears them, and goes back to that page. A
  public page (a search, a listing) then renders as it would for a visitor,
  its filters kept; a signed-in-only page sends the person on to
  `/entrar?next=…` itself, where "A sua sessão expirou" shows. A live session
  reaching that route is sent straight back.
- If the database is unreachable the request is treated as signed out but
  the cookies are kept: nothing says the session is over.

**Idle needs app-side activity.** `auth.sessions.refreshed_at` cannot serve:
`proxy.ts` refreshes a token before the page checks the session, so a refresh
would always look like fresh activity. `session_activity (session_id pk,
user_id, last_seen_at)` is written only by `session_check()`, at most once a
minute per session. RLS: the owner reads their own rows; nobody writes
directly. The migration backfills a row for every existing session from its
last token refresh, so the deploy signs out only sessions that really were
idle (`tests/migration-0059.sh`).

**One rule, two copies, one test.** The numbers live in `lib/session-policy.ts`
(pure, unit-tested) and in `session_policy(is_admin)` in the database.
`tests/integration/sessions.test.ts` asks the database for its numbers and
fails if they differ.

**People manage their own sessions** at `/conta/sessoes`, linked from
*Perfil e segurança* and from the account shell's navigation:
- each live session with a device label parsed server-side from the user agent
  (`lib/session-labels.ts`: browser + system, a small table, no dependency),
  a masked address (`102.218.x.x`, or the IPv6 /48), when it signed in, when
  it was last active, and "Esta sessão" on the current one;
- server actions, no client JavaScript: end one session, end all other
  sessions, end all (this device too, then `/entrar`);
- definer functions `my_sessions()`, `end_my_session(id)`,
  `end_my_other_sessions(current)`. A person can never see or end someone
  else's session; `sessions_of(user)`, which they share, is callable by no
  end-user role.
- "Terminar sessão" (`/sair`) now ends **this** session only
  (`/logout?scope=local`, and `end_my_session` in case Supabase could not be
  reached). It used to end every device (GoTrue's default `scope=global`).

**Sign-out on sensitive changes.**
- A password change (`/nova-palavra-passe`) ends every other session of the
  account; this one stays. The profile page says how many ended.
- The `profiles_end_sessions` trigger ends **all** sessions of an account when
  its `role` changes or its `status` becomes `suspended` or `deleted`. One
  exception: a client who registers a business becomes a `provider`
  themselves (`lib/onboarding.ts`). That grants no access and happens
  mid-form, so it does not sign them out.

- A password change that cannot end the other sessions (tried twice) is
  reported to Sentry, and the profile page tells the person to end them from
  `/conta/sessoes`; it never reports plain success.

**Administrators** (screens in slice 40c): `admin_user_sessions(user)` returns
the same shape as `my_sessions()` and records the look in `audit_log`
(`note = 'sessions_viewed'`; an administrator's own list is not recorded);
`admin_end_user_sessions(user)` ends every session of an account, writes
`audit_log` (`note = 'sessions_ended'`, the count in `before`) and returns the
count. Both raise 42501 for anyone who is not `is_admin()`. Neither checks
the token's `aal` yet: with `ADMIN_REQUIRE_MFA=1` the second factor is
enforced by the app (`requireProfile('admin')`, the admin layout), not by the
database. Slice 40c, which brings the screens that call these, decides how
the database learns that MFA is required (follow-up).

**Limits hold without the app.** `session_check()` judges a session only when
a request reaches the app. A session used only against Supabase's own API (a
stolen refresh token used with the anon key, say) would never be judged.
`sweep_ended_sessions()`, run by the existing five-minute job
(`app/api/cron/expire`, service role only), deletes every session past its
limits, which kills its refresh tokens. The three places that judge a session
(`session_check`, `sessions_of`, the sweep) share one rule, `session_state()`.

**A suspension stays in force.** Ending every session on a suspension means
nothing if the person signs in again and sets their status back:
`profiles_self_update` lets a user update their own row, and the column
grants cover every column. The `profiles_guard_account` trigger lets only an
administrator, or a server path (service role, a definer function such as
0016's email sync), change `status`, `email_verified`, `phone_verified` or
`deleted_at`. `is_admin()` now also requires `status = 'active'`, so a
suspended administrator who signs in again has no powers. (Supabase can still
issue tokens to a suspended account; every signed-in page already treats a
non-active profile as signed out.)

**Supabase's tables are not ours.** No migration creates or alters
`auth.sessions` or `auth.refresh_tokens`. The functions are SECURITY DEFINER,
owned by `postgres`, which reads and deletes them on live. The local test
shim (`tests/bootstrap/00_auth_shim.sql`) mirrors the columns used, with the
same names and types, and the cascade from a session to its refresh tokens.

## Privacy — for a person to act on

Session rows hold the IP address and the browser's user agent of every
signed-in device, and `session_activity` records when each was last used.
The Privacidade page must say so (what is kept, why: account security, and for
how long: until the session ends, at most 30 days). Legal text is written by a
person; this slice does not edit `/privacidade`.

## What ending a session does not do — the residual window

Ending a session (a password change, "Terminar", "Terminar todas", a
suspension, `admin_end_user_sessions`, the limits) deletes the
`auth.sessions` row, so its refresh tokens die and **every request through
the app** is signed out at once. An access token already issued for that
session is not revoked: Supabase's own API (PostgREST, with the anon key)
does not look at `auth.sessions`, so that token keeps working there, as that
person under RLS, until it expires. Today that is up to **one hour** (the
project's JWT expiry). The same holds for a session past its limits that
only the API uses: the sweep ends it within five minutes, and its last
access token lives on until it expires.

To shrink the window, a person sets **Supabase → Authentication → JWT expiry**
to 600 seconds (10 minutes); `proxy.ts` already refreshes five minutes
early, so people notice nothing. Optionally also set Supabase Auth's own
session time-box (30 days) and inactivity timeout (14 days) as an outer bound
that does not depend on this app. Neither is a code change. A database check
of the session in `is_admin()` or on writes is left out for now: the app's
requests are already checked once each, and the check would only cover the
API path that the JWT expiry already bounds.

## Rollout (a person, on live)

1. **Before applying,** run `scripts/live-migration-status.sh`. With 0059
   missing it says whether the connecting user can read **and delete**
   `auth.sessions`. 0059 checks this itself and refuses to apply without
   both (the backfill only reads, so without the check a missing DELETE
   would surface later, as failing session checks and failing suspensions).
2. **Before merging,** apply **0059** to live. Today's build keeps working:
   it uses nothing 0059 changes, except two deliberate tightenings it does
   not rely on (a user can no longer change their own status or verified
   flags; `is_admin()` requires an active account). Rehearsed: main's
   integration tests (362) pass against a database with this 0059 applied.
3. **Merge promptly** after applying, and Vercel deploys the slice-40b build.
   Between the two, the old build records no activity: an administrator
   session that existed at the apply is judged from the apply time, so if
   the deploy comes more than 30 minutes later, administrators sign in again
   at deploy.
4. Run `scripts/live-migration-status.sh` again: 0059 is applied when
   `session_activity`, `session_check`, `sweep_ended_sessions` and the
   `profiles_end_sessions` and `profiles_guard_account` triggers all exist.
5. Recommended, in the Supabase dashboard: JWT expiry 600 s (above).

Expected effect at deploy: sessions idle for more than 14 days (by their last
token refresh), or signed in more than 30 days ago, end on their next request
or at the next five-minute sweep. Administrators idle for more than 30
minutes, or signed in more than 12 hours ago, sign in again.

## Rollback

1. **The deploy alone:** revert it in Vercel. Safe: the previous build runs
   with 0059 applied (rehearsed above). The sweep stops; nothing else
   depends on it.
2. **0059 itself,** only after the slice-40b build is gone (it calls these
   functions on every signed-in request), in one transaction:

   ```sql
   drop trigger profiles_guard_account on profiles;
   drop trigger profiles_end_sessions on profiles;
   drop function profiles_guard_account(), profiles_end_sessions(),
     sweep_ended_sessions(), admin_end_user_sessions(uuid), admin_user_sessions(uuid),
     end_my_other_sessions(uuid), end_my_session(uuid), my_sessions(), sessions_of(uuid),
     session_check(uuid), session_state(timestamptz, timestamptz, timestamptz, boolean),
     current_session_id(), session_policy(boolean);
   drop table session_activity;
   create or replace function is_admin()
   returns boolean language sql stable security definer set search_path = public as $$
     select coalesce((select role = 'admin' from profiles where id = auth.uid()), false);
   $$;
   ```

   Sessions already ended stay ended; nothing in `auth` is changed back.

## Acceptance

- [ ] The access token's `session_id` and `aal` reach the database claims
      (`sub`, `session_id`, `aal`) on every `asUser` call made for the
      signed-in person, by id or with `claimsOf()`.
- [ ] One `session_check()` per signed-in request; a deleted session signs the
      next request out (cookies cleared, `/entrar` says the session expired).
- [ ] Limits enforced in the database: 14 days idle / 30 days for a regular
      account, 30 minutes / 12 hours for an administrator, and Supabase's
      `not_after`; past them the session row and its refresh tokens are
      deleted.
- [ ] Sessions past their limits that the app never sees are ended by the
      five-minute job (`sweep_ended_sessions`, service role only).
- [ ] `session_activity` has RLS (owner read, no direct writes) and is written
      at most once per session per 60 s.
- [ ] `lib/session-policy.ts` and `session_policy()` agree, checked by a test.
- [ ] `/conta/sessoes` lists the caller's sessions with device, masked IP,
      created, last active and "Esta sessão"; ends one, all others, or all.
      Linked from *Perfil e segurança* and the account navigation. No client
      JavaScript.
- [ ] Nobody sees or ends another person's session through `my_sessions`,
      `end_my_session` or `end_my_other_sessions`; `sessions_of` is not
      callable by `anon` or `authenticated`.
- [ ] A password change ends every other session, and says so when it
      could not; a role change, suspension or deletion ends all of them
      (trigger), except a client registering a business.
- [ ] Only an administrator or a server path changes an account's status,
      verified flags or `deleted_at`; a suspended administrator is not
      `is_admin()`.
- [ ] A session ended while a page loads returns to that page, query kept,
      signed out; a signed-in-only page goes on to `/entrar` with the
      expired message.
- [ ] `admin_user_sessions` and `admin_end_user_sessions` work for
      administrators only; looking at someone's sessions and ending them are
      both recorded in `audit_log`.
- [ ] The residual window (an issued access token outlives its session on
      Supabase's API until it expires), the rollback and the privilege
      pre-flight are written down above.
- [ ] Tests: `tests/sql/17_sessions.sql` per role (anon, user, other user,
      admin) with limits, throttle and triggers; `tests/migration-0059.sh` on a
      database with existing sessions; `tests/integration/sessions.test.ts`;
      unit tests for the policy, the user-agent parser and IP masking, and the
      token's session id.
- [ ] `scripts/live-migration-status.sh` knows 0059; `spec/schema.sql`
      regenerated.
- [ ] Privacidade flagged for a human to update (above).
- [x] `/conta/sessoes` checked by hand at 390px against a seeded database: list (dates as "6 de dez. de 2026, 14:58"), end one, end the others, end all; a session ended elsewhere returning a public search to itself with its query, signed out, and a signed-in-only page landing on `/entrar` with the expired message; the profile page's notice when ending the other sessions failed.
