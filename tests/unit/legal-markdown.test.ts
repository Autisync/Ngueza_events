import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LegalMarkdown } from '@/app/LegalMarkdown'
import { RESERVED_PAGE_IDS, headingIds, parseInline, parseLegalMarkdown, safeHref } from '@/lib/legal-markdown'
import { effectiveFrom, luandaLatest, luandaToday } from '@/lib/legal-docs'

/** Slice 41b — the Markdown subset legal texts are written in. */
const html = (source: string, classes?: { lead?: string; tableWrap?: string }) =>
  renderToStaticMarkup(createElement(LegalMarkdown, { source, classes }))

describe('legal markdown: blocks', () => {
  it('renders headings, paragraphs and both kinds of list', () => {
    const out = html([
      'Primeiro parágrafo,',
      'na mesma linha lógica.',
      '',
      '## 1. Quem somos',
      '### Clientes',
      'Texto.',
      '',
      '- um',
      '- dois,',
      '  continuado',
      '',
      '1. primeiro',
      '2. segundo',
    ].join('\n'))
    expect(out).toBe(
      '<p>Primeiro parágrafo, na mesma linha lógica.</p>' +
      '<h2 id="quem-somos">1. Quem somos</h2><h3 id="clientes">Clientes</h3><p>Texto.</p>' +
      '<ul><li>um</li><li>dois, continuado</li></ul>' +
      '<ol><li>primeiro</li><li>segundo</li></ol>',
    )
  })

  it('keeps a numbered list that starts elsewhere, and a list split by blank lines', () => {
    expect(html('3. três\n\n4. quatro')).toBe('<ol start="3"><li>três</li><li>quatro</li></ol>')
  })

  it('ends a bullet list at a blank line, so two groups of points stay two lists', () => {
    expect(html('- a\n- b\n\n- c')).toBe('<ul><li>a</li><li>b</li></ul><ul><li>c</li></ul>')
  })

  it('reads # as a section heading and deeper ones as subheadings, never an h1', () => {
    expect(html('# A\n#### B')).toBe('<h2 id="a">A</h2><h3 id="b">B</h3>')
  })

  it('renders a pipe table with a header, inside the scroll box', () => {
    const out = html('| Cookie | Duração |\n| --- | --- |\n| ngz_at | 1 hora |\n| ngz_rt | 30 dias \\| renovável |', { tableWrap: 'w' })
    expect(out).toBe(
      '<div class="w"><table><thead><tr><th scope="col">Cookie</th><th scope="col">Duração</th></tr></thead>' +
      '<tbody><tr><td>ngz_at</td><td>1 hora</td></tr><tr><td>ngz_rt</td><td>30 dias | renovável</td></tr></tbody></table></div>',
    )
  })

  it('pads or trims rows to the header width', () => {
    const [table] = parseLegalMarkdown('| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |')
    expect(table).toMatchObject({ t: 'table' })
    if (table?.t !== 'table') throw new Error('not a table')
    expect(table.rows.map((r) => r.length)).toEqual([2, 2])
  })

  it('treats a pipe line without a rule as text', () => {
    expect(html('| só isto |')).toBe('<p>| só isto |</p>')
  })

  it('marks the opening paragraph as the lead when asked', () => {
    expect(html('Abertura.\n\nDepois.', { lead: 'lead' })).toBe('<p class="lead">Abertura.</p><p>Depois.</p>')
  })
})

describe('legal markdown: inline', () => {
  it('renders bold and links, and placeholders as plain text', () => {
    expect(html('Gerida por **[DENOMINAÇÃO SOCIAL]**, ver [Termos](/termos) ou [email](mailto:privacidade@ngueza.co.ao).'))
      .toBe('<p>Gerida por <strong>[DENOMINAÇÃO SOCIAL]</strong>, ver <a href="/termos">Termos</a> ou ' +
        '<a href="mailto:privacidade@ngueza.co.ao">email</a>.</p>')
  })

  it('opens https links without handing over the page', () => {
    expect(html('[Lei](https://example.ao/lei)'))
      .toBe('<p><a href="https://example.ao/lei" rel="noopener noreferrer nofollow">Lei</a></p>')
  })

  it('honours backslash escapes and leaves unmatched markers alone', () => {
    expect(html('5 \\* 3 e \\[NIF\\] e **sem fim')).toBe('<p>5 * 3 e [NIF] e **sem fim</p>')
  })

  it('never nests a link inside a link', () => {
    expect(parseInline('[a [b](/b)](/a)')).not.toContainEqual(
      expect.objectContaining({ t: 'link', c: expect.arrayContaining([expect.objectContaining({ t: 'link' })]) }),
    )
  })
})

