import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ACCEPTANCE_PATH, SIGNUP_REQUIREMENTS, acceptanceNext, acceptanceParts, acceptancePath,
  isAcceptanceExempt, needsAcceptance, parseMissing,
} from '@/lib/signup-acceptance'
import { LEGAL_DOC, LEGAL_KINDS } from '@/lib/legal-docs'

/** Slice 41c: the one-time acceptance screen's pure rules. */

describe('who sees the screen', () => {
  it('is every account with something missing, except administrators', () => {
    expect(needsAcceptance('client', ['terms', 'privacy', 'age'])).toBe(true)
    expect(needsAcceptance('provider', ['age'])).toBe(true)
    expect(needsAcceptance('client', [])).toBe(false)
    expect(needsAcceptance('admin', ['terms', 'privacy', 'age'])).toBe(false)
  })

  it('reads the database array, keeping only known requirements in a fixed order', () => {
    expect(parseMissing(['age', 'terms'])).toEqual(['terms', 'age'])
    expect(parseMissing(['privacy', 'something-else'])).toEqual(['privacy'])
    expect(parseMissing(null)).toEqual([])
    expect(parseMissing('{terms}')).toEqual([])
  })

  it('names the same three requirements as signup_requirements_missing() (0065)', () => {
    const sql = readFileSync('supabase/migrations/0065_signup_acceptance.sql', 'utf8')
    expect(SIGNUP_REQUIREMENTS).toEqual(['terms', 'privacy', 'age'])
    expect(sql).toContain(`unnest(array['terms', 'privacy'])`)
    expect(sql).toContain(`select 'age', 3`)
  })
})

describe('pages an account may still open before accepting', () => {
  it('are the screen, every legal document, help, and signing in and out', () => {
    for (const kind of LEGAL_KINDS) expect(isAcceptanceExempt(LEGAL_DOC[kind].href)).toBe(true)
    for (const p of [ACCEPTANCE_PATH, '/ajuda', '/auth/google', '/sair', '/sessao-terminada', '/nova-palavra-passe']) {
      expect(isAcceptanceExempt(p)).toBe(true)
    }
  })

  it('are nothing else: not search, a supplier, an account page, the admin area or a lookalike path', () => {
    for (const p of ['/', '/procurar', '/fornecedor/salao-horizonte-talatona', '/conta', '/reservas',
                     '/painel', '/admin', '/registar-negocio', '/pedir-orcamento', '/denunciar',
                     '/termos-falsos', '/ajudas', '/entrar', '/criar-conta']) {
      expect(isAcceptanceExempt(p)).toBe(false)
    }
  })
})

describe('where the screen sends them back to', () => {
  it('keeps the page, its query and fragment: a supplier with the day picked', () => {
    const next = '/fornecedor/salao-horizonte-talatona?mes=2027-03&data=2027-03-15&espaco=60000000-0000-0000-0000-000000000001#reservar'
    expect(acceptanceNext(next)).toBe(next)
    expect(acceptancePath(next)).toBe(`${ACCEPTANCE_PATH}?next=${encodeURIComponent(next)}`)
  })

  it('never leaves the site, never loops back to the screen, never lands on an API route', () => {
    expect(acceptanceNext('//evil.example/x')).toBe('/conta')
    expect(acceptanceNext('https://evil.example')).toBe('/conta')
    expect(acceptanceNext(`${ACCEPTANCE_PATH}?next=/reservas`)).toBe('/conta')
    expect(acceptanceNext('/api/painel/foto')).toBe('/conta')
    expect(acceptanceNext(undefined)).toBe('/conta')
    expect(acceptancePath(null)).toBe(ACCEPTANCE_PATH)
    expect(acceptancePath('/conta')).toBe(ACCEPTANCE_PATH)
  })

  it('skips a sign-in page and goes where it was taking them', () => {
    expect(acceptanceNext('/entrar?next=%2Freservas')).toBe('/reservas')
    expect(acceptanceNext('/criar-conta?next=/fornecedor/x%3Fdata%3D2027-03-15%23reservar')).toBe('/fornecedor/x?data=2027-03-15#reservar')
    expect(acceptanceNext('/entrar')).toBe('/conta')
    expect(acceptanceNext('/entrar?next=//evil.example')).toBe('/conta')
    expect(acceptanceNext('/entrar?next=/entrar?next=/reservas')).toBe('/conta')
  })
})

describe('what the one checkbox says', () => {
  it('asks only for what is missing', () => {
    expect(acceptanceParts(['terms', 'privacy', 'age'])).toEqual({ age: true, documents: true })
    expect(acceptanceParts(['age'])).toEqual({ age: true, documents: false })
    expect(acceptanceParts(['privacy'])).toEqual({ age: false, documents: true })
  })
})
