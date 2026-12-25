#!/usr/bin/env node
// =====================================================================
// The design-token guard (slice 74, plan spec/ux/visitors.md §3).
//
// Two checks, both mechanical:
//
// 1. Every text/fill pair the design system defines clears WCAG AA
//    (4.5:1), computed from the values in app/globals.css. A token
//    edited to a lighter blue fails here before anyone sees it.
//
// 2. The CSS modules already moved onto the tokens stay on them: no
//    colour literal (hex, rgb(), hsl()), font sizes only from the type
//    scale, radii only from the four radius tokens, shadows only from
//    the three elevation tokens, no monospace. Across those modules at
//    most 10 font sizes, 4 radii and 3 shadows (plan §5 V2).
//    The visitor pages that draw them carry no inline font size,
//    radius, shadow or hex colour either.
//
// MODULES is the list of converted files. It only grows: the second
// design-system PR adds the dashboard modules.
//
//   node scripts/check-design-tokens.mjs
// =====================================================================
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const MODULES = [
  'app/site.module.css',
  'app/page.module.css',
  'app/supplier-card.module.css',
  'app/empty-state.module.css',
  'app/procurar/search.module.css',
  'app/fornecedor/[slug]/provider.module.css',
  'app/auth.module.css',
  'app/lista-de-espera/page.module.css',
  'app/ajuda/ajuda.module.css',
  'app/shared.module.css',
  'app/denunciar/denunciar.module.css',
  'app/ui/button.module.css',
  'app/ui/chip.module.css',
  'app/ui/price.module.css',
  'app/ui/date-state.module.css',
  'app/ui/sheet.module.css',
  'app/ui/rail.module.css',
  'app/ui/breadcrumbs.module.css',
]

/** Visitor pages and components: no inline typography, radius, shadow or hex. */
export const PAGES = [
  'app/SiteHeader.tsx',
  'app/page.tsx',
  'app/SupplierCard.tsx',
  'app/EmptyState.tsx',
  'app/procurar/page.tsx',
  'app/fornecedor/[slug]/page.tsx',
  'app/entrar/page.tsx',
  'app/criar-conta/page.tsx',
  'app/lista-de-espera/page.tsx',
  'app/ajuda/page.tsx',
  'app/LegalDocumentPage.tsx',
  'app/LegalNav.tsx',
  'app/not-found.tsx',
  'app/icons.tsx',
  'app/ui/Button.tsx',
  'app/ui/Chip.tsx',
  'app/ui/Price.tsx',
  'app/ui/DateState.tsx',
  'app/ui/Sheet.tsx',
  'app/ui/Rail.tsx',
  'app/ui/Breadcrumbs.tsx',
]

export const LIMITS = { fontSizes: 10, radii: 4, shadows: 3 }

/**
 * Every pair a module draws text on: [text, ground, where]. A ground with
 * alpha (the photo veil, a chip on a band) is composited over `over`, the
 * worst case for it: white under the veil (a bright photo), the band under
 * a translucent chip.
 */
