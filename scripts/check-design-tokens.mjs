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
//    colour literal (hex, rgb(), hsl(), oklch(), color-mix(), a named
//    colour such as white or navy), no ramp step or retired name (a
//    module names a role, --cor-*), font sizes only from the type scale
//    (the font: shorthand only as `inherit`), radii only from the four
//    radius tokens (logical radius properties too), shadows only from the
//    three elevation tokens (no text-shadow, no drop-shadow()), no
//    monospace. Across those modules at most 10 font sizes, 4 radii and
//    3 shadows (plan §5 V2). Where one rule sets both a text colour and
//    a ground, that pair must be one of PAIRS, so its contrast is
//    computed. The primary actions (PRIMARY_ACTIONS) are filled with the
//    action role. The visitor pages that draw them carry no inline style,
//    except a photograph's own colour through photoGround() (slice 79).
//
// 3. Motion (slice 80): in those modules a duration is a --duracao-*
//    token and a curve an --ease-* token or linear; no `transition: all`,
//    no transition on a layout property, no endless animation outside
//    MOTION_INFINITE, and a transform on :hover only inside an
//    `@media (hover: hover)` block, so a tap on a phone never leaves a card
//    lifted. The focus ring clears 3:1 on every ground it is drawn on
//    (RING_PAIRS).
//
// MODULES is the list of converted files. It only grows: the second
// design-system PR adds the dashboard modules.
//
// 4. Type (slice 93): every stylesheet and page under app/, signed-in ones
//    included, takes its font sizes and families from the tokens.
//
//   node scripts/check-design-tokens.mjs
// =====================================================================
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const MODULES = [
  'app/site.module.css',
  'app/page.module.css',
  'app/crowd.module.css',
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
  'app/categorias/landing.module.css',
  'app/lineup.module.css',
  'app/legal.module.css',
  'app/pedir-orcamento/pedir.module.css',
  'app/ui/sentence.module.css',
]

/** Visitor pages and components: no inline style at all; a module class on the tokens instead. */
export const PAGES = [
  'app/SiteHeader.tsx',
  'app/page.tsx',
  'app/HomeCrowd.tsx',
  'app/HomeLineup.tsx',
  'app/Logo.tsx',
  'app/ajuda/HelpSearch.tsx',
  'app/pedir-orcamento/Visitor.tsx',
  'app/SupplierCard.tsx',
  'app/EmptyState.tsx',
  'app/procurar/page.tsx',
  'app/fornecedor/[slug]/page.tsx',
  'app/entrar/page.tsx',
  'app/criar-conta/page.tsx',
  'app/lista-de-espera/page.tsx',
  'app/ajuda/page.tsx',
  'app/denunciar/page.tsx',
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
  'app/categorias/landing.tsx',
  'app/categorias/[slug]/page.tsx',
  'app/categorias/[slug]/[zona]/page.tsx',
]

export const LIMITS = { fontSizes: 10, radii: 4, shadows: 3 }

/**
 * Role tokens a module may set for its own subtree, each only to one of
 * the listed roles (slice 80): a dark band turns the focus ring white, the
 * white card inside it turns it blue again. Every other custom property is
 * defined in app/globals.css.
 */
export const SCOPED_ROLES = { '--cor-anel': ['--cor-foco', '--cor-foco-inv'] }

/** Positions a module may set for itself: a plain number, never a colour or a size step. */
const SCENE_VARS = new Set(['--x', '--y'])

/**
 * The focus ring against the grounds it is drawn on: [ring, ground,
 * where]. WCAG 1.4.11 asks 3:1 of a focus indicator, not 4.5:1.
 */
export const RING_PAIRS = [
  ['--cor-foco', '--cor-fundo', 'focus ring on white'],
  ['--cor-foco', '--cor-fundo-alt', 'focus ring on a quiet block'],
  ['--cor-foco-inv', '--cor-faixa', 'focus ring on a page-head band'],
  ['--cor-foco-inv', '--cor-banda', 'focus ring on a dark band'],
  ['--cor-foco-inv', '--cor-balcao', 'focus ring on the strip of days'],
]
export const RING_FLOOR = 3

