import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { findPlaceholders, PLACEHOLDER } from '@/lib/legal-markdown'
import { LEGAL_DOC, LEGAL_KINDS } from '@/lib/legal-docs'

/**
 * The legal texts live in the database (slice 41b). The drafted ones are
 * seeded as drafts, with the placeholders the owner and a lawyer must
 * fill ([DENOMINAÇÃO SOCIAL], [PRAZO: …]); publish_legal_document refuses
 * a draft that still has one. These checks keep the pieces in step.
 */
const root = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url))
const read = (path: string) => readFileSync(root(path), 'utf8')

describe('legal placeholders', () => {
  it('recognises placeholders and nothing else', () => {
    expect('NIF [NIF], prazo [PRAZO: CONTA FECHADA]'.match(PLACEHOLDER))
      .toEqual(['[NIF]', '[PRAZO: CONTA FECHADA]'])
    expect('as (typeof X)[number] and a[0]'.match(PLACEHOLDER)).toBeNull()
    expect('[Termos](/termos) e [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao)'.match(PLACEHOLDER)).toBeNull()
    expect(findPlaceholders('[DENOMINAÇÃO SOCIAL] e [NIF], outra vez [NIF]')).toEqual(['[DENOMINAÇÃO SOCIAL]', '[NIF]'])
    // A bracket does not span lines.
    expect('[AB\nC]'.match(PLACEHOLDER)).toBeNull()
  })

  it('are still in the seeded drafts, which therefore cannot be published as they are', () => {
    const seed = read('seed/reference/04_legal_drafts.sql')
    for (const kind of LEGAL_KINDS) expect(seed).toContain(`values ('${kind}', `)
    expect(seed).toContain('[DENOMINAÇÃO SOCIAL]')
    expect(seed).toContain('[PRAZO: CONTA FECHADA]')
    // Drafts only: nothing in reference data publishes a legal text.
    expect(seed).not.toMatch(/insert\s+into\s+legal_documents/i)
    expect(seed).not.toMatch(/publish_legal_document\s*\(/i)
    expect(seed).toMatch(/on conflict \(kind\) do nothing/)
  })
})

describe('legal pages', () => {
  it('render each document from the database, as its own route', () => {
    for (const kind of LEGAL_KINDS) {
      const page = read(`app${LEGAL_DOC[kind].href}/page.tsx`)
      expect(page).toContain(`<LegalDocumentPage kind="${kind}"`)
      expect(page).toContain(`export const dynamic = 'force-dynamic'`)
    }
  })

  it('list the six kinds the database accepts', () => {
    const migration = read('supabase/migrations/0061_legal_documents_admin.sql')
    const list = LEGAL_KINDS.map((k) => `'${k}'`).join(', ')
    expect(migration).toContain(`check (kind in (${list}))`)
  })
})
