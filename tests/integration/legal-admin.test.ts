import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem } from '@/lib/db'
import {
  currentLegal, legalAdminDocument, legalOverview, legalPage, publishLegalDocument, saveLegalDraft,
} from '@/lib/legal'
import { createProvider } from '@/lib/onboarding'

/**
 * Slice 41b — legal documents drafted and published by administrators
 * (0061), read by the public pages, and accepted at supplier registration.
 * Everything runs through lib/ as the person it is for; the database makes
 * every publishing decision.
 */

const JOAO = '40000000-0000-0000-0000-000000000091'   // a client
const ADMIN = '40000000-0000-0000-0000-000000000099'
const NEWCOMER = '30000000-0000-0000-0000-0000000041b1'
const SALOES = '20000000-0000-0000-0000-000000000010'
const TALATONA = '10000000-0000-0000-0000-000000000010'

/** The table owner, as migrations are: the only role that may remove a version. */
async function asOwner<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: process.env.DATABASE_URL })
  await c.connect()
  try { return await fn(c) } finally { await c.end() }
}

// The reference seed loads six drafts; these tests overwrite some and put
// every one back afterwards, so other files and local runs see the seed.
let seededDrafts: Array<{ kind: string; title: string; body: string }> = []

async function clean(): Promise<void> {
  await asSystem(async (c) => {
    await c.query(`delete from resources where provider_id in (select id from providers where owner_id = $1)`, [NEWCOMER])
    await c.query(`delete from providers where owner_id = $1`, [NEWCOMER])
    await c.query(`delete from legal_acceptances where profile_id = $1
                      or document_id in (select id from legal_documents where version like 'teste-%')`, [NEWCOMER])
    await c.query(`delete from profiles where id = $1`, [NEWCOMER])
    await c.query(`delete from auth.users where id = $1`, [NEWCOMER])
  })
  await asOwner(async (c) => {
    await c.query(`delete from legal_documents where version like 'teste-%'`)
    await c.query(`delete from legal_drafts`)
    for (const d of seededDrafts) {
      await c.query(`insert into legal_drafts (kind, title, body) values ($1, $2, $3)`, [d.kind, d.title, d.body])
    }
  })
}

beforeAll(async () => {
  seededDrafts = await asOwner(async (c) =>
    (await c.query<{ kind: string; title: string; body: string }>(`select kind, title, body from legal_drafts`)).rows)
})
beforeEach(async () => {
  await clean()
  await asSystem((c) => c.query(
    `insert into auth.users (id, email, email_confirmed_at) values ($1, 'legal-41b@teste.ao', now())`, [NEWCOMER]))
})
afterAll(clean)

const CLEAN_TEXT = '## 1. Objecto\n\nTexto de teste, sem campos por preencher. Ver [Termos](/termos).'

describe('drafts', () => {
  it('are saved by an administrator, attributed from the session, and summarised per document', async () => {
    expect(await saveLegalDraft(ADMIN, 'cookies', { title: '  Política de Cookies  ', body: 'Linha\r\nseguinte [NIF]' }))
      .toBe('ok')
    const { draft } = await legalAdminDocument(ADMIN, 'cookies')
    expect(draft).toMatchObject({ title: 'Política de Cookies', body: 'Linha\nseguinte [NIF]' })
    expect(draft.updatedAt).toBeInstanceOf(Date)
    expect(draft.updatedBy).toBeTruthy()

    const overview = await legalOverview(ADMIN)
    expect(overview.map((r) => r.kind)).toEqual(
      ['terms', 'privacy', 'cancellation', 'supplier_terms', 'cookies', 'content_rules'])
    const cookies = overview.find((r) => r.kind === 'cookies')!
    expect(cookies).toMatchObject({ current: null, upcoming: null, draftDiffers: true, placeholders: 1 })
    // The 0042 placeholder version is in force, without text.
    expect(overview.find((r) => r.kind === 'terms')!.current).toMatchObject({ version: 'provisorio-2026-11', hasText: false })
  })

  it('refuse text over the limits, and anyone who is not an administrator', async () => {
    expect(await saveLegalDraft(ADMIN, 'cookies', { title: 'x'.repeat(121), body: 'y' })).toBe('too_long')
    await expect(saveLegalDraft(JOAO, 'cookies', { title: 'Sabotagem', body: 'x' })).rejects.toMatchObject({ code: '42501' })
    // A client reads no draft at all: the overview shows six empty ones.
    const asClient = await legalOverview(JOAO)
    expect(asClient.every((r) => r.draft.title === '' && r.draft.body === '')).toBe(true)
  })
})

