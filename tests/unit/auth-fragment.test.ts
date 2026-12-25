import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Slice e11: login CSRF through the URL fragment. /auth/google and
 * /nova-palavra-passe posted whatever #access_token they found to a route
 * that stored it as the session, so a link carrying an attacker's tokens
 * signed the visitor into the attacker's account. Now Google completes
 * only a flow this browser began (state cookie), and a recovery pair is
 * held apart from the session until its new password is set.
 */

const jar = new Map<string, string>()
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value) },
    delete: (name: string) => { jar.delete(name) },
  }),
  headers: async () => new Headers(),
}))
vi.mock('@/lib/auth', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth')>()
  return {
    ...actual,
    verifyAccessToken: async (token: string) =>
      token === 'valid' ? { id: '40000000-0000-0000-0000-000000000090', email: 'ana@exemplo.ao', expiresAt: 9e9, aal: 'aal1', sessionId: null } : null,
    needsSignupAcceptance: async () => false,
  }
})

const post = (path: string, body: object) => new Request(`https://ngueza.co.ao${path}`, {
  method: 'POST',
  headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

beforeEach(() => {
  jar.clear()
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
})

describe('Google sign-in', () => {
  it('stores no session for tokens from a flow this browser never began', async () => {
    const { POST } = await import('@/app/api/auth/callback/route')
    const res = await POST(post('/api/auth/callback', { accessToken: 'valid', refreshToken: 'r', state: 'ab'.repeat(16) }))
    expect(res.status).toBe(403)
    expect(jar.has('ngz_at')).toBe(false)
  })

  it('completes the flow that /auth/google/iniciar began, once', async () => {
    const { startGoogleSignIn } = await import('@/lib/auth')
    const url = await startGoogleSignIn('https://ngueza.co.ao', '/conta')
    const redirectTo = new URL(new URL(url!).searchParams.get('redirect_to')!)
    const state = redirectTo.searchParams.get('state')!
    expect(state).toMatch(/^[0-9a-f]{32}$/)
    expect(jar.get('ngz_oauth')).toBe(state)

    const { POST } = await import('@/app/api/auth/callback/route')
    expect((await POST(post('/api/auth/callback', { accessToken: 'valid', refreshToken: 'r', state }))).status).toBe(204)
    expect(jar.get('ngz_at')).toBe('valid')

    jar.delete('ngz_at')
    expect((await POST(post('/api/auth/callback', { accessToken: 'valid', refreshToken: 'r', state }))).status).toBe(403)
    expect(jar.has('ngz_at')).toBe(false)
  })
})

describe('password recovery', () => {
  it('holds the pair apart and names the account, without signing anyone in', async () => {
    const { POST } = await import('@/app/api/auth/recover/route')
    const res = await POST(post('/api/auth/recover', { accessToken: 'valid', refreshToken: 'r' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ email: 'ana@exemplo.ao' })
    expect(jar.has('ngz_at')).toBe(false)
    expect(jar.has('ngz_rt')).toBe(false)
    expect(jar.get('ngz_rc_at')).toBe('valid')
  })

  it('refuses a token that does not verify', async () => {
    const { POST } = await import('@/app/api/auth/recover/route')
    expect((await POST(post('/api/auth/recover', { accessToken: 'forged', refreshToken: 'r' }))).status).toBe(401)
    expect(jar.size).toBe(0)
  })
})