/** The one continuous animation a module may run: the waitlist's spinner,
 *  while its form is sending. The page loader lives in globals.css. */
export const MOTION_INFINITE = ['app/lista-de-espera/page.module.css']

/**
 * The primary actions of the converted screens, [module, selector]: each
 * is filled with the action role, never a state colour or a ramp step
 * (plan §2.5, §8: no green primary buttons). A new primary action class
 * joins this list with its module. /procurar's «Ver resultados» is the
 * shared Button since slice 78, so `.primary` above covers it.
 */
export const PRIMARY_ACTIONS = [
  ['app/ui/button.module.css', '.primary'],
  ['app/site.module.css', '.cta'],
  ['app/page.module.css', '.go'],
  ['app/auth.module.css', '.submit'],
  ['app/lista-de-espera/page.module.css', '.submit'],
  ['app/pedir-orcamento/pedir.module.css', '.go'],
  ['app/ajuda/ajuda.module.css', '.submit'],
  ['app/shared.module.css', '.button'],
  ['app/denunciar/denunciar.module.css', '.submit'],
]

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
  ['--cor-tag-texto', '--cor-fundo', 'the home crowd\'s label'],
  ['--cor-tag-texto', '--cor-fundo-suave', 'no-photo tile label, selected chip'],
  ['--cor-tag-texto', '--cor-fundo-alt', 'amenity on a quiet block'],
  ['--cor-texto', '--cor-fundo-alt', 'body text on a quiet block, table head, hover'],
  ['--cor-texto-inv', '--cor-faixa', 'text on a page-head band'],
  ['--cor-texto-inv-2', '--cor-faixa', 'secondary text on a page-head band'],
  ['--cor-texto-inv-3', '--cor-faixa', 'eyebrow on a page-head band'],
  ['--cor-texto-inv', '--cor-balcao', 'a day in the home page\'s strip'],
  ['--cor-texto-inv-3', '--cor-balcao', 'its weekday'],
  ['--cor-texto', '--cor-fundo-suave', 'the contact block on /ajuda'],
  ['--cor-texto', '--cor-tag', 'a step on the home page\'s time axis'],
  ['--cor-texto-inv', '--cor-banda', 'text on a dark band'],
  ['--cor-texto-inv-2', '--cor-banda', 'secondary text on a dark band'],
  ['--cor-texto-inv-3', '--cor-banda', 'eyebrow on a dark band'],
  ['--cor-texto-inv', '--cor-fundo-inv', 'seal on a page-head band', '--cor-faixa'],
  ['--cor-texto-inv-2', '--cor-fundo-inv', 'quiet seal on a page-head band', '--cor-faixa'],
  ['--cor-texto-inv', '--cor-veu', 'text over a photo', '--branco'],
  // Clear glass (slice 85), over the darkest thing it ever floats on.
  ['--cor-texto', '--cor-vidro', 'text on glass', '--cor-banda'],
  ['--cor-texto-2', '--cor-vidro', 'secondary text on glass', '--cor-banda'],
  ['--cor-olho', '--cor-vidro', 'current link on glass', '--cor-banda'],
  ['--cor-faixa', '--cor-fundo', 'button on a band (white fill)'],
  ['--cor-faixa', '--cor-fundo-alt', 'button on a band, hover'],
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

/** CSS named colours (CSS Color 4), plus the legacy spellings. */
const NAMED_COLOURS = (
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
  'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
  'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
  'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue ' +
  'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew ' +
  'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
  'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
  'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue ' +
  'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred ' +
  'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
  'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
  'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
  'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white ' +
  'whitesmoke yellow yellowgreen'
).split(' ')

/** Hex, any colour function, or a named colour outside a string or a var(). */
const COLOUR_LITERAL = new RegExp(
  String.raw`#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(` +
  String.raw`|(?<![\w-])(?:${NAMED_COLOURS.join('|')})(?![\w-])`,
  'i',
)

