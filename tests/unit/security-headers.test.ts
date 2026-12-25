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
    const all = rules.find((r) => r.source === '/:path*')!.headers
    const get = (key: string) => all.find((h) => h.key === key)?.value
    expect(get('Permissions-Policy')).toBe(PERMISSIONS_POLICY)
    for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) {
      expect(PERMISSIONS_POLICY).toContain(`${feature}=()`)
    }
    expect(get('X-Frame-Options')).toBe('DENY')
    expect(get('X-Content-Type-Options')).toBe('nosniff')
    expect(get('Strict-Transport-Security')).toContain('max-age=63072000')
    expect(get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
  })
})
