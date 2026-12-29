/**
 * The Markdown subset legal documents are written in (slice 41b), parsed
 * into a small tree that app/LegalMarkdown.tsx turns into React elements.
 * Pure: no HTML is ever produced from the text, so nothing in it can
 * become markup. Anything this grammar does not know is plain text.
 *
 *   ## Heading            ### Subheading     (# is read as ##, #### and more as ###)
 *   A paragraph, one or more lines; a blank line ends it.
 *   - bullet item         1. numbered item   (a following line continues the item;
 *                                             a blank line ends a bullet list, not a numbered one)
 *   **bold**              [text](/relative/path) [text](https://…) [text](mailto:…)
 *   | Column | Column |
 *   | --- | --- |
 *   | cell | cell |
 *
 * A backslash makes the next of \ * [ ] ( ) | # - . literal. A link to any
 * other kind of address (javascript:, data:, //host, http://) keeps its
 * text and loses the link.
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'link'; href: string; c: Inline[] }

export type Block =
  | { t: 'h2' | 'h3' | 'p'; c: Inline[] }
  | { t: 'ul'; items: Inline[][] }
  | { t: 'ol'; start: number; items: Inline[][] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }

// An opening bracket followed by at least two capitals: '[PRAZO: …]',
// '[NIF]', '[DENOMINAÇÃO SOCIAL]'. Links such as [Termos](/termos) and code
// such as a[0] do not match. publish_legal_document() (0061) uses the same
// pattern through legal_placeholders(); tests/sql/19_legal_admin.sql and
// tests/unit/legal-markdown.test.ts hold both to the same examples.
export const PLACEHOLDER = /\[[A-ZÀ-Ý]{2,}[^\]\n]*\]/g

/** Every distinct placeholder, in order of first appearance. */
export function findPlaceholders(text: string): string[] {
  return [...new Set(text.match(PLACEHOLDER) ?? [])]
}

const ESCAPABLE = new Set(['\\', '*', '[', ']', '(', ')', '|', '#', '-', '.'])

/**
 * The only addresses a legal text may link to: a path on this site, an
 * https URL, or an email address. Returns null for anything else.
 */
export function safeHref(raw: string): string | null {
  const href = raw.trim()
  // No whitespace, control characters, backslashes or quotes anywhere:
  // they are how "javascript :" and "/\evil.example" tricks are spelled.
  if (href === '' || /[\s\u0000-\u001f\u007f\\<>"'`]/.test(href)) return null
  if (href.startsWith('#')) return href
  if (href.startsWith('/')) return href.startsWith('//') ? null : href
  if (/^https:\/\//i.test(href)) {
    try {
      const url = new URL(href)
      return url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === ''
        ? href
        : null
    } catch {
      return null
    }
  }
  if (/^mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(href)) return href
  return null
}

/** Index of the next unescaped `token` at or after `from`, or -1. */
function indexOfUnescaped(s: string, token: string, from: number): number {
  for (let i = from; i < s.length; i++) {
    if (s[i] === '\\' && ESCAPABLE.has(s[i + 1] ?? '')) { i++; continue }
    if (s.startsWith(token, i)) return i
  }
  return -1
}

/**
 * indexOfUnescaped for one string, remembering its last answer per token.
 * parseInline only ever asks from further along the string, and every
 * place it asks from is outside an escape, so an answer found from `from`
 * holds for any later start up to it: "[[[[…" with no "]" is scanned once,
 * not once per bracket. Without this a paragraph of 200,000 unmatched
 * brackets takes about a minute to render.
 */
function finder(s: string): (token: string, from: number) => number {
  const last = new Map<string, { from: number; at: number }>()
  return (token, from) => {
    const hit = last.get(token)
    if (hit && from >= hit.from && (hit.at === -1 || from <= hit.at)) return hit.at
    const at = indexOfUnescaped(s, token, from)
    last.set(token, { from, at })
    return at
  }
}

export function parseInline(s: string, inLink = false): Inline[] {
  const find = finder(s)
  const out: Inline[] = []
  let buf = ''
  const flush = () => {
    if (buf) out.push({ t: 'text', v: buf })
    buf = ''
  }
  let i = 0
  while (i < s.length) {
    const ch = s[i]!
    if (ch === '\\' && ESCAPABLE.has(s[i + 1] ?? '')) {
      buf += s[i + 1]
      i += 2
      continue
    }
    if (ch === '*' && s[i + 1] === '*') {
      const end = find('**', i + 2)
      if (end > i + 2) {
        flush()
        out.push({ t: 'strong', c: parseInline(s.slice(i + 2, end), inLink) })
        i = end + 2
        continue
      }
    }
    if (ch === '[' && !inLink) {
      const close = find(']', i + 1)
      if (close > i + 1 && s[close + 1] === '(') {
        const paren = find(')', close + 2)
        if (paren > close + 1) {
          const label = parseInline(s.slice(i + 1, close), true)
          const href = safeHref(s.slice(close + 2, paren))
          flush()
          if (href) out.push({ t: 'link', href, c: label })
          else out.push(...label)
          i = paren + 1
          continue
        }
      }
    }
    buf += ch
    i++
  }
  flush()
  return out
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const BULLET = /^ {0,3}[-*]\s+(.*)$/
const NUMBERED = /^ {0,3}(\d{1,4})[.)]\s+(.*)$/
const TABLE_ROW = /^\s*\|/
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/

const startsBlock = (line: string) =>
  HEADING.test(line) || BULLET.test(line) || NUMBERED.test(line) || TABLE_ROW.test(line)

/** Splits a table row on unescaped pipes, dropping the outer ones. */
function cells(line: string): string[] {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  const out: string[] = []
  let cell = ''
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '\\' && ESCAPABLE.has(row[i + 1] ?? '')) {
      cell += row[i]! + row[i + 1]!
      i++
      continue
    }
    if (row[i] === '|') {
      out.push(cell.trim())
      cell = ''
      continue
    }
    cell += row[i]
  }
  out.push(cell.trim())
  return out
}

