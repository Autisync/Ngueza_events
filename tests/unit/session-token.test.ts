import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'

/**
 * Slice 40b — the session a token belongs to is read from its verified
 * `session_id` claim, and travels in the JWT claims the database sees.
 * No network: the JWKS fetch is answered here with a key made here.
 */

const URL_BASE = 'https://sessao-teste.supabase.co'
const SESSION = '7b0d6a52-4c1e-4f0b-9d3a-2a51c0e8f001'
let privateKey: CryptoKey
const realFetch = globalThis.fetch

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = URL_BASE
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key'
  const pair = await generateKeyPair('ES256', { extractable: true })
  privateKey = pair.privateKey
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/auth/v1/.well-known/jwks.json')) {
      return new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`unexpected fetch ${String(input)}`)
  }) as typeof fetch
})

afterAll(() => { globalThis.fetch = realFetch })

const token = (claims: Record<string, unknown>) =>
  new SignJWT({ aal: 'aal1', ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setSubject('40000000-0000-0000-0000-000000000091')
    .setIssuer(`${URL_BASE}/auth/v1`)
    .setExpirationTime('1h')
    .sign(privateKey)

describe('verifyAccessToken', () => {
  it('carries the session id from the token', async () => {
    const { verifyAccessToken } = await import('@/lib/auth')
    const user = await verifyAccessToken(await token({ session_id: SESSION, aal: 'aal2' }))
    expect(user).toMatchObject({ id: '40000000-0000-0000-0000-000000000091', sessionId: SESSION, aal: 'aal2' })
  })

  it('has no session id for a token without one, or with one that is not a uuid', async () => {
    const { verifyAccessToken } = await import('@/lib/auth')
    expect((await verifyAccessToken(await token({})))?.sessionId).toBeNull()
    expect((await verifyAccessToken(await token({ session_id: "x'; drop table" })))?.sessionId).toBeNull()
  })
})

describe('claimsOf', () => {
  it('puts the user, the session and the assurance level in the database claims', async () => {
    const { claimsOf } = await import('@/lib/db')
    expect(claimsOf({ id: 'u1', sessionId: SESSION, aal: 'aal1' })).toEqual({ sub: 'u1', session_id: SESSION, aal: 'aal1' })
    expect(claimsOf({ id: 'u1', sessionId: null, aal: 'aal2' })).toEqual({ sub: 'u1', aal: 'aal2' })
  })
})
