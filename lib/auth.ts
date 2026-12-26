// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Handles session tokens.
import 'server-only'

import { cache } from 'react'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose'
import { asSystem, claimsOf, setRequestClaims } from '@/lib/db'
import { checkSession, endMySession } from '@/lib/sessions'
import { missingRequirementsSql } from '@/lib/legal'
import { publicConfig } from '@/lib/supabase'
import {
  acceptancePath, needsAcceptance, parseMissing, type SignupRequirement,
} from '@/lib/signup-acceptance'

/**
 * Authentication (§12, §13, §36).
 *
 * Supabase Auth is the identity provider. It is NOT the data path — reads
 * and writes go through `lib/db.ts` as `anon` or `authenticated`, so the
 * policies in 0011 do the authorising. All this layer does is establish,
 * verify and refresh *who* is asking.
 *
 * Access tokens are ES256 and the project publishes a JWKS, so they are
 * verified locally against the public key. The alternative — asking
 * /auth/v1/user on every request — puts a network round trip in front of
 * every authenticated page, which on Angolan connections is exactly the
 * latency §41 says not to add.
 */

const ACCESS_COOKIE = 'ngz_at'
const REFRESH_COOKIE = 'ngz_rt'

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined

function keys() {
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${publicConfig().url}/auth/v1/.well-known/jwks.json`), {
      cacheMaxAge: 10 * 60 * 1000,
      cooldownDuration: 30 * 1000,
    })
  }
  return jwks
}

export interface AuthedUser {
  id: string
  email: string | null
  expiresAt: number
  /** Authenticator assurance level: 'aal2' once this session has passed a
   *  second factor (slice 40). Read from the verified token, never trusted
   *  from anywhere else. */
  aal: 'aal1' | 'aal2'
  /** The Supabase session (auth.sessions.id) this token belongs to, from
   *  its `session_id` claim (slice 40b). Null in a token without one,
   *  which currentUser() treats as signed out. */
  sessionId: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Verified locally. Returns null for absent, malformed or expired tokens. */
export async function verifyAccessToken(token: string): Promise<AuthedUser | null> {
  try {
    const { payload } = await jwtVerify(token, keys(), {
      issuer: `${publicConfig().url}/auth/v1`,
      // Pin the algorithm. Accepting whatever the header claims is how
      // "alg: none" and HS/RS confusion attacks work.
      algorithms: ['ES256'],
    })
    return payloadToUser(payload)
  } catch {
    return null
  }
}

function payloadToUser(payload: JWTPayload): AuthedUser | null {
  const id = typeof payload.sub === 'string' ? payload.sub : null
  if (!id) return null
  return {
    id,
    email: typeof payload.email === 'string' ? payload.email : null,
    expiresAt: typeof payload.exp === 'number' ? payload.exp : 0,
    aal: payload.aal === 'aal2' ? 'aal2' : 'aal1',
    sessionId: typeof payload.session_id === 'string' && UUID.test(payload.session_id) ? payload.session_id : null,
  }
}

// ---------------------------------------------------------------------
// GoTrue
// ---------------------------------------------------------------------
export interface Session {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

export type AuthError =
  | 'invalid_credentials'
  | 'email_not_confirmed'
  | 'email_taken'
  | 'weak_password'
  | 'rate_limited'
  | 'unknown'

/**
 * clientIp: the visitor's address, forwarded so Supabase Auth's per-IP
 * limits apply to the visitor rather than to this server — every call
 * reaches it from the app's own IP otherwise, so one person's failed
 * attempts throttled everybody (slice 33). Whether hosted Supabase honours
 * X-Forwarded-For from this caller is not verified here; if it does not,
 * nothing changes, and lib/rate-limit.ts limits per visitor regardless.
 */
async function gotrue(path: string, body: unknown, clientIp?: string | null): Promise<Response> {
  const { url, anonKey } = publicConfig()
  return fetch(`${url}/auth/v1${path}`, {
    method: 'POST',
    headers: {
      apikey: anonKey, 'content-type': 'application/json',
      ...(clientIp ? { 'x-forwarded-for': clientIp } : {}),
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  })
}

function classify(status: number, payload: { error_code?: string; msg?: string; error?: string }): AuthError {
  const code = payload.error_code ?? ''
  const message = `${payload.msg ?? ''} ${payload.error ?? ''}`.toLowerCase()
  if (status === 429) return 'rate_limited'
  if (code === 'email_not_confirmed' || message.includes('not confirmed')) return 'email_not_confirmed'
  if (code === 'user_already_exists' || message.includes('already registered')) return 'email_taken'
  if (code === 'weak_password' || message.includes('password should be')) return 'weak_password'
  if (status === 400 || status === 401) return 'invalid_credentials'
  return 'unknown'
}

function toSession(data: { access_token: string; refresh_token: string; expires_at?: number; expires_in?: number }): Session {
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: data.expires_at ?? Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
  }
}

export type SignInResult = { ok: true; session: Session } | { ok: false; error: AuthError }

export async function signIn(email: string, password: string, clientIp?: string | null): Promise<SignInResult> {
  const response = await gotrue('/token?grant_type=password', { email, password }, clientIp)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) return { ok: false, error: classify(response.status, data) }
  return { ok: true, session: toSession(data) }
}

export type SignUpResult =
  | { ok: true; needsEmailConfirmation: boolean; session: Session | null; userId: string | null }
  | { ok: false; error: AuthError }

export async function signUp(
  email: string,
  password: string,
  fullName?: string,
  clientIp?: string | null,
): Promise<SignUpResult> {
  // `data` lands in raw_user_meta_data, which the person controls. The
  // 0016 trigger reads the role from raw_APP_meta_data instead, so
  // nothing here can grant a role.
  const response = await gotrue('/signup', {
    email,
    password,
    data: fullName ? { full_name: fullName } : {},
  }, clientIp)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) return { ok: false, error: classify(response.status, data) }

  // The new account's id, so the action can record what it accepted (0042):
  // the user object, or the session's user when no confirmation is needed.
  const userId = (data.user?.id ?? data.id ?? null) as string | null
  if (data.access_token) {
    return { ok: true, needsEmailConfirmation: false, session: toSession(data), userId }
  }
  return { ok: true, needsEmailConfirmation: true, session: null, userId }
}

export async function refreshSession(refreshToken: string): Promise<Session | null> {
  const response = await gotrue('/token?grant_type=refresh_token', { refresh_token: refreshToken })
  if (!response.ok) return null
  const data = await response.json().catch(() => null)
  return data?.access_token ? toSession(data) : null
}

export async function requestPasswordReset(email: string, redirectTo: string, clientIp?: string | null): Promise<void> {
  // Always resolves. Telling a stranger whether an address has an account
  // is an enumeration oracle.
  await gotrue(`/recover?redirect_to=${encodeURIComponent(redirectTo)}`, { email }, clientIp).catch(() => {})
}

export async function updatePassword(accessToken: string, password: string): Promise<boolean> {
  const { url, anonKey } = publicConfig()
  const response = await fetch(`${url}/auth/v1/user`, {
    method: 'PUT',
    headers: {
      apikey: anonKey,
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ password }),
    cache: 'no-store',
  })
  return response.ok
}

/**
 * Signs out THIS session. GoTrue's /logout defaults to scope=global, which
 * ended every device at once; with sessions listed per device (slice 40b),
 * "Terminar sessão" means this one, and ending the others is its own
 * action on /conta/sessoes.
 */
export async function revoke(accessToken: string): Promise<void> {
  const { url, anonKey } = publicConfig()
  await fetch(`${url}/auth/v1/logout?scope=local`, {
    method: 'POST',
    headers: { apikey: anonKey, authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
  }).catch(() => {})
}

/**
 * "Continuar com Google" — a plain link, not a fetch. GoTrue's
 * /authorize is a full-page redirect into Google's own consent screen
 * and back, so it has to be navigable without JavaScript; there is
 * nowhere to attach a header to a browser navigation, which is why this
 * needs no apikey the way the fetch-based calls above do.
 *
 * Supabase's own callback (configured in its dashboard, not here) lands
 * the browser back at redirectTo with the session in the URL
 * *fragment*, never a query string — the server never sees it. GoogleCallback
 * (app/auth/google/GoogleCallback.tsx) reads it client-side, exactly the
 * same shape app/nova-palavra-passe/Recover.tsx already uses for a
 * password-recovery link.
 */
/**
 * Null, not a throw, when Supabase's public config is missing — a
 * decorative "Continuar com Google" shortcut must never be able to take
 * the entire /entrar or /criar-conta page down with it. Both callers
 * render the form either way; this only decides whether the Google
 * button appears above it.
 */
export function googleAuthorizeUrl(redirectTo: string): string | null {
  let url: string
  try {
    ;({ url } = publicConfig())
  } catch {
    return null
  }
  return `${url}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectTo)}`
}

// ---------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
}

// ---------------------------------------------------------------------
// Fragment-delivered sessions (slice e11)
// ---------------------------------------------------------------------
// Google sign-in and password recovery both hand this app a token pair in
// the URL fragment, and a page of ours posts it to a route that stored it
// as THE session. Nothing tied the fragment to a flow this browser began,
// so a link carrying an attacker's own tokens signed the visitor into the
// attacker's account, silently replacing their own (login CSRF): whatever
// they then typed (a phone number, a payment proof) landed where the
// attacker could read it.
//
// Google: the flow now starts at /auth/google/iniciar, which sets a random
// state in an httpOnly cookie and puts the same value in redirect_to; the
// callback stores the session only when the two match, once.
//
// Recovery: the mail is often opened on another device than the one that
// asked, so a cookie cannot be required. Instead the recovery pair is held
// apart (two short cookies), never as the session; the page names the
// account it is for, and only setting a new password for it turns the
// pair into the session.

const OAUTH_STATE_COOKIE = 'ngz_oauth'
const RECOVERY_ACCESS_COOKIE = 'ngz_rc_at'
const RECOVERY_REFRESH_COOKIE = 'ngz_rc_rt'

/** Compared without an early exit on the first differing character. */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Starts "Continuar com Google": the state cookie and the authorize URL
 *  carrying the same state. Null when Supabase is not configured. */
export async function startGoogleSignIn(redirectBase: string, next: string): Promise<string | null> {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  const state = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  const url = googleAuthorizeUrl(`${redirectBase}/auth/google?next=${encodeURIComponent(next)}&state=${state}`)
  if (!url) return null
  const jar = await cookies()
  jar.set(OAUTH_STATE_COOKIE, state, { ...cookieOptions, maxAge: 600 })
  return url
}

/** Whether `presented` is the state this browser's flow began with. Used
 *  up either way: a state works once. */
export async function takeOAuthState(presented: unknown): Promise<boolean> {
  const jar = await cookies()
  const expected = jar.get(OAUTH_STATE_COOKIE)?.value
  jar.delete(OAUTH_STATE_COOKIE)
  return typeof presented === 'string' && !!expected && sameString(presented, expected)
}

/** Holds a verified recovery pair for 15 minutes, apart from the session. */
export async function holdRecoverySession(session: Session): Promise<void> {
  const jar = await cookies()
  jar.set(RECOVERY_ACCESS_COOKIE, session.accessToken, { ...cookieOptions, maxAge: 15 * 60 })
  jar.set(RECOVERY_REFRESH_COOKIE, session.refreshToken, { ...cookieOptions, maxAge: 15 * 60 })
}

/** The held recovery pair, if any. */
export async function readRecoverySession(): Promise<{ access: string; refresh: string } | null> {
  const jar = await cookies()
  const access = jar.get(RECOVERY_ACCESS_COOKIE)?.value
  const refresh = jar.get(RECOVERY_REFRESH_COOKIE)?.value
  return access && refresh ? { access, refresh } : null
}

export async function clearRecoverySession(): Promise<void> {
  const jar = await cookies()
  jar.delete(RECOVERY_ACCESS_COOKIE)
  jar.delete(RECOVERY_REFRESH_COOKIE)
}

export async function storeSession(session: Session): Promise<void> {
  const jar = await cookies()
  jar.set(ACCESS_COOKIE, session.accessToken, { ...cookieOptions, maxAge: 60 * 60 })
  jar.delete('ngz_expired')
  jar.set(REFRESH_COOKIE, session.refreshToken, { ...cookieOptions, maxAge: 60 * 60 * 24 * 30 })
}

export async function clearSession(): Promise<void> {
  const jar = await cookies()
  jar.delete(ACCESS_COOKIE)
  jar.delete(REFRESH_COOKIE)
}

/**
 * "Terminar sessão": this device only. Supabase ends the session on
 * /logout; the database call ends it too in case Supabase could not be
 * reached, so the next request with the old token is refused either way.
 */
export async function signOutHere(): Promise<void> {
  const { access } = await readTokens()
  if (access) {
    const user = await verifyAccessToken(access)
    await revoke(access)
    if (user?.sessionId) {
      await endMySession(user, user.sessionId).catch((e) => console.error('end session', e))
    }
  }
  await clearSession()
}

export async function readTokens(): Promise<{ access?: string; refresh?: string }> {
  const jar = await cookies()
  return {
    access: jar.get(ACCESS_COOKIE)?.value,
    refresh: jar.get(REFRESH_COOKIE)?.value,
  }
}

export const COOKIES = { access: ACCESS_COOKIE, refresh: REFRESH_COOKIE }

/** /entrar reads it to say "A sua sessão expirou" (slice 43). */
const EXPIRED_COOKIE = 'ngz_expired'

/** Clears a session that is over (slice 40b), the browser half of it: the
 *  database half was ended by session_check(), or by whoever ended it. */
export const SESSION_ENDED_PATH = '/sessao-terminada'

/**
 * Forget this device's tokens and say why on /entrar. In a server action
 * or route handler the cookies can be changed here and now; while a page
 * renders they cannot, so the page is sent to SESSION_ENDED_PATH, a route
 * handler that clears them and continues to /entrar.
 */
async function forgetEndedSession(): Promise<void> {
  const jar = await cookies()
  try {
    jar.delete(ACCESS_COOKIE)
    jar.delete(REFRESH_COOKIE)
    jar.set(EXPIRED_COOKIE, '1', { ...cookieOptions, httpOnly: false, maxAge: 300 })
  } catch {
    // The path and its query (proxy.ts), so a shared search or listing
    // link keeps its filters on the way back.
    const h = await headers()
    const path = h.get('x-url') || h.get('x-pathname') || '/'
    redirect(`${SESSION_ENDED_PATH}?next=${encodeURIComponent(path)}`)
  }
}

/** The verified access token of this request, once per request. Says who
 *  is asking, not whether their session is still good: currentUser()
 *  decides that. */
const tokenUser = cache(async function tokenUser(): Promise<AuthedUser | null> {
  const { access } = await readTokens()
  return access ? verifyAccessToken(access) : null
})

// Every asUser(userId, ...) call made for the signed-in person carries
// their session_id and aal into request.jwt.claims, not only the calls
// that pass claimsOf() (slice 40b, owner decision 1).
setRequestClaims(async (sub) => {
  const user = await tokenUser()
  return user && user.id === sub ? claimsOf(user) : null
})

// ---------------------------------------------------------------------
// What callers actually use
// ---------------------------------------------------------------------

/**
 * The signed-in person, or null.
 *
 * A valid signature is not enough (slice 40b): the token's session must
 * still exist and be inside its limits, so ending a session — from
 * /conta/sessoes, a password change, a suspension, an administrator —
 * signs that device out on its next request rather than when the token
 * expires up to an hour later. One database call, memoised per request
 * (React's cache) like currentProfile.
 */
export const currentUser = cache(async function currentUser(): Promise<AuthedUser | null> {
  const user = await tokenUser()
  if (!user) return null

  let verdict: Awaited<ReturnType<typeof checkSession>>
  try {
    verdict = await checkSession(user)
  } catch (error) {
    // The database is unreachable: treat the request as signed out, the
    // safe direction to fail, but keep the cookies, since nothing says
    // the session is over.
    console.error('session check', error)
    return null
  }
  if (verdict === 'ok') return user
  await forgetEndedSession()
  return null
})

export interface Profile {
  id: string
  email: string
  fullName: string | null
  /** E.164, as the booking form saves it (slice 30). */
  phone: string | null
  role: 'client' | 'provider' | 'admin'
  emailVerified: boolean
  phoneVerified: boolean
  status: 'active' | 'suspended' | 'deleted'
  /** This request's session (slice 40b), carried from the token so the
   *  session screens can mark it and pass it to the database. */
  sessionId: string | null
  aal: 'aal1' | 'aal2'
}

/**
 * The role lives in `profiles`, not in the token — it is what RLS reads,
 * and a role change must take effect immediately rather than at the next
 * token refresh.
 */
// Memoised per request (React's cache): the dashboard layout, the page and
// the header all ask, and the answer cannot change mid-render. Outside a
// server-component render, cache() simply calls through.
const currentAccount = cache(async function currentAccount(): Promise<
  { profile: Profile; missing: SignupRequirement[] } | null
> {
  const user = await currentUser()
  if (!user) return null

  return asSystem(async (c) => {
    const { rows } = await c.query<{
      id: string; email: string; full_name: string | null; phone: string | null
      role: Profile['role']; email_verified: boolean
      phone_verified: boolean; status: Profile['status']; missing: string[]
    }>(
      `select id, email, full_name, phone, role, email_verified, phone_verified, status,
              ${await missingRequirementsSql(c)} as missing
         from profiles where id = $1`,
      [user.id],
    )
    const row = rows[0]
    if (!row || row.status !== 'active') return null
    return {
      profile: {
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        phone: row.phone,
        role: row.role,
        emailVerified: row.email_verified,
        phoneVerified: row.phone_verified,
        status: row.status,
        sessionId: user.sessionId,
        aal: user.aal,
      },
      missing: parseMissing(row.missing),
    }
  })
})

/**
 * The signed-in person's active profile, or null.
 *
 * Also null while the account has not yet accepted the terms and stated
 * it is 18 or over (slice 41c): every page, server action and route that
 * asks for the profile treats it as not signed in, so nothing written on
 * someone's behalf can skip the screen, whichever page a request claims to
 * come from. pendingAcceptance() is the one way to see such an account,
 * for the screen itself. Administrators are exempt.
 */
export const currentProfile = cache(async function currentProfile(): Promise<Profile | null> {
  const account = await currentAccount()
  if (!account || needsAcceptance(account.profile.role, account.missing)) return null
  return account.profile
})

/**
 * An active account that must still see the acceptance screen, and what
 * it lacks; null for everyone else (signed out, inactive, or done).
 */
export const pendingAcceptance = cache(async function pendingAcceptance(): Promise<
  { profile: Profile; missing: SignupRequirement[] } | null
> {
  const account = await currentAccount()
  return account && needsAcceptance(account.profile.role, account.missing) ? account : null
})

/**
 * Whether the account a session was just issued to must see the one-time
 * screen first, asked by id: at sign-in the request's own cookies are not
 * yet that session's. Lets sign-in go straight to the screen with the
 * whole destination, fragment included, instead of being bounced there by
 * the next page.
 */
export async function needsSignupAcceptance(userId: string): Promise<boolean> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ role: string; missing: string[] }>(
      `select role, ${await missingRequirementsSql(c)} as missing from profiles where id = $1 and status = 'active'`,
      [userId],
    )
    return rows[0] ? needsAcceptance(rows[0].role, parseMissing(rows[0].missing)) : false
  })
}

/**
 * Where this request was going (proxy.ts sets it): a page, or the page a
 * server action was posted from. Route handlers have no page to return to.
 */
async function requestedPath(): Promise<string | null> {
  const h = await headers()
  return h.get('x-url') || h.get('x-pathname') || null
}

/** Sends an account that must still accept to the screen, back here afterwards. */
export async function redirectIfPendingAcceptance(): Promise<void> {
  if (await pendingAcceptance()) redirect(acceptancePath(await requestedPath()))
}

export async function requireProfile(role?: Profile['role']): Promise<Profile> {
  const profile = await currentProfile()
  if (!profile) {
    // A server action posted by an account that has not accepted yet:
    // refused, and the person is shown why (slice 41c).
    await redirectIfPendingAcceptance()
    throw new Error('UNAUTHENTICATED')
  }
  if (role && profile.role !== role && profile.role !== 'admin') {
    throw new Error('FORBIDDEN')
  }
  // Every admin action calls requireProfile('admin'): the second factor is
  // enforced here as well as in the admin layout, so a server action cannot
  // be posted from a session that never passed it (slice 40).
  if (role === 'admin' && !(await adminMfaSatisfied())) throw new Error('MFA_REQUIRED')
  return profile
}

/** Whether admin MFA is enforced in this environment. Off until an
 *  administrator has enrolled, so turning it on cannot lock everyone out. */
export const adminMfaRequired = () => process.env.ADMIN_REQUIRE_MFA?.trim() === '1'

/** true when MFA is not required, or this session has passed it (aal2). */
export async function adminMfaSatisfied(): Promise<boolean> {
  if (!adminMfaRequired()) return true
  return (await currentUser())?.aal === 'aal2'
}
