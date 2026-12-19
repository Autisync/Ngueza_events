import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import {
  currentLegal, legalAdminDocument, legalInForce, legalOverview, legalPage, publishLegalDocument, saveLegalDraft,
  type AdminSession, type LegalKind,
} from '@/lib/legal'
import { createProvider } from '@/lib/onboarding'
import { signedUp } from './signup-fixtures'

/**
 * Slice 41b — legal documents drafted and published by administrators
 * (0061), read by the public pages, and accepted at supplier registration.
 * Everything runs through lib/ as the person it is for; the database makes
 * every decision about writing and publishing.
 */

const JOAO = '40000000-0000-0000-0000-000000000091'   // a client
const ADMIN_ID = '40000000-0000-0000-0000-000000000099'
const NEWCOMER = '30000000-0000-0000-0000-0000000041b1'
const SALOES = '20000000-0000-0000-0000-000000000010'
const TALATONA = '10000000-0000-0000-0000-000000000010'

/** The administrator on a session that passed a second factor, and on one that did not. */
const ADMIN: AdminSession = { id: ADMIN_ID, aal: 'aal2' }
const ADMIN_AAL1: AdminSession = { id: ADMIN_ID, aal: 'aal1' }
const CLIENT: AdminSession = { id: JOAO, aal: 'aal2' }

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
  await asSystem(async (c) => {
    await c.query(
      `insert into auth.users (id, email, email_confirmed_at) values ($1, 'legal-41b@teste.ao', now())`, [NEWCOMER])
    await signedUp(c, NEWCOMER)
  })
})
afterAll(clean)

const CLEAN_TEXT = '## 1. Objecto\n\nTexto de teste, sem campos por preencher. Ver [Termos](/termos).'

/** What the review step carries: the fingerprint of the draft as shown. */
const reviewed = async (kind: LegalKind) => (await legalAdminDocument(ADMIN_ID, kind)).draft.fingerprint!

/** Save, review and publish, as an administrator does in /admin/legal. */
async function publish(kind: LegalKind, version: string, body = CLEAN_TEXT, effectiveAt: Date | null = null) {
  expect(await saveLegalDraft(ADMIN, kind, { title: 'Título de teste', body })).toBe('ok')
  return publishLegalDocument(ADMIN, { kind, version, effectiveAt, fingerprint: await reviewed(kind) })
}

describe('drafts', () => {
  it('are saved by an administrator, attributed from the session, and summarised per document', async () => {
    expect(await saveLegalDraft(ADMIN, 'cookies', { title: '  Política de Cookies  ', body: 'Linha\r\nseguinte [NIF]' }))
      .toBe('ok')
    const { draft } = await legalAdminDocument(ADMIN_ID, 'cookies')
    expect(draft).toMatchObject({ title: 'Política de Cookies', body: 'Linha\nseguinte [NIF]' })
    expect(draft.updatedAt).toBeInstanceOf(Date)
    expect(draft.updatedBy).toBeTruthy()
    expect(draft.fingerprint).toMatch(/^[0-9a-f]{32}$/)

    const overview = await legalOverview(ADMIN_ID)
    expect(overview.map((r) => r.kind)).toEqual(
      ['terms', 'privacy', 'cancellation', 'supplier_terms', 'cookies', 'content_rules'])
    const cookies = overview.find((r) => r.kind === 'cookies')!
    expect(cookies).toMatchObject({ current: null, upcoming: null, draftDiffers: true, placeholders: 1 })
    // The 0042 placeholder version is in force, without text.
    expect(overview.find((r) => r.kind === 'terms')!.current).toMatchObject({ version: 'provisorio-2026-11', hasText: false })
  })

  it('refuse text over the limits, an administrator without a second factor, and anyone else', async () => {
    expect(await saveLegalDraft(ADMIN, 'cookies', { title: 'x'.repeat(121), body: 'y' })).toBe('too_long')
    const before = (await legalAdminDocument(ADMIN_ID, 'cookies')).draft
    expect(await saveLegalDraft(ADMIN_AAL1, 'cookies', { title: 'Sem segundo factor', body: 'x' })).toBe('forbidden')
    expect(await saveLegalDraft(CLIENT, 'cookies', { title: 'Sabotagem', body: 'x' })).toBe('forbidden')
    expect((await legalAdminDocument(ADMIN_ID, 'cookies')).draft).toEqual(before)
    // A client reads no draft at all: the overview shows six empty ones.
    const asClient = await legalOverview(JOAO)
    expect(asClient.every((r) => r.draft.title === '' && r.draft.body === '')).toBe(true)
  })

  it('leave a trail of every change to their text in audit_log', async () => {
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: 'Primeira.' })
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: 'Segunda.' })
    const trail = await asSystem(async (c) => (await c.query<{ actor_id: string; after: { body_length: number } }>(
      `select a.actor_id, a.after from audit_log a join legal_drafts d on d.id = a.target_id
        where a.target_type = 'legal_draft' and d.kind = 'cookies' and a.actor_id is not null
        order by a.id desc limit 2`)).rows)
    expect(trail.map((r) => r.after.body_length)).toEqual(['Segunda.'.length, 'Primeira.'.length])
    expect(trail.every((r) => r.actor_id === ADMIN_ID)).toBe(true)
  })
})

