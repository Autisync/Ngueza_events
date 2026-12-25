import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Slice 76 review: rules about the home page and the site shell that live
// in how the source is put together, not in what one function returns.
const src = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

describe('the footer never holds up a page', () => {
  // The footer is in the root layout. An awaited read in SiteFooter itself
  // would make every public page's HTML wait for it on a memo miss
  // (/termos, /entrar and the 404 included); behind a Suspense boundary
  // the page streams and the row links follow.
  const file = src('app/SiteHeader.tsx')
  const footer = file.slice(file.indexOf('export async function SiteFooter'))

  it('SiteFooter awaits no database read of its own', () => {
    expect(footer).not.toMatch(/await\s+memo\(/)
    expect(footer).not.toMatch(/footerLinks/)
  })

  it('the row groups render inside a Suspense boundary', () => {
    expect(footer).toMatch(/<Suspense[^>]*>\s*<FooterRows\s*\/>\s*<\/Suspense>/)
    expect(file).toMatch(/async function FooterRows\(\)[\s\S]*memo\('footer:links'/)
  })
})

describe('the newsletter round trip counts nothing twice', () => {
  // The footer form comes back to the same page with ?novidades=; that
  // second render is the same visit, so it records no second search (a
  // second zero_result inflates the recruitment list) and no second view.
  for (const [file, call] of [
    ['app/procurar/page.tsx', 'await recordSearch('],
    ['app/fornecedor/[slug]/page.tsx', 'await recordProviderView('],
  ] as const) {
    it(`${file} skips ${call.slice(6, -1)} on the way back from the form`, () => {
      const s = src(file)
      const at = s.indexOf(call)
      expect(at).toBeGreaterThan(0)
      expect(s.slice(Math.max(0, at - 240), at)).toMatch(/if \([^\n]*!isNewsletterReturn\(/)
    })
  }
})

describe('the home page states no figure the database owns', () => {
  // How long a parceiro has to answer is booking_hold_window('requested')
  // (0006), which the expiry uses; a literal in the copy would drift.
  it('no hard-coded hours in app/page.tsx', () => {
    expect(src('app/page.tsx')).not.toMatch(/\d+\s*horas/)
  })
})