export const PAIRS = [
  ['--cor-accao-texto', '--cor-accao', 'primary button'],
  ['--cor-accao-texto', '--cor-accao-hover', 'primary button, hover'],
  ['--cor-accao-texto', '--cor-accao-pressao', 'primary button, pressed'],
  ['--cor-accao', '--cor-fundo', 'link, secondary button'],
  ['--cor-accao', '--cor-fundo-alt', 'link on a quiet block'],
  ['--cor-accao-hover', '--cor-fundo-alt', 'secondary button, hover'],
  ['--cor-texto', '--cor-fundo', 'body text'],
  ['--cor-texto-2', '--cor-fundo', 'secondary text'],
  ['--cor-texto-3', '--cor-fundo', 'meta text, hints'],
  ['--cor-texto-2', '--cor-fundo-alt', 'secondary text on a quiet block'],
  ['--cor-texto-3', '--cor-fundo-alt', 'meta text on a quiet block'],
  ['--cor-texto-3', '--cor-fundo-suave', 'meta text on a hover ground'],
  ['--cor-olho', '--cor-fundo', 'eyebrow'],
  ['--cor-olho', '--cor-fundo-alt', 'eyebrow, tag on a quiet block'],
  ['--cor-olho', '--cor-fundo-suave', 'step number, empty-state mark'],
  ['--cor-tag-texto', '--cor-tag', 'chip, tag'],
  ['--cor-tag-texto', '--cor-fundo-suave', 'no-photo tile label, selected chip'],
  ['--cor-texto-inv', '--cor-faixa', 'text on a page-head band'],
  ['--cor-texto-inv-2', '--cor-faixa', 'secondary text on a page-head band'],
  ['--cor-texto-inv-3', '--cor-faixa', 'eyebrow on a page-head band'],
  ['--cor-texto-inv', '--cor-banda', 'text on a dark band'],
  ['--cor-texto-inv-2', '--cor-banda', 'secondary text on a dark band'],
  ['--cor-texto-inv-3', '--cor-banda', 'eyebrow on a dark band'],
  ['--cor-texto-inv', '--cor-fundo-inv', 'seal on a page-head band', '--cor-faixa'],
  ['--cor-texto-inv-2', '--cor-fundo-inv', 'quiet seal on a page-head band', '--cor-faixa'],
  ['--cor-texto-inv', '--cor-veu', 'text over a photo', '--branco'],
  ['--cor-faixa', '--cor-fundo', 'button on a band (white fill)'],
  ['--cor-livre', '--cor-livre-fundo', 'free day, free date state'],
  ['--cor-ocupado', '--cor-ocupado-fundo', 'booked day, booked date state'],
  ['--cor-livre', '--cor-fundo', 'free date state on white'],
  ['--cor-ocupado', '--cor-fundo', 'booked date state on white'],
  ['--cor-aviso', '--cor-aviso-fundo', 'warning, example badge'],
  ['--cor-erro', '--cor-erro-fundo', 'error message'],
  ['--cor-sucesso', '--cor-sucesso-fundo', 'success message'],
  ['--cor-accao-texto', '--cor-perigo', 'destructive button'],
]

// ---------------------------------------------------------------- colour

/** '#1266b5' / 'rgb(3 29 54 / 0.72)' / 'rgba(…)' → [r, g, b, a], or null. */
export function parseColour(value) {
  const v = value.trim().toLowerCase()
  let m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/)
  if (m) {
    const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1]
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1)
  }
  m = v.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[/,]\s*([\d.]+%?))?\s*\)$/)
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4])
    return [Number(m[1]), Number(m[2]), Number(m[3]), a]
  }
  return null
}

/** A translucent colour painted over an opaque one. */
export function composite([r, g, b, a], [br, bg, bb]) {
  return [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a), 1]
}