describe('publishing', () => {
  it('needs an administrator whose session passed a second factor', async () => {
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: CLEAN_TEXT })
    const fingerprint = await reviewed('cookies')
    expect(await publishLegalDocument(ADMIN_AAL1, { kind: 'cookies', version: 'teste-1', effectiveAt: null, fingerprint }))
      .toEqual({ ok: false, reason: 'needs_mfa' })
    expect(await publishLegalDocument(CLIENT, { kind: 'cookies', version: 'teste-1', effectiveAt: null, fingerprint }))
      .toEqual({ ok: false, reason: 'forbidden' })
    expect(await currentLegal('cookies')).toBeNull()
  })

  it('refuses a draft with a placeholder, an empty draft, and dates out of range, each by name', async () => {
    await saveLegalDraft(ADMIN, 'terms', { title: 'Termos', body: 'Gerida por [DENOMINAÇÃO SOCIAL].' })
    expect(await publishLegalDocument(ADMIN, { kind: 'terms', version: 'teste-1', effectiveAt: null, fingerprint: await reviewed('terms') }))
      .toEqual({ ok: false, reason: 'placeholder' })
    await saveLegalDraft(ADMIN, 'privacy', { title: '', body: '' })
    expect(await publishLegalDocument(ADMIN, { kind: 'privacy', version: 'teste-1', effectiveAt: null, fingerprint: await reviewed('privacy') }))
      .toEqual({ ok: false, reason: 'empty' })
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: CLEAN_TEXT })
    const fingerprint = await reviewed('cookies')
    expect(await publishLegalDocument(ADMIN, {
      kind: 'cookies', version: 'teste-1', effectiveAt: new Date(Date.now() - 86_400_000), fingerprint,
    })).toEqual({ ok: false, reason: 'backdated' })
    expect(await publishLegalDocument(ADMIN, {
      kind: 'cookies', version: 'teste-1', effectiveAt: new Date(Date.now() + 400 * 86_400_000), fingerprint,
    })).toEqual({ ok: false, reason: 'too_far' })
  })

  it('publishes only the text that was reviewed', async () => {
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: CLEAN_TEXT })
    const fingerprint = await reviewed('cookies')
    // Saved by someone else (or in another tab) after the review screen was shown.
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Política de Cookies', body: `${CLEAN_TEXT}\n\nNão revisto.` })
    expect(await publishLegalDocument(ADMIN, { kind: 'cookies', version: 'teste-1', effectiveAt: null, fingerprint }))
      .toEqual({ ok: false, reason: 'draft_changed' })
    expect(await currentLegal('cookies')).toBeNull()
  })

  it('puts the draft in force on the public page, keeps earlier versions readable, and refuses a reused label', async () => {
    expect((await publish('cookies', 'teste-1')).ok).toBe(true)
    expect(await publishLegalDocument(ADMIN, {
      kind: 'cookies', version: 'teste-1', effectiveAt: new Date(Date.now() + 2 * 86_400_000),
      fingerprint: await reviewed('cookies'),
    })).toEqual({ ok: false, reason: 'version_taken' })

    const current = await currentLegal('cookies')
    expect(current).toMatchObject({ version: 'teste-1', title: 'Título de teste', body: CLEAN_TEXT })
    expect(await legalInForce('cookies')).toEqual({ version: 'teste-1' })
    expect((await legalOverview(ADMIN_ID)).find((r) => r.kind === 'cookies')!.draftDiffers).toBe(false)

    // A second version, a moment later, replaces it; the first stays readable.
    await new Promise((r) => setTimeout(r, 20))
    await saveLegalDraft(ADMIN, 'cookies', { title: 'Título de teste', body: `${CLEAN_TEXT}\n\nAlterado.` })
    expect((await legalOverview(ADMIN_ID)).find((r) => r.kind === 'cookies')!.draftDiffers).toBe(true)
    expect((await publish('cookies', 'teste-2', `${CLEAN_TEXT}\n\nAlterado.`)).ok).toBe(true)

    const page = await legalPage('cookies')
    expect(page.current).toMatchObject({ version: 'teste-2', hasText: true })
    expect(page.shown).toMatchObject({ version: 'teste-2', body: `${CLEAN_TEXT}\n\nAlterado.` })
    expect(page.versions.map((v) => v.version)).toEqual(['teste-2', 'teste-1'])
    const old = await legalPage('cookies', 'teste-1')
    expect(old.shown).toMatchObject({ version: 'teste-1', body: CLEAN_TEXT, upcoming: false })
    expect(old.current?.version).toBe('teste-2')
    // An unknown ?versao= falls back to the version in force.
    expect((await legalPage('cookies', 'nao-existe')).shown?.version).toBe('teste-2')

    const { history, opened } = await legalAdminDocument(ADMIN_ID, 'cookies', 'teste-1')
    expect(history.map((v) => v.version)).toEqual(['teste-2', 'teste-1'])
    // Who published comes from audit_log; published_by is not readable by the app's roles.
    expect(history[0]!.publishedByEmail).toBeTruthy()
    expect(opened).toMatchObject({ version: 'teste-1', body: CLEAN_TEXT })
  })

  it('schedules a version for a later date without putting it in force, and never two at one instant', async () => {
    const at = new Date(Date.now() + 7 * 86_400_000)
    expect((await publish('content_rules', 'teste-futuro', CLEAN_TEXT, at)).ok).toBe(true)
    expect(await currentLegal('content_rules')).toBeNull()
    const page = await legalPage('content_rules')
    expect(page.shown).toBeNull()
    expect(page.versions).toEqual([expect.objectContaining({ version: 'teste-futuro', upcoming: true, hasText: true })])
    expect((await legalPage('content_rules', 'teste-futuro')).shown).toMatchObject({ upcoming: true, body: CLEAN_TEXT })
    expect((await legalOverview(ADMIN_ID)).find((r) => r.kind === 'content_rules')!.upcoming)
      .toMatchObject({ version: 'teste-futuro' })

    // A corrected version for the same day would tie with it: refused.
    expect(await publish('content_rules', 'teste-corrigida', `${CLEAN_TEXT}\n\nCorrigido.`, at))
      .toEqual({ ok: false, reason: 'same_instant' })
  })
})