/** A ramp step or a retired name: modules name a role (--cor-*) instead. */
const RAW_TOKEN = /var\(\s*--(azul-\d+|branco|tinta(?:-\d)?|linha|bom(?:-fundo)?|erro(?:-fundo)?|aviso(?:-fundo)?|raio|sombra|dash-[\w-]+|fonte-mono)\s*[,)]/

/** Strings and url() hold no colour: drop them before looking for one. */
const unquote = (value) => value.replace(/(['"])(?:\\.|(?!\1).)*\1/g, '""').replace(/url\([^)]*\)/gi, 'url()')

/** The rules of a stylesheet, innermost blocks only: [{ selector, body }]. */
export function rules(css) {
  return [...stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] }))
}

const singleVar = (body, prop) => body.match(new RegExp(String.raw`(?:^|[;{\s])${prop}\s*:\s*var\((--[\w-]+)\)\s*(?:!important\s*)?(?:;|$)`))?.[1]

/** Problems in one CSS module, plus the values it uses. */
export function auditModule(css, pairs = PAIRS) {
  const problems = []
  const used = { fontSizes: new Set(), radii: new Set(), shadows: new Set() }
  const text = stripComments(css)
  for (const m of text.matchAll(/([\w-]+)\s*:\s*([^;{}]+)/g)) {
    const prop = m[1].toLowerCase()
    const value = m[2].trim()
    if (prop.startsWith('--')) {
      // Where the home crowd's label stands (slice 85): bare numbers, no look.
      if (SCENE_VARS.has(prop) && /^-?[\d.]+$/.test(value)) continue
      const allowed = SCOPED_ROLES[prop]
      const to = value.match(/^var\((--[\w-]+)\)$/)?.[1]
      if (!allowed) problems.push(`${prop}: define tokens in app/globals.css, not in a module`)
      else if (!to || !allowed.includes(to)) problems.push(`${prop}: ${value} — may only be set to ${allowed.map((a) => `var(${a})`).join(' or ')}`)
      continue
    }
    // A mask paints no colour, only alpha: `black … transparent` there is not a colour choice.
    const mask = /^(-webkit-)?mask/.test(prop)
    if (!mask && COLOUR_LITERAL.test(unquote(value))) problems.push(`${prop}: ${value} — a colour literal; use a --cor-* role`)
    if (RAW_TOKEN.test(value)) problems.push(`${prop}: ${value} — a ramp step or retired token; use a role (--cor-*, --raio-*, --elev-*)`)
    if (prop === 'font-size') {
      if (/^var\(--texto-(xs|sm|base|lg|xl|2xl|3xl|nome|dia)\)$/.test(value) || value === 'inherit') used.fontSizes.add(value)
      else problems.push(`font-size: ${value} — use a --texto-* step`)
    }
    if (prop === 'font' && value !== 'inherit') {
      problems.push(`font: ${value} — only font: inherit; set font-size, weight and family on their own`)
    }
    if (prop === 'font-family' && !/^(var\(--fonte(-titulo)?\)|inherit)$/.test(value)) {
      problems.push(`font-family: ${value} — var(--fonte), or var(--fonte-titulo) for a title or a large figure; no monospace`)
    }
    if (/radius$/.test(prop)) {
      const parts = value.split(/\s*\/\s*|\s+/)
      if (parts.every((p) => /^var\(--raio-(sm|md|lg|pill)\)$/.test(p) || p === '0')) {
        parts.filter((p) => p !== '0').forEach((p) => used.radii.add(p))
      } else problems.push(`${prop}: ${value} — use --raio-sm, -md, -lg or -pill`)
    }
    if (prop === 'box-shadow') {
      if (/^var\(--elev-[012]\)$/.test(value)) used.shadows.add(value)
      else if (value !== 'none') problems.push(`box-shadow: ${value} — use --elev-0, -1 or -2`)
    }
    if (prop === 'text-shadow' && value !== 'none') problems.push(`text-shadow: ${value} — no text shadow; text sits on --cor-veu`)
    if (/filter$/.test(prop) && /drop-shadow\(/i.test(value)) problems.push(`${prop}: ${value} — a shadow outside --elev-*`)
  }
  const declared = new Set(pairs.map(([t, g]) => `${t} ${g}`))
  for (const { selector, body } of rules(css)) {
    const fg = singleVar(body, 'color')
    const bg = singleVar(body, 'background') ?? singleVar(body, 'background-color')
    if (fg && bg && !declared.has(`${fg} ${bg}`)) {
      problems.push(`${selector}: ${fg} on ${bg} is not a pair in PAIRS — add it there so its contrast is checked, or use a pair that is`)
    }
  }
  return { problems, used }
}

// ---------------------------------------------------------------- motion

const MOTION_PROPS = /^(transition|transition-duration|transition-timing-function|transition-delay|transition-property|animation|animation-duration|animation-timing-function|animation-delay|animation-iteration-count)$/
/** A time literal: 150ms, .5s, 1.1s (a token name such as --duracao-1 is gone once var() is dropped). */
const TIME_LITERAL = /(?<![\w.-])\d*\.?\d+m?s\b/
/** A built-in or hand-written curve. */
const LITERAL_CURVE = /cubic-bezier\(|steps\(|(?<![\w-])ease(?:-in|-out|-in-out)?(?![\w-])/
/** Properties whose transition makes the browser lay the page out again on every frame. */
const LAYOUT_PROP = /^(width|height|min-width|min-height|max-width|max-height|top|right|bottom|left|inset(?:-[\w-]+)?|margin(?:-[\w-]+)?|padding(?:-[\w-]+)?)$/

/**
 * Every innermost rule with the at-rule and rule preludes around it:
 * [{ selector, body, outer: ['@media …', …] }]. Brace depth decides
 * whether a :hover rule sits inside an `@media (hover: hover)` block.
 */
export function nestedRules(css) {
  const text = stripComments(css)
  const out = []
  const stack = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') {
      stack.push(text.slice(start, i).trim().replace(/\s+/g, ' '))
      start = i + 1
    } else if (ch === '}') {
      const prelude = stack.pop()
      const body = text.slice(start, i)
      if (prelude !== undefined && !body.includes('{') && !/^@/.test(prelude)) {
        out.push({ selector: prelude, body, outer: [...stack] })
      }
      start = i + 1
    }
  }
  return out
}

/** Motion problems in one module (slice 80). */
export function auditMotion(css, { infinite = false } = {}) {
  const problems = []
  for (const { selector, body, outer } of nestedRules(css)) {
    if (outer.some((o) => /^@keyframes/.test(o))) continue
    for (const m of body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)) {
      const prop = m[1].toLowerCase()
      const value = m[2].trim()
      if (MOTION_PROPS.test(prop)) {
        const bare = value.replace(/var\([^)]*\)/g, 'var()')
        if (TIME_LITERAL.test(bare)) problems.push(`${selector} { ${prop}: ${value} } — a literal duration; use var(--duracao-0), -1, -2, -3, -4 or -giro`)
        if (LITERAL_CURVE.test(bare)) problems.push(`${selector} { ${prop}: ${value} } — a literal curve; use var(--ease-out), --ease-in-out, --ease-gaveta or linear`)
        if (/^(animation|animation-iteration-count)$/.test(prop) && /\binfinite\b/.test(value) && !infinite) {
          problems.push(`${selector} { ${prop}: ${value} } — an endless animation; motion here plays once (only the waitlist spinner loops)`)
        }
        if (/^transition(-property)?$/.test(prop)) {
          for (const item of value.split(',')) {
            const first = item.trim().split(/\s+/)[0]
            if (first === 'all') problems.push(`${selector} { ${prop}: ${value} } — transition: all; name the properties (transform, opacity, colours)`)
            else if (LAYOUT_PROP.test(first)) problems.push(`${selector} { ${prop}: ${value} } — a transition on ${first}, a layout property; animate transform or opacity`)
          }
        }
      }
      if (prop === 'transform' && value !== 'none' && /:hover\b/.test(selector)
          && !outer.some((o) => /^@media\b.*\(\s*hover\s*:\s*hover\s*\)/.test(o))) {
        problems.push(`${selector} { transform: ${value} } — a hover transform outside @media (hover: hover) and (pointer: fine): a tap on a phone leaves it stuck`)
      }
    }
  }
  return problems
}

