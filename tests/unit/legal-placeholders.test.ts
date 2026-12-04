import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LEGAL_DRAFT } from '@/app/legal-meta'

/**
 * The legal texts carry placeholders the owner and a lawyer must fill
 * ([DENOMINAÇÃO SOCIAL], [PRAZO: …], [PAÍS …]). While any remains, the
 * pages must say they are drafts: LEGAL_DRAFT cannot be switched off.
 */
const ROUTES = [
  'termos',
  'privacidade',
  'cancelamento',
  'condicoes-fornecedores',
  'cookies',
  'regras-de-conteudo',
] as const

const app = (path: string) => fileURLToPath(new URL(`../../app/${path}`, import.meta.url))
const read = (path: string) => readFileSync(app(path), 'utf8')

// An opening bracket followed by at least two capitals: '[PRAZO: …]',
// '[NIF]'. Code such as `[number]` or `[0]` does not match.
const PLACEHOLDER = /\[[A-ZÀ-Ý]{2,}[^\]\n]*\]/g

function placeholders(): string[] {
  const sources = [...ROUTES.map((r) => `${r}/page.tsx`), 'legal-meta.ts']
  return sources.flatMap((f) => (read(f).match(PLACEHOLDER) ?? []).map((m) => `${f}: ${m}`))
}

describe('legal texts', () => {
  it('stay marked as drafts while any placeholder remains', () => {
    const found = placeholders()
    if (found.length > 0) {
      expect(LEGAL_DRAFT, `placeholders still to fill:\n${found.join('\n')}`).toBe(true)
    }
  })

  it('recognises placeholders and nothing else', () => {
    expect('NIF [NIF], prazo [PRAZO: CONTA FECHADA]'.match(PLACEHOLDER))
      .toEqual(['[NIF]', '[PRAZO: CONTA FECHADA]'])
    expect('as (typeof X)[number] and a[0]'.match(PLACEHOLDER)).toBeNull()
  })

  it('renders every document through LegalPage, as its own route', () => {
    for (const r of ROUTES) {
      expect(read(`${r}/page.tsx`)).toContain(`<LegalPage current="/${r}"`)
    }
  })

  it('links every document from LegalNav', () => {
    const nav = read('LegalNav.tsx')
    for (const r of [...ROUTES, 'ajuda']) expect(nav).toContain(`href: '/${r}'`)
  })
})