describe('supplier registration', () => {
  const register = (accepts?: boolean, categoryId = SALOES) => createProvider(
    NEWCOMER, { name: 'Salão Legal 41b', categoryId, locationId: TALATONA },
    accepts === undefined ? undefined : { acceptsSupplierTerms: accepts },
  )
  const acceptances = () => asSystem(async (c) => (await c.query<{ version: string; context: string }>(
    `select d.version, a.context from legal_acceptances a join legal_documents d on d.id = a.document_id
      where a.profile_id = $1 and d.kind = 'supplier_terms'`, [NEWCOMER])).rows)

  it('records nothing while no Condições para Fornecedores are in force', async () => {
    expect(await legalInForce('supplier_terms')).toBeNull()
    expect((await register()).ok).toBe(true)
    expect(await acceptances()).toEqual([])
  })

  it('requires and records acceptance once a version is in force', async () => {
    expect((await publish('supplier_terms', 'teste-1')).ok).toBe(true)

    expect(await register(false)).toEqual({ ok: false, reason: 'terms_required' })
    // Refused before anything was written: no business, no promotion.
    const before = await asSystem(async (c) => ({
      providers: (await c.query(`select 1 from providers where owner_id = $1`, [NEWCOMER])).rowCount,
      role: (await c.query<{ role: string }>(`select role from profiles where id = $1`, [NEWCOMER])).rows[0]?.role,
    }))
    expect(before).toEqual({ providers: 0, role: 'client' })

    // A category that cannot be chosen rolls the acceptance back with the rest.
    expect(await register(true, '20000000-0000-0000-0000-00000000ffff'))
      .toEqual({ ok: false, reason: 'category_unavailable' })
    expect(await acceptances()).toEqual([])

    expect((await register(true)).ok).toBe(true)
    expect(await acceptances()).toEqual([{ version: 'teste-1', context: 'supplier_signup' }])
  })

  it('cannot be walked around by inserting the business directly', async () => {
    expect((await publish('supplier_terms', 'teste-1')).ok).toBe(true)
    await expect(asUser(NEWCOMER, (c) => c.query(
      `insert into providers (owner_id, supplier_type, slug, name, category_id, location_id)
       values ($1, 'venue', 'directo-41b', 'Directo 41b', $2, $3)`, [NEWCOMER, SALOES, TALATONA],
    ))).rejects.toMatchObject({ code: '23514', constraint: 'providers_supplier_terms_accepted' })
  })
})
