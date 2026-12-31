import { describe, expect, it } from 'vitest'
import config, { PERMISSIONS_POLICY } from '../../next.config'

/**
 * Slice e11: the response headers every page carries. The review found no
 * Permissions-Policy; the others were right and stay so.
 */
describe('security headers', () => {
  it('denies browser features the site never uses, and keeps the rest of the set', async () => {
    const resolved = typeof config === 'function' ? await (config as (p: string, o: object) => Promise<typeof config>)('phase-production-build', {}) : config
    const rules = await resolved.headers!()
    const all = rules.find((r) => r.source === '/((?!_next/static/).*)')!.headers
    const get = (key: string) => all.find((h) => h.key === key)?.value
    expect(get('Permissions-Policy')).toBe(PERMISSIONS_POLICY)
    for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) {
      expect(PERMISSIONS_POLICY).toContain(`${feature}=()`)
    }
    expect(get('X-Frame-Options')).toBe('DENY')
    expect(get('Cross-Origin-Opener-Policy')).toBe('same-origin-allow-popups')
    expect(get('Content-Security-Policy')).toContain("object-src 'none'")
    expect(get('X-Content-Type-Options')).toBe('nosniff')
    expect(get('Strict-Transport-Security')).toContain('max-age=63072000')
    expect(get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  })
  it('leaves the document policies out of the build files only (slice 85)', async () => {
    const resolved = typeof config === 'function' ? await (config as (p: string, o: object) => Promise<typeof config>)('phase-production-build', {}) : config
    const rules = await resolved.headers!()
    expect(rules.map((r) => r.source)).toEqual(['/_next/static/:path*', '/((?!_next/static/).*)'])
    expect(rules[0]!.headers.map((h) => h.key)).toEqual(['X-Content-Type-Options', 'Strict-Transport-Security'])
    const pages = new RegExp(`^${rules[1]!.source}$`)
    for (const path of ['/', '/procurar', '/painel/x', '/admin', '/api/health', '/categories/x.webp', '/_next/image', '/a/_next/static/x']) {
      expect(pages.test(path), path).toBe(true)
    }
    expect(pages.test('/_next/static/chunks/a.js')).toBe(false)
  })
})
