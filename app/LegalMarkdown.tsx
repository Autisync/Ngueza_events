import type { ReactNode } from 'react'
import { headingIds, parseLegalMarkdown, type Block, type Inline } from '@/lib/legal-markdown'

/**
 * A legal text, from the Markdown subset in lib/legal-markdown.ts to React
 * elements. Every piece of text reaches the page as a React text child or
 * a checked href, so React escapes it: no dangerouslySetInnerHTML, no HTML
 * from the text. A server component; it ships no JavaScript.
 */
export function LegalMarkdown({
  source,
  classes = {},
}: {
  source: string
  /** lead: the opening paragraph; tableWrap: the scroll box around a table. */
  classes?: { lead?: string; tableWrap?: string }
}) {
  const blocks = parseLegalMarkdown(source)
  // Every heading can be linked to (slice 74): /termos#pagamentos.
  const ids = headingIds(blocks)
  return <>{blocks.map((b, i) => block(b, i, i === 0 ? classes.lead : undefined, classes.tableWrap, ids[i] ?? null))}</>
}

function inline(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    if (n.t === 'text') return n.v
    if (n.t === 'strong') return <strong key={i}>{inline(n.c)}</strong>
    const external = n.href.startsWith('https:')
    return (
      <a key={i} href={n.href} rel={external ? 'noopener noreferrer nofollow' : undefined}>
        {inline(n.c)}
      </a>
    )
  })
}

function block(
  b: Block, key: number, lead: string | undefined, tableWrap: string | undefined, id: string | null,
): ReactNode {
  switch (b.t) {
    case 'h2': return <h2 key={key} id={id ?? undefined}>{inline(b.c)}</h2>
    case 'h3': return <h3 key={key} id={id ?? undefined}>{inline(b.c)}</h3>
    case 'p': return <p key={key} className={lead}>{inline(b.c)}</p>
    case 'ul': return <ul key={key}>{b.items.map((it, i) => <li key={i}>{inline(it)}</li>)}</ul>
    case 'ol':
      return (
        <ol key={key} start={b.start === 1 ? undefined : b.start}>
          {b.items.map((it, i) => <li key={i}>{inline(it)}</li>)}
        </ol>
      )
    case 'table':
      return (
        <div key={key} className={tableWrap}>
          <table>
            <thead><tr>{b.head.map((c, i) => <th key={i} scope="col">{inline(c)}</th>)}</tr></thead>
            <tbody>
              {b.rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      )
  }
}