describe('publishing', () => {
  it('needs an administrator whose session passed a second factor', async () => {
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: CLEAN_TEXT })
    expect(await publishLegalDocument(ADMIN, 'aal1', { kind: 'cookies', version: 'teste-1', effectiveAt: null }))
      .toEqual({ ok: false, reason: 'needs_mfa' })
    expect(await publishLegalDocument(JOAO, 'aal2', { kind: 'cookies', version: 'teste-1', effectiveAt: null }))
      .toEqual({ ok: false, reason: 'forbidden' })
    expect(await currentLegal('cookies')).toBeNull()
  })

  it('refuses a draft with a placeholder, an empty draft, and a past date, each by name', async () => {
    await saveLegalDraft(ADMIN, 'terms', { title: 'Termos', body: 'Gerida por [DENOMINAÇÃO SOCIAL].' })
    expect(await publishLegalDocument(ADMIN, 'aal2', { kind: 'terms', version: 'teste-1', effectiveAt: null }))
      .toEqual({ ok: false, reason: 'placeholder' })
    await saveLegalDraft(ADMIN, 'privacy', { title: '', body: '' })
    expect(await publishLegalDocument(ADMIN, 'aal2', { kind: 'privacy', version: 'teste-1', effectiveAt: null }))
      .toEqual({ ok: false, reason: 'empty' })
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: CLEAN_TEXT })
    expect(await publishLegalDocument(ADMIN, 'aal2', {
      kind: 'cookies', version: 'teste-1', effectiveAt: new Date(Date.now() - 86_400_000),
    })).toEqual({ ok: false, reason: 'backdated' })
  })

  it('puts the draft in force on the public page, keeps earlier versions readable, and refuses a reused label', async () => {
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: CLEAN_TEXT })
    const first = await publishLegalDocument(ADMIN, 'aal2', { kind: 'cookies', version: 'teste-1', effectiveAt: null })
    expect(first.ok).toBe(true)
    expect(await publishLegalDocument(ADMIN, 'aal2', { kind: 'cookies', version: 'teste-1', effectiveAt: null }))
      .toEqual({ ok: false, reason: 'version_taken' })

    const current = await currentLegal('cookies')
    expect(current).toMatchObject({ version: 'teste-1', title: 'Política de Cookies', body: CLEAN_TEXT })
    expect((await legalOverview(ADMIN)).find((r) => r.kind === 'cookies')!.draftDiffers).toBe(false)

    // A second version, a moment later, replaces it; the first stays readable.
    await new Promise((r) => setTimeout(r, 20))
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: `${CLEAN_TEXT}\n\nAlterado.` })
    expect((await legalOverview(ADMIN)).find((r) => r.kind === 'cookies')!.draftDiffers).toBe(true)
    expect((await publishLegalDocument(ADMIN, 'aal2', { kind: 'cookies', version: 'teste-2', effectiveAt: null })).ok).toBe(true)

    const page = await legalPage('cookies')
    expect(page.current?.version).toBe('teste-2')
    expect(page.versions.map((v) => v.version)).toEqual(['teste-2', 'teste-1'])
    const old = await legalPage('cookies', 'teste-1')
    expect(old.shown).toMatchObject({ version: 'teste-1', body: CLEAN_TEXT, upcoming: false })
    expect(old.current?.version).toBe('teste-2')
    // An unknown ?versao= falls back to the version in force.
    expect((await legalPage('cookies', 'nao-existe')).shown?.version).toBe('teste-2')

    const { history } = await legalAdminDocument(ADMIN, 'cookies')
    expect(history.map((v) => v.version)).toEqual(['teste-2', 'teste-1'])
    expect(history[0]!.publishedByEmail).toBeTruthy()
  })

  it('schedules a version for a later date without putting it in force', async () => {
    await saveLegalDraft(ADMIN, 'content_rules', { title: 'Regras', body: CLEAN_TEXT })
    const at = new Date(Date.now() + 7 * 86_400_000)
    expect((await publishLegalDocument(ADMIN, 'aal2', { kind: 'content_rules', version: 'teste-futuro', effectiveAt: at })).ok)
      .toBe(true)
    expect(await currentLegal('content_rules')).toBeNull()
    const page = await legalPage('content_rules')
    expect(page.shown).toBeNull()
    expect(page.versions).toEqual([expect.objectContaining({ version: 'teste-futuro', upcoming: true, hasText: true })])
    expect((await legalPage('content_rules', 'teste-futuro')).shown).toMatchObject({ upcoming: true })
    expect((await legalOverview(ADMIN)).find((r) => r.kind === 'content_rules')!.upcoming)
      .toMatchObject({ version: 'teste-futuro' })
  })
})

describe('supplier registration', () => {
  const register = (accepts?: boolean) => createProvider(
    NEWCOMER, { name: 'Salão Legal 41b', categoryId: SALOES, locationId: TALATONA },
    accepts === undefined ? undefined : { acceptsSupplierTerms: accepts },
  )
  const acceptances = () => asSystem(async (c) => (await c.query<{ version: string; context: string }>(
    `select d.version, a.context from legal_acceptances a join legal_documents d on d.id = a.document_id
      where a.profile_id = $1 and d.kind = 'supplier_terms'`, [NEWCOMER])).rows)

  it('records nothing while no Condições para Fornecedores are in force', async () => {
    expect((await register()).ok).toBe(true)
    expect(await acceptances()).toEqual([])
  })

  it('requires and records acceptance once a version is in force', async () => {
    await saveLegalDraft(ADMIN, 'supplier_terms', { title: 'Condições para Fornecedores', body: CLEAN_TEXT })
    expect((await publishLegalDocument(ADMIN, 'aal2', { kind: 'supplier_terms', version: 'teste-1', effectiveAt: null })).ok)
      .toBe(true)

    expect(await register(false)).toEqual({ ok: false, reason: 'terms_required' })
    // Refused before anything was written: no business, no promotion.
    const before = await asSystem(async (c) => ({
      providers: (await c.query(`select 1 from providers where owner_id = $1`, [NEWCOMER])).rowCount,
      role: (await c.query<{ role: string }>(`select role from profiles where id = $1`, [NEWCOMER])).rows[0]?.role,
    }))
    expect(before).toEqual({ providers: 0, role: 'client' })

    expect((await register(true)).ok).toBe(true)
    expect(await acceptances()).toEqual([{ version: 'teste-1', context: 'supplier_signup' }])
  })
})
