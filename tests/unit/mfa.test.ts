import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyCode } from '@/lib/mfa'

/**
 * Slice e11: lib/auth.ts forwarded the visitor's IP to Supabase Auth, lib/mfa.ts
 * did not, so Supabase's per-IP MFA limit counted this server's one address
 * for everybody. Both MFA calls now carry it.
 */
const seen: Array<Record<string, string>> = []

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://auth.example.invalid')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key')
  seen.length = 0
  vi.stubGlobal('fetch', async (url: string, init: { headers: Record<string, string> }) => {
    seen.push(init.headers)
    const body = String(url).endsWith('/challenge') ? { id: 'challenge-1' } : { access_token: 'a', refresh_token: 'r', expires_in: 3600 }
    return new Response(JSON.stringify(body), { status: 200 })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('verifyCode', () => {
  it('forwards the visitor\'s IP on the challenge and on the verify', async () => {
    expect(await verifyCode('token', '11111111-1111-1111-1111-111111111111', '123456', '41.1.2.3')).not.toBeNull()
    expect(seen).toHaveLength(2)
    for (const h of seen) expect(h['x-forwarded-for']).toBe('41.1.2.3')
  })

  it('sends no forwarding header when there is no IP', async () => {
    await verifyCode('token', '11111111-1111-1111-1111-111111111111', '123456')
    for (const h of seen) expect(h['x-forwarded-for']).toBeUndefined()
  })
})