/** Problems with the primary actions: each is filled with --cor-accao. */
export function auditPrimaries(read, primaries = PRIMARY_ACTIONS) {
  return primaries.flatMap(([file, selector]) => {
    const found = rules(read(file)).filter((r) => r.selector === selector)
    if (found.length === 0) return [`${file}: no rule for ${selector}`]
    const fills = found.map((r) => singleVar(r.body, 'background') ?? singleVar(r.body, 'background-color')).filter(Boolean)
    return fills.length > 0 && fills.every((f) => f === '--cor-accao') ? []
      : [`${file}: ${selector} is a primary action; fill it with var(--cor-accao), not ${fills.join(', ') || 'nothing'}`]
  })
}

/**
 * Type (slice 93): every screen, the signed-in ones included, takes its
 * font sizes and families from the tokens. Returns the lines that do not.
 * `inherit`, 0 and an em (a mark sized by the word beside it) are not
 * sizes of their own.
 */
const TYPE_SIZE = /^(var\(--texto-[\w]+\)|inherit|0|[\d.]+em)$/
const TYPE_FAMILY = /^(var\(--fonte(-titulo|-mono)?\)|inherit)$/
export function auditType(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).split('\n').flatMap((line, i) =>
    [...line.matchAll(/(?<![\w-])(font-size|font-family|fontSize|fontFamily)\s*:\s*('[^']*'|[^;,}]+)/g)]
      .filter(([, prop, value]) => !(/size/i.test(prop) ? TYPE_SIZE : TYPE_FAMILY).test(value.trim().replace(/^'|'$/g, '')))
      .map(([all]) => `line ${i + 1}: ${all.trim()} — use a --texto-* step or var(--fonte)`))
}
/** Files that draw without the tokens: the tokens' own, the page shown when
 *  the stylesheet itself may be missing, and pictures drawn by the server. */
const TYPE_EXEMPT = /^app\/(globals\.css|global-error\.tsx|.*(icon|opengraph-image)[\w-]*\.tsx)$/

const INLINE = /\bstyle=\{|['"]#[0-9a-f]{3,8}['"]/i

/**
 * The one inline style a page may carry (slice 79): a photograph's stored
 * colour, through photoGround() (lib/photo-colour.ts), which emits only a
 * validated #rrggbb as --foto-cor, or nothing. It is data from the media
 * row, not a design choice, so no token can hold it; the module still
 * decides where it is painted and what shows without it.
 */
const PHOTO_GROUND = /\bstyle=\{photoGround\([\w.?]*\)\}/g

/** Any inline style, or a quoted hex colour, in a page. */
export function auditPage(tsx) {
  return tsx.split('\n').flatMap((line, i) => (INLINE.test(line.replace(PHOTO_GROUND, '')) ? [`line ${i + 1}: ${line.trim()}`] : []))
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

  console.log(`── the focus ring (WCAG 1.4.11, ${RING_FLOOR}:1) ──`)
  for (const r of checkPairs(parseTokens(read('app/globals.css')), RING_PAIRS)) {
    const ok = r.ratio >= RING_FLOOR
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
  console.log('── motion on the tokens ──')
  for (const f of MODULES) {
    const problems = auditMotion(read(f), { infinite: MOTION_INFINITE.includes(f) })
    for (const p of problems) console.log(`::error file=${f}::${p}`)
    if (problems.length) failed = true
  }
  for (const p of auditPrimaries(read)) {
    console.log(`::error::${p}`)
    failed = true
  }
  console.log('── type on the tokens, every screen ──')
  for (const f of readdirSync(root + 'app', { recursive: true }).map((n) => `app/${n.replaceAll('\\', '/')}`)) {
    if (!/\.(css|tsx)$/.test(f) || TYPE_EXEMPT.test(f)) continue
    for (const p of auditType(read(f))) {
      console.log(`::error file=${f}::${p}`)
      failed = true
    }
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
