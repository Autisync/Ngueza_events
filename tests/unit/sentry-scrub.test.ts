import * as Sentry from '@sentry/nextjs'
import { afterAll, describe, expect, it } from 'vitest'
import { sentryOptions } from '@/instrumentation'
import { SENTRY_HEADER_ALLOWLIST, scrubSentryEvent } from '@/lib/sentry-scrub'

/**
 * Slice e11: what an error report may carry to Sentry. The security
 * review reproduced, with the installed SDK, a server error whose event
 * held ngz_at and ngz_rt in request.cookies and the raw query in the
 * x-url header. These run a real event through the real SDK with the
 * options instrumentation.ts uses, and check the event that would leave.
 */

const ACCESS = 'eyJhbGciOiJFUzI1NiJ9.eyJlbWFpbCI6ImFuYUBleGVtcGxvLmFvIn0.SIGNATURE'
const REFRESH = 'REFRESH-TOKEN-30-DAYS'
const COOKIE = `ngz_sid=s1; ngz_at=${ACCESS}; ngz_rt=${REFRESH}`
const QUERY = 'token=SECRET-Q&next=%2Fcancelar%2FNEWSLETTER-TOKEN&email=ana%40example.ao&q=salao'

describe('scrubSentryEvent', () => {
  it('drops cookies, body and environment, keeps only allowlisted headers', () => {
    const event = scrubSentryEvent({
      request: {
        url: `https://ngueza.co.ao/procurar?${QUERY}`,
        query_string: QUERY,
        cookies: { ngz_at: ACCESS, ngz_rt: REFRESH },
        data: { password: 'segredo' },
        env: { REMOTE_ADDR: '41.1.2.3' },
        headers: {
          cookie: COOKIE, authorization: `Bearer ${ACCESS}`,
          'x-url': `/procurar?${QUERY}`, 'x-pathname': '/cancelar/NEWSLETTER-TOKEN',
          'x-forwarded-for': '41.1.2.3', 'x-real-ip': '41.1.2.3',
          'user-agent': 'Mozilla/5.0', referer: 'https://ngueza.co.ao/confirmar/OLD-TOKEN?email=ana%40example.ao',
        },
      },
      user: { id: '40000000-0000-0000-0000-000000000090', ip_address: '41.1.2.3', email: 'ana@exemplo.ao' },
      contexts: { nextjs: { request_path: '/cancelar/NEWSLETTER-TOKEN?email=ana%40example.ao' } },
      breadcrumbs: [{ category: 'fetch', data: { url: 'https://ngueza.co.ao/denunciar/confirmar?token=REPORT' } }],
    })
    const text = JSON.stringify(event)
    for (const secret of [ACCESS, REFRESH, 'SECRET-Q', 'NEWSLETTER-TOKEN', 'OLD-TOKEN', 'REPORT', 'ana%40example.ao',
      'ana@example.ao', 'ana@exemplo.ao', '41.1.2.3', 'segredo']) {
      expect(text, secret).not.toContain(secret)
    }
    expect(event.request.cookies).toBeUndefined()
    expect(event.request.data).toBeUndefined()
    expect(Object.keys(event.request.headers).every((h) => SENTRY_HEADER_ALLOWLIST.has(h))).toBe(true)
    expect(event.request.headers['user-agent']).toBe('Mozilla/5.0')
    expect(event.request.url).toBe('https://ngueza.co.ao/procurar?token=redacted&next=%2Fcancelar%2F%5Btoken%5D&email=redacted&q=redacted')
    expect(event.request.query_string).toBe('token=redacted&next=%2Fcancelar%2F%5Btoken%5D&email=redacted&q=redacted')
    expect(event.contexts.nextjs.request_path).toBe('/cancelar/[token]?email=redacted')
    expect(event.user).toEqual({ id: '40000000-0000-0000-0000-000000000090' })
  })

  it('drops the fragment a session arrives in, as the browser reports it', () => {
    const event = scrubSentryEvent({
      request: { url: `https://ngueza.co.ao/auth/google?next=%2F#access_token=${ACCESS}&refresh_token=${REFRESH}` },
    })
    expect(event.request.url).toBe('https://ngueza.co.ao/auth/google?next=%2F')
  })

  it('keeps no query at all on an administrator page', () => {
    const event = scrubSentryEvent({ request: { url: 'https://ngueza.co.ao/admin/consola?q=ana%40example.ao', query_string: 'q=ana%40example.ao' } })
    expect(event.request.url).toBe('https://ngueza.co.ao/admin/consola')
    expect(event.request.query_string).toBeUndefined()
  })

  it('leaves an event with no request alone', () => {
    expect(scrubSentryEvent({ message: 'x' })).toEqual({ message: 'x' })
  })
})

describe('the SDK with instrumentation.ts options', () => {
  const sent: unknown[] = []
  afterAll(async () => { await Sentry.close(0) })

  it('sends a server error without the session cookies, the x-url query or the IP', async () => {
    Sentry.init({
      ...sentryOptions('https://public@o0.ingest.example.invalid/1', true),
      transport: () => ({
        send: async (envelope: unknown) => { sent.push(envelope); return {} },
        flush: async () => true,
      }),
    })
    Sentry.captureRequestError(
      new Error('database unreachable'),
      {
        path: `/procurar?${QUERY}`,
        method: 'GET',
        headers: {
          host: 'ngueza.co.ao', cookie: COOKIE, 'x-url': `/procurar?${QUERY}`, 'x-pathname': '/procurar',
          'x-forwarded-for': '41.1.2.3', 'user-agent': 'Mozilla/5.0',
        },
      },
      { routerKind: 'App Router', routePath: '/procurar', routeType: 'render' },
    )
    await Sentry.flush(2000)

    expect(sent.length).toBeGreaterThan(0)
    const text = JSON.stringify(sent)
    expect(text).toContain('database unreachable')
    for (const secret of [ACCESS, REFRESH, 'SECRET-Q', 'NEWSLETTER-TOKEN', 'ana%40example.ao', '41.1.2.3', 'ngz_rt', 'ngz_at']) {
      expect(text, secret).not.toContain(secret)
    }
  })
})