describe('legal markdown: nothing becomes markup', () => {
  it('escapes HTML in text, headings, lists and tables', () => {
    const out = html([
      '<script>alert(1)</script>',
      '',
      '## <img src=x onerror=alert(1)>',
      '',
      '- <b onclick="x()">item</b>',
      '',
      '| <i>h</i> |',
      '| --- |',
      '| "&\' |',
    ].join('\n'))
    expect(out).not.toMatch(/<script|<img|<b |<i>/)
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(out).toContain('&lt;b onclick=&quot;x()&quot;&gt;item&lt;/b&gt;')
    expect(out).toContain('<th scope="col">&lt;i&gt;h&lt;/i&gt;</th>')
  })

  it('drops the link, keeping the text, for any address that is not a path, https or mailto', () => {
    const attempts = [
      'javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=', 'vbscript:x', '//evil.example/x', '/\\evil.example',
      'http://example.ao', 'https://user:pass@example.ao', 'https://', 'mailto:a@b.co?subject=x',
      'file:///etc/passwd', '/termos" onmouseover="x', "/a'b", 'https://x.ao/<script>',
    ]
    for (const href of attempts) {
      const out = html(`[clique](${href})`)
      expect(out, href).not.toContain('<a')
      expect(out, href).toContain('clique')
    }
  })

  it('accepts exactly the addresses a legal text needs', () => {
    expect(safeHref('/ajuda?assunto=conta#contacto')).toBe('/ajuda?assunto=conta#contacto')
    expect(safeHref('#contacto')).toBe('#contacto')
    expect(safeHref('https://www.example.ao/lei.pdf')).toBe('https://www.example.ao/lei.pdf')
    expect(safeHref('mailto:privacidade@ngueza.co.ao')).toBe('mailto:privacidade@ngueza.co.ao')
    expect(safeHref('//evil.example')).toBeNull()
    expect(safeHref('javascript:alert(1)')).toBeNull()
  })

  it('cannot smuggle an attribute through a link label or a table cell', () => {
    const out = html('[x" onclick="alert(1)](/termos)\n\n| a |\n| --- |\n| <a href="javascript:x">y</a> |')
    expect(out).toContain('<a href="/termos">x&quot; onclick=&quot;alert(1)</a>')
    expect(out).not.toContain('href="javascript')
  })
})

describe('legal markdown: hostile sizes', () => {
  // A paragraph of unmatched openers used to be rescanned once per opener:
  // 40,000 '[' took 2.4 s, the 200,000-character cap about a minute, on
  // every request to a public page. Each must now parse in linear time.
  it.each([
    ['unmatched brackets', '['.repeat(200_000)],
    ['brackets closed but never linked', '[a]'.repeat(66_000)],
    ['unclosed bold markers', '**'.repeat(100_000) + 'x'],
    ['links never closed', '[a]('.repeat(50_000)],
    ['single asterisks', '*'.repeat(200_000)],
  ])('%s', (_name, source) => {
    const started = performance.now()
    const blocks = parseLegalMarkdown(source)
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(blocks).toHaveLength(1)
  })

  it('still finds a closer far along the line', () => {
    expect(parseInline(`${'['.repeat(1000)}a](/termos) e **b** [c](/d) **e`)).toEqual([
      { t: 'link', href: '/termos', c: [{ t: 'text', v: `${'['.repeat(999)}a` }] },
      { t: 'text', v: ' e ' },
      { t: 'strong', c: [{ t: 'text', v: 'b' }] },
      { t: 'text', v: ' ' },
      { t: 'link', href: '/d', c: [{ t: 'text', v: 'c' }] },
      { t: 'text', v: ' **e' },
    ])
  })
})

