import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Slice e11: route handlers get no Origin check from Next. /sair cleared a
 * session for any site's auto-submitting form; the contact beacon counted
 * a reveal for any caller, as often as it liked; the MFA action guessed
 * codes with no limit. Each is checked here with its collaborators mocked.
 */

const calls = { signOut: 0, reveal: 0, verify: 0 }
let allowed = true

vi.mock('@/lib/auth', () => ({
  signOutHere: async () => { calls.signOut++ },
  requireProfile: async () => ({ id: '40000000-0000-0000-0000-000000000099' }),
  readTokens: async () => ({ access: 'aal1-token' }),
  storeSession: async () => {},
}))
vi.mock('@/lib/provider', () => ({
  publicContact: async () => ({ phone: '+244923000000', whatsapp: '+244923000000' }),
  recordContactReveal: async () => { calls.reveal++ },
}))
vi.mock('@/lib/session', () => ({ isCrawler: async () => false, sessionId: async () => 'sess' }))
vi.mock('@/lib/rate-limit', () => ({
  LIMITS: { contactIp: {}, mfaUser: {}, mfaIp: {} },
  allow: async () => allowed,
  allowAll: async () => allowed,
  clientIp: () => '41.1.2.3',
}))
vi.mock('@/lib/mfa', () => ({ verifyCode: async () => { calls.verify++; return null } }))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { to }) },
}))

const PROVIDER = '50000000-0000-0000-0000-000000000001'
const sameSite = { 'sec-fetch-site': 'same-origin' }
const crossSite = { 'sec-fetch-site': 'cross-site' }

beforeEach(() => {
  calls.signOut = 0; calls.reveal = 0; calls.verify = 0
  allowed = true
})

describe('/sair', () => {
  it('signs out from NGUEZA\'s own page, and does nothing for another site', async () => {
    const { POST } = await import('@/app/sair/route')
    const away = await POST(new Request('https://ngueza.co.ao/sair', { method: 'POST', headers: crossSite }))
    expect(away.status).toBe(303)
    expect(calls.signOut).toBe(0)
    expect(away.headers.get('set-cookie')).toBeNull()
    await POST(new Request('https://ngueza.co.ao/sair', { method: 'POST', headers: sameSite }))
    expect(calls.signOut).toBe(1)
  })
})

describe('/api/contacto', () => {
  const params = { params: Promise.resolve({ providerId: PROVIDER }) }
  const url = (canal: string) => `https://ngueza.co.ao/api/contacto/${PROVIDER}?canal=${canal}`

  it('counts a reveal from NGUEZA\'s own page only, answering the same either way', async () => {
    const { GET, POST } = await import('@/app/api/contacto/[providerId]/route')
    expect((await POST(new Request(url('phone'), { method: 'POST', headers: crossSite }), params)).status).toBe(204)
    expect(calls.reveal).toBe(0)
    const shared = await GET(new Request(url('whatsapp'), { headers: crossSite }), params)
    expect(shared.status).toBe(303)
    expect(calls.reveal).toBe(0)
    expect((await POST(new Request(url('phone'), { method: 'POST', headers: sameSite }), params)).status).toBe(204)
    expect(calls.reveal).toBe(1)
  })

  // A browser without Fetch Metadata (Safari before 16.4) sends neither
  // Sec-Fetch-Site nor, on a GET navigation, Origin: the WhatsApp link from
  // NGUEZA's own page is known by its Referer.
  it('counts a WhatsApp tap from an older browser on NGUEZA\'s own page, by its referer', async () => {
    const { GET } = await import('@/app/api/contacto/[providerId]/route')
    const host = { host: 'ngueza.co.ao' }
    expect((await GET(new Request(url('whatsapp'), { headers: host }), params)).status).toBe(303)
    expect(calls.reveal).toBe(0)
    await GET(new Request(url('whatsapp'), { headers: { ...host, referer: 'https://outro.example/pagina' } }), params)
    expect(calls.reveal).toBe(0)
    await GET(new Request(url('whatsapp'), { headers: { ...host, referer: 'https://ngueza.co.ao/fornecedor/horizonte' } }), params)
    expect(calls.reveal).toBe(1)
    // A browser that does send Sec-Fetch-Site is judged by it alone.
    await GET(new Request(url('whatsapp'), {
      headers: { ...host, ...crossSite, referer: 'https://ngueza.co.ao/fornecedor/horizonte' },
    }), params)
    expect(calls.reveal).toBe(1)
  })

  it('stops counting a visitor past the limit', async () => {
    const { POST } = await import('@/app/api/contacto/[providerId]/route')
    allowed = false
    expect((await POST(new Request(url('phone'), { method: 'POST', headers: sameSite }), params)).status).toBe(204)
    expect(calls.reveal).toBe(0)
  })
})

describe('the second-factor code', () => {
  const form = () => {
    const f = new FormData()
    f.set('factorId', '11111111-1111-1111-1111-111111111111')
    f.set('code', '123456')
    return f
  }

  it('reaches Supabase only within the limit', async () => {
    const { doVerifyCode } = await import('@/app/conta/seguranca/actions')
    allowed = false
    await expect(doVerifyCode(form())).rejects.toMatchObject({ to: expect.stringContaining('erro=limite') })
    expect(calls.verify).toBe(0)
    allowed = true
    await expect(doVerifyCode(form())).rejects.toMatchObject({ to: expect.stringContaining('erro=1') })
    expect(calls.verify).toBe(1)
  })
})