export function parseLegalMarkdown(source: string): Block[] {
  const lines = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.trim() === '') { i++; continue }

    const heading = HEADING.exec(line)
    if (heading) {
      if (heading[2]!.trim() !== '') blocks.push({ t: heading[1]!.length <= 2 ? 'h2' : 'h3', c: parseInline(heading[2]!) })
      i++
      continue
    }

    if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? '')) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) rows.push(cells(lines[i++]!))
      const width = head.length
      const fit = (r: string[]) => Array.from({ length: width }, (_, k) => parseInline(r[k] ?? ''))
      blocks.push({ t: 'table', head: fit(head), rows: rows.map(fit) })
      continue
    }

    const bullet = BULLET.exec(line)
    const numbered = bullet ? null : NUMBERED.exec(line)
    if (bullet || numbered) {
      const kind = bullet ? 'ul' : 'ol'
      const marker = kind === 'ul' ? BULLET : NUMBERED
      const items: string[] = []
      const start = numbered ? Number.parseInt(numbered[1]!, 10) : 1
      while (i < lines.length) {
        const current = lines[i]!
        const m = marker.exec(current)
        if (m) {
          items.push(kind === 'ul' ? m[1]! : m[2]!)
          i++
          continue
        }
        if (current.trim() === '') {
          // A blank line ends a bullet list, so two groups of points can
          // sit one after the other. A numbered list carries on across it,
          // so its numbering stays whole.
          let j = i
          while (j < lines.length && lines[j]!.trim() === '') j++
          if (kind === 'ol' && j < lines.length && marker.test(lines[j]!)) { i = j; continue }
          break
        }
        if (startsBlock(current)) break
        items[items.length - 1] += ' ' + current.trim()
        i++
      }
      const parsed = items.map((it) => parseInline(it.trim()))
      blocks.push(kind === 'ul' ? { t: 'ul', items: parsed } : { t: 'ol', start, items: parsed })
      continue
    }

    const para: string[] = []
    while (i < lines.length && lines[i]!.trim() !== '' && (para.length === 0 || !startsBlock(lines[i]!))) {
      para.push(lines[i]!.trim())
      i++
    }
    blocks.push({ t: 'p', c: parseInline(para.join(' ')) })
  }
  return blocks
}

/** The words of an inline tree, without markup. */
export function inlineText(nodes: Inline[]): string {
  return nodes.map((n) => (n.t === 'text' ? n.v : inlineText(n.c))).join('')
}

/**
 * Ids the pages that render a legal text already use: the layout's skip
 * link target, the public page's «Outras versões», and the admin legal
 * page's cards and opened version (#versao, which its «Ver texto» links
 * jump to). A heading never takes one of them.
 */
export const RESERVED_PAGE_IDS = ['conteudo', 'versoes', 'versao', 'previsualizacao', 'publicar'] as const

/**
 * An anchor for each heading (slice 74, plan §4.9), so a section of a legal
 * text can be linked to: «3. Pagamentos» → 'pagamentos', accents dropped,
 * leading numbering dropped, a repeat suffixed '-2', '-3'. Null for any
 * block that is not a heading. Typography only: the text itself is
 * untouched. Every id is unique on the page: none is one of
 * RESERVED_PAGE_IDS («Versões» becomes 'versoes-2'), and a suffix skips an
 * id a real heading already holds («Pagamentos», «Pagamentos 2»,
 * «Pagamentos» gives 'pagamentos', 'pagamentos-2', 'pagamentos-3').
 */
export function headingIds(blocks: Block[]): (string | null)[] {
  const used = new Set<string>(RESERVED_PAGE_IDS)
  return blocks.map((b) => {
    if (b.t !== 'h2' && b.t !== 'h3') return null
    const base = inlineText(b.c)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/^[\s\d.)]+/, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '') || 'seccao'
    let id = base
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`
    used.add(id)
    return id
  })
}