describe('effective dates', () => {
  const noon = new Date('2026-12-05T11:00:00Z')

  it('takes effect now for today, at 00:00 in Luanda for a later day', () => {
    expect(luandaToday(noon)).toBe('2026-12-05')
    expect(effectiveFrom('2026-12-05', noon)).toBeNull()
    expect(effectiveFrom('2027-01-01', noon)).toEqual(new Date('2026-12-31T23:00:00Z'))
  })

  it('refuses a past day and a date that does not exist', () => {
    expect(effectiveFrom('2026-12-04', noon)).toBe('past')
    expect(effectiveFrom('2027-02-30', noon)).toBe('invalid')
    expect(effectiveFrom('amanhã', noon)).toBe('invalid')
  })

  it('refuses a day more than a year ahead, as publish_legal_document() does', () => {
    expect(luandaLatest(noon)).toBe('2027-12-05')
    expect(effectiveFrom('2027-12-05', noon)).toEqual(new Date('2027-12-04T23:00:00Z'))
    expect(effectiveFrom('2027-12-06', noon)).toBe('too_far')
    expect(effectiveFrom('9999-12-31', noon)).toBe('too_far')
  })

  it('counts the day in Luanda, not in UTC', () => {
    // 23:30 UTC on the 5th is already the 6th in Luanda.
    expect(luandaToday(new Date('2026-12-05T23:30:00Z'))).toBe('2026-12-06')
  })
})

describe('heading anchors (slice 74)', () => {
  it('gives every heading an id from its words, and nothing else one', () => {
    const blocks = parseLegalMarkdown('## 3. Pagamentos e preços\n\nTexto.\n\n### Reembolsos\n\n## Pagamentos e preços')
    expect(headingIds(blocks)).toEqual(['pagamentos-e-precos', null, 'reembolsos', 'pagamentos-e-precos-2'])
  })

  it('never reuses the skip link target, and never returns an empty id', () => {
    const blocks = parseLegalMarkdown('## Conteúdo\n\n## 4.\n\n## **Dados** pessoais')
    expect(headingIds(blocks)).toEqual(['conteudo-2', 'seccao', 'dados-pessoais'])
  })

  it('never takes an id the pages around the text already use', () => {
    // «Outras versões» on /termos is #versoes; the admin's opened version is #versao.
    const blocks = parseLegalMarkdown('## Versões\n\n## Versão\n\n## Publicar\n\n## Previsualização')
    expect(headingIds(blocks)).toEqual(['versoes-2', 'versao-2', 'publicar-2', 'previsualizacao-2'])
  })

  it('a suffix never lands on an id a real heading holds', () => {
    expect(headingIds(parseLegalMarkdown('## Pagamentos\n\n## Pagamentos 2\n\n## Pagamentos')))
      .toEqual(['pagamentos', 'pagamentos-2', 'pagamentos-3'])
    expect(headingIds(parseLegalMarkdown('## Pagamentos\n\n## Pagamentos\n\n## Pagamentos 2')))
      .toEqual(['pagamentos', 'pagamentos-2', 'pagamentos-2-2'])
  })

  it('the reserved list holds every fixed id on a page that renders a legal text', () => {
    const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
    const fixed = ['app/LegalDocumentPage.tsx', 'app/admin/legal/[kind]/page.tsx', 'app/layout.tsx']
      .flatMap((f) => [...read(f).matchAll(/\bid=(?:"([^"]+)"|\{[^}]*'([^']+)'[^}]*\})/g)].map((m) => m[1] ?? m[2]))
    expect(fixed.length).toBeGreaterThan(0)
    for (const id of fixed) expect(RESERVED_PAGE_IDS, id).toContain(id)
  })

  it('reaches the page as id attributes, the text untouched', () => {
    const html = renderToStaticMarkup(createElement(LegalMarkdown, { source: '## Cookies\n\nUsamos poucos.' }))
    expect(html).toContain('<h2 id="cookies">Cookies</h2>')
  })
})
