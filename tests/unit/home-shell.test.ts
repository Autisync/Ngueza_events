import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Slice 76 review: rules about the home page and the site shell that live
// in how the source is put together, not in what one function returns.
const src = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

describe('the footer works without JavaScript', () => {
  // Slice 76 review: behind a Suspense boundary React streamed the row
  // groups as `<div hidden id="S:1">`, which only an inline script reveals,
  // so without JavaScript «Categorias» and «Zonas» never appeared, even
  // with a warm memo. They are awaited in SiteFooter, through the memo.
  const file = src('app/SiteHeader.tsx')
  const footer = file.slice(file.indexOf('export async function SiteFooter'))

  it('no Suspense boundary in the footer', () => {
    expect(footer).not.toMatch(/<Suspense/)
  })

  it('the row groups are read through the five-minute memo and drawn in the footer', () => {
    expect(footer).toMatch(/await memo\('footer:links', MAX_TTL_MS, footerLinks\)\.catch\(/)
    expect(footer).toMatch(/<FooterGroup title="Categorias" links=\{links\.categories\} \/>/)
    expect(footer).toMatch(/<FooterGroup title="Zonas" links=\{links\.zones\} \/>/)
  })
})

/** The innermost `selector { body }` rules of a stylesheet. */
const rules = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1]!.trim(), body: m[2]! }))

describe('the sticky header leaves room for the rest', () => {
  it('the phone menu scrolls inside itself and never runs past the screen', () => {
    // The sheet hangs from the sticky header, so scrolling the page moves
    // it too: at 667 × 375 its last links were out of reach (review).
    const sheet = rules(src('app/site.module.css')).filter((r) => r.sel === '.sheet').map((r) => r.body).join(';')
    expect(sheet).toMatch(/max-height:\s*calc\(100dvh - var\(--altura-cabecalho\)/)
    expect(sheet).toMatch(/overflow-y:\s*auto/)
  })

  it('anchors land below the header, by its token', () => {
    expect(src('app/site.module.css')).toMatch(/scroll-padding-top:\s*calc\(var\(--altura-cabecalho\)/)
    expect(src('app/globals.css')).toMatch(/--altura-cabecalho:\s*72px;/)
  })

  it('anything else sticky at the top of a public page sits below the header', async () => {
    // A sibling slice's booking panel stuck at `top: 24px` would hide its
    // first 40 px behind the opaque header, and git merges the CSS without
    // a conflict. Pages in a dashboard shell have no public header.
    const { readdirSync } = await import('node:fs')
    const files = (readdirSync(new URL('../../app', import.meta.url), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.module.css'))
      .filter((f) => !/^(dash|admin|conta|painel|reservas)\//.test(f))
    const offenders: string[] = []
    for (const f of files) {
      for (const r of rules(src(`app/${f}`))) {
        if (!/position:\s*sticky/.test(r.body)) continue
        const top = r.body.match(/(?:^|;|\s)top:\s*([^;]+)/)?.[1]?.trim()
        if (top === undefined) continue // sticks to the bottom
        if (f === 'site.module.css' && r.sel === '.bar') continue // the header itself
        if (!top.includes('var(--altura-cabecalho)')) offenders.push(`app/${f} ${r.sel} { top: ${top} }`)
      }
    }
    expect(offenders).toEqual([])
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

// Slice 80: the phone menu and the forms, no client component added.
describe('the phone menu and the forms', () => {
  const header = src('app/SiteHeader.tsx')
  // Its own file since slice 90; the layout puts it in every page.
  const loader = src('app/PageLoader.tsx')

  it('a signed-out visitor sees no account rows: they stream in only for a session', () => {
    const menu = header.slice(header.indexOf('<details className'), header.indexOf('</details>'))
    expect(menu).not.toMatch(/href="\/(reservas|painel|conta)"/)
    expect(menu).toMatch(/<Suspense fallback=\{null\}>\s*<MenuAccount \/>\s*<\/Suspense>/)
    expect(header).toMatch(/async function MenuAccount\(\) \{\s*if \(!\(await currentUser\(\)\)\) return null/)
  })

  it('the script is in every page, inline', () => {
    expect(src('app/layout.tsx')).toContain('<PageLoader />')
    expect(loader).toContain('<script dangerouslySetInnerHTML={{ __html: LOADER }} />')
  })

  it('Escape closes the menu and gives focus back to its button', () => {
    expect(header).toMatch(/<details className=\{styles\.menu\} data-menu="">/)
    expect(loader).toMatch(/e\.key!=='Escape'/)
    expect(loader).toMatch(/details\[open\]\[data-menu\]/)
  })

  it('a form that really posts goes busy, after React has had its turn, and Back clears it', () => {
    expect(loader).toMatch(/setTimeout\(function\(\)\{if\(!e\.defaultPrevented&&f\.setAttribute\)f\.setAttribute\('aria-busy','true'\)\},0\)/)
    expect(loader).toMatch(/pageshow[\s\S]*form\[aria-busy\][\s\S]*removeAttribute\('aria-busy'\)/)
    expect(src('app/globals.css')).toMatch(/form\[aria-busy='true'\] \[type='submit'\] \{ pointer-events: none;/)
  })

  it('the header and the /procurar filters stay still across a page change', () => {
    expect(src('app/site.module.css')).toMatch(/view-transition-name: ngz-cabecalho;/)
    expect(src('app/procurar/search.module.css')).toMatch(/view-transition-name: procurar-filtros;/)
  })
})
