import { describe, expect, it } from 'vitest'
import { NEWSLETTER_PARAM, newsletterFrom, newsletterOutcome, newsletterReturn, newsletterSource } from '@/lib/newsletter-return'

// The footer's newsletter form comes back to the page it was sent from
// (slice 76). These are the only ways in and out of that round trip.
describe('newsletterReturn', () => {
  it('goes back to the same page, query kept, outcome and anchor added', () => {
    expect(newsletterReturn('/', 'ok')).toBe('/?novidades=ok#novidades')
    expect(newsletterReturn('/procurar?categoria=saloes-de-festas&data=2027-01-02', 'email'))
      .toBe('/procurar?categoria=saloes-de-festas&data=2027-01-02&novidades=email#novidades')
    expect(newsletterReturn('/fornecedor/salao-horizonte-talatona', 'limite'))
      .toBe('/fornecedor/salao-horizonte-talatona?novidades=limite#novidades')
  })

  it('replaces an earlier outcome rather than stacking them', () => {
    expect(newsletterReturn('/ajuda?novidades=email', 'ok')).toBe('/ajuda?novidades=ok#novidades')
  })

  it('never leaves the site', () => {
    for (const from of ['//evil.example/x', 'https://evil.example/', '/\\evil.example', '/\t/evil.example', '', 'javascript:alert(1)']) {
      expect(newsletterReturn(from, 'ok')).toBe('/?novidades=ok#novidades')
    }
  })

  it('names the footer form', () => {
    expect(NEWSLETTER_PARAM).toBe('novidades')
  })
})

describe('newsletterFrom and newsletterOutcome', () => {
  it('the form posts the page without an earlier outcome', () => {
    expect(newsletterFrom('/procurar?zona=talatona&novidades=ok')).toBe('/procurar?zona=talatona')
    expect(newsletterFrom('/')).toBe('/')
    expect(newsletterFrom(null)).toBe('/')
    expect(newsletterFrom('//evil.example/')).toBe('/')
  })

  it('reads only the outcomes the form gives', () => {
    expect(newsletterOutcome('/?novidades=ok')).toBe('ok')
    expect(newsletterOutcome('/procurar?a=1&novidades=consentimento')).toBe('consentimento')
    expect(newsletterOutcome('/?novidades=<script>')).toBeNull()
    expect(newsletterOutcome('/?novidades=')).toBeNull()
    expect(newsletterOutcome('/')).toBeNull()
    expect(newsletterOutcome(undefined)).toBeNull()
  })
})

describe('isNewsletterReturn', () => {
  it('is true only for an outcome this form gives', async () => {
    const { isNewsletterReturn } = await import('@/lib/newsletter-return')
    expect(isNewsletterReturn({ novidades: 'ok' })).toBe(true)
    expect(isNewsletterReturn({ novidades: ['limite'] })).toBe(true)
    expect(isNewsletterReturn({ categoria: 'x' })).toBe(false)
    expect(isNewsletterReturn({ novidades: 'outra' })).toBe(false)
    expect(isNewsletterReturn({})).toBe(false)
  })
})

describe('newsletterSource', () => {
  // The consent trail is permanent and admins read it: no token from a
  // path may land there (slice 76 review).
  it('keeps only the first path segment', () => {
    const token = 'a'.repeat(48)
    expect(newsletterSource(`/cancelar/${token}`)).toBe('/cancelar')
    expect(newsletterSource(`/confirmar/${token}?novidades=ok`)).toBe('/confirmar')
    expect(newsletterSource('/procurar?categoria=saloes-de-festas&data=2027-01-02')).toBe('/procurar')
    expect(newsletterSource('/fornecedor/salao-horizonte-talatona')).toBe('/fornecedor')
    expect(newsletterSource('/')).toBe('/')
  })

  it('never names another site', () => {
    for (const from of ['//evil.example/x', 'https://evil.example/a/b', '', 'javascript:alert(1)']) {
      expect(newsletterSource(from)).toBe('/')
    }
  })
})
