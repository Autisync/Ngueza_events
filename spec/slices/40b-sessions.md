# Slice 40b — sessions: see and end your devices, time limits, sign-out on sensitive changes

**Status:** in review; hand-checked at 390px on 2026-12-05 against a seeded local database (mock JWKS).
**Migration:** `supabase/migrations/0059_sessions.sql` (additive).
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
  `request.jwt.claims` (`claimsOf()`): `sub`, `session_id`, `aal`.
- `currentUser()` is memoised per request (React `cache`) and calls
  `session_check(session_id)` once. The function answers `ok`, `missing`
  (ended, signed out, not the caller's), `expired` (absolute limit or
  Supabase's own `not_after`) or `idle`. An expired or idle session is
  deleted there and then, so its refresh tokens die with it (cascade).
- Anything but `ok` signs the request out: the cookies are cleared and the
  person lands on `/entrar` with the existing "A sua sessão expirou" message.
  A page cannot change cookies while it renders, so it is sent through
  `/sessao-terminada`, a route handler that checks again, clears them, and
  continues to `/entrar?next=…`. A live session reaching that route is sent
  straight back.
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

**Administrators** (screens in slice 40c): `admin_user_sessions(user)` returns
the same shape as `my_sessions()`; `admin_end_user_sessions(user)` ends every
session of an account, writes `audit_log` (`note = 'sessions_ended'`, the
count in `before`) and returns the count. Both raise 42501 for anyone who is
not `is_admin()`.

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

## Rollout (a person, on live)

1. **Before merging,** apply **0059** to live. It is additive: today's build
   uses no table or function it changes. The slice-40b build calls
   `session_check()` on every signed-in request and cannot run without it.
2. **Merge.** Vercel deploys the slice-40b build.
3. `scripts/live-migration-status.sh` reports 0059 as applied when
   `session_activity`, `session_check` and the `profiles_end_sessions` trigger
   all exist.

Expected effect at deploy: sessions idle for more than 14 days (by their last
token refresh), or signed in more than 30 days ago, end on their next request.
Administrators idle for more than 30 minutes, or signed in more than 12 hours
ago, sign in again.

## Acceptance

- [ ] The access token's `session_id` and `aal` reach the database claims
      (`sub`, `session_id`, `aal`) on every `asUser` call made with
      `claimsOf()`.
- [ ] One `session_check()` per signed-in request; a deleted session signs the
      next request out (cookies cleared, `/entrar` says the session expired).
- [ ] Limits enforced in the database: 14 days idle / 30 days for a regular
      account, 30 minutes / 12 hours for an administrator, and Supabase's
      `not_after`; past them the session row and its refresh tokens are
      deleted.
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
- [ ] A password change ends every other session; a role change, suspension
      or deletion ends all of them (trigger), except a client registering a
      business.
- [ ] `admin_user_sessions` and `admin_end_user_sessions` work for
      administrators only; ending is recorded in `audit_log`.
- [ ] Tests: `tests/sql/17_sessions.sql` per role (anon, user, other user,
      admin) with limits, throttle and triggers; `tests/migration-0059.sh` on a
      database with existing sessions; `tests/integration/sessions.test.ts`;
      unit tests for the policy, the user-agent parser and IP masking, and the
      token's session id.
- [ ] `scripts/live-migration-status.sh` knows 0059; `spec/schema.sql`
      regenerated.
- [ ] Privacidade flagged for a human to update (above).
- [x] `/conta/sessoes` checked by hand at 390px against a seeded database: list, end one, end the others, end all, and a session ended elsewhere landing on `/entrar` with the expired message.