function luminance([r, g, b]) {
  const f = (c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

/** WCAG 2 contrast ratio of two opaque colours. */
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

// ---------------------------------------------------------------- tokens

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** The custom properties of the first `:root { … }` block, unresolved. */
export function parseTokens(css) {
  const body = stripComments(css).match(/:root\s*{([\s\S]*?)}/)
  if (!body) return {}
  const tokens = {}
  for (const decl of body[1].split(';')) {
    const m = decl.match(/^\s*(--[\w-]+)\s*:\s*([\s\S]+?)\s*$/)
    if (m) tokens[m[1]] = m[2]
  }
  return tokens
}

/** Follows var(--x) chains to a literal. */
export function resolveToken(tokens, name, seen = new Set()) {
  if (seen.has(name)) throw new Error(`token cycle at ${name}`)
  seen.add(name)
  const raw = tokens[name]
  if (raw === undefined) throw new Error(`unknown token ${name}`)
  const m = raw.match(/^var\((--[\w-]+)\)$/)
  return m ? resolveToken(tokens, m[1], seen) : raw
}

/** [{ text, ground, where, ratio }] for every pair, worst first. */
export function checkPairs(tokens, pairs = PAIRS) {
  return pairs.map(([text, ground, where, over]) => {
    const fg = parseColour(resolveToken(tokens, text))
    let bg = parseColour(resolveToken(tokens, ground))
    if (!fg || !bg) throw new Error(`not a colour: ${text} or ${ground}`)
    if (bg[3] < 1) {
      if (!over) throw new Error(`${ground} is translucent: say what it sits on`)
      bg = composite(bg, parseColour(resolveToken(tokens, over)))
    }
    return { text, ground, where, ratio: contrastRatio(fg, bg) }
  }).sort((a, b) => a.ratio - b.ratio)
}

// ---------------------------------------------------------------- modules

const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i

/** Problems in one CSS module, plus the values it uses. */
export function auditModule(css) {
  const problems = []
  const used = { fontSizes: new Set(), radii: new Set(), shadows: new Set() }
  const text = stripComments(css)
  for (const m of text.matchAll(/([\w-]+)\s*:\s*([^;{}]+)/g)) {
    const prop = m[1].toLowerCase()
    const value = m[2].trim()
    if (prop.startsWith('--')) {
      problems.push(`${prop}: define tokens in app/globals.css, not in a module`)
      continue
    }
    if (COLOUR_LITERAL.test(value)) problems.push(`${prop}: ${value} — a colour literal; use a --cor-* role`)
    if (prop === 'font-size') {
      if (/^var\(--texto-(xs|sm|base|lg|xl|2xl|3xl)\)$/.test(value) || value === 'inherit') used.fontSizes.add(value)
      else problems.push(`font-size: ${value} — use a --texto-* step`)
    }
    if (prop === 'font-family' && !/^(var\(--fonte\)|inherit)$/.test(value)) {
      problems.push(`font-family: ${value} — the system stack only, no monospace`)
    }
    if (prop === 'border-radius' || /^border-(top|bottom)-(left|right)-radius$/.test(prop)) {
      const parts = value.split(/\s+/)
      if (parts.every((p) => /^var\(--raio-(sm|md|lg|pill)\)$/.test(p) || p === '0')) {
        parts.filter((p) => p !== '0').forEach((p) => used.radii.add(p))
      } else problems.push(`${prop}: ${value} — use --raio-sm, -md, -lg or -pill`)
    }
    if (prop === 'box-shadow') {
      if (/^var\(--elev-[012]\)$/.test(value)) used.shadows.add(value)
      else if (value !== 'none') problems.push(`box-shadow: ${value} — use --elev-0, -1 or -2`)
    }
  }
  return { problems, used }
}

const INLINE = /\b(fontSize|borderRadius|boxShadow|fontFamily)\s*:|['"]#[0-9a-f]{3,8}['"]/i

/** Inline typography, radius, shadow or hex colour in a page. */
export function auditPage(tsx) {
  return tsx.split('\n').flatMap((line, i) => (INLINE.test(line) ? [`line ${i + 1}: ${line.trim()}`] : []))
}

// ---------------------------------------------------------------- CLI

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const read = (f) => readFileSync(root + f, 'utf8')
  let failed = false

  console.log('── contrast of every text/ground pair (WCAG AA, 4.5:1) ──')
  for (const r of checkPairs(parseTokens(read('app/globals.css')))) {
    const ok = r.ratio >= 4.5
    if (!ok) failed = true
    console.log(`  ${ok ? 'PASS' : 'FAIL'} ${r.ratio.toFixed(2)}:1  ${r.text} on ${r.ground} (${r.where})`)
  }

  console.log('── modules on the tokens ──')
  const all = { fontSizes: new Set(), radii: new Set(), shadows: new Set() }
  for (const f of MODULES) {
    const { problems, used } = auditModule(read(f))
    for (const k of Object.keys(all)) used[k].forEach((v) => all[k].add(v))
    for (const p of problems) console.log(`::error file=${f}::${p}`)
    if (problems.length) failed = true
  }
  for (const f of PAGES) {
    for (const p of auditPage(read(f))) {
      console.log(`::error file=${f}::inline style ${p} — use a module class and the tokens`)
      failed = true
    }
  }
  for (const [k, limit] of Object.entries(LIMITS)) {
    const n = all[k].size
    if (n > limit) failed = true
    console.log(`  ${n > limit ? 'FAIL' : 'PASS'} ${n} distinct ${k} (at most ${limit}): ${[...all[k]].join(', ')}`)
  }
  console.log(failed ? 'design tokens: FAILED' : `design tokens: ${MODULES.length} modules and ${PAGES.length} pages clean`)
  process.exit(failed ? 1 : 0)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
