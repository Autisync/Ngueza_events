import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import { decideDocument, verificationQueue } from '@/lib/admin'
import {
  addRequirement, createKind, endGrace, listKinds, listRequirements, previewRequirement,
  refreshExpiredDocuments, removeRequirement, ruleSummary, setKindActive, updateKind,
} from '@/lib/document-requirements'
import { ownedProvider } from '@/lib/painel'
import { documentKinds, providerChecklist, requiredKinds } from '@/lib/documents'
import { getProvider } from '@/lib/provider'
import { search } from '@/lib/search'

/**
 * Slice 54a — «Verificado» means every required document is accepted.
 * Every call runs as the person it is for: the administrator managing
 * requirements, the owner reading their checklist, a visitor searching.
 * The demo seed has Salão Horizonte with every venue paper accepted and
 * Centro Kianda verified with only the general two (listed, no badge).
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const CLIENT = '40000000-0000-0000-0000-000000000090'
const HORIZONTE_OWNER = '40000000-0000-0000-0000-000000000001'
const KIANDA_OWNER = '40000000-0000-0000-0000-000000000005'
const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const KIANDA = '50000000-0000-0000-0000-000000000005'
const EVENTOS = '20000000-0000-0000-0000-000000000001'
const NEW_KIND = 't_54a_alvara'

const badgeOf = async (id: string) => asSystem(async (c) => (await c.query<{
  verified_badge: boolean; documents_complete: boolean; documents_grace: boolean; verification_status: string
}>(`select verified_badge, documents_complete, documents_grace, verification_status from providers where id = $1`, [id])).rows[0]!)

/** Puts the seeded state back: no extra requirement, no test kind, no grace,
 *  no expiry on Horizonte's papers. */
async function restore() {
  await asSystem(async (c) => {
    await c.query(`delete from document_requirements where category_id is not null or kind = 'proof_of_address'`)
    await c.query(`delete from document_kinds where slug = $1`, [NEW_KIND])
    await c.query(`update providers set documents_grace = false where documents_grace`)
    await c.query(`update provider_documents set valid_until = null where provider_id = $1 and valid_until is not null`, [HORIZONTE])
  })
}
afterEach(restore)
afterAll(restore)

describe('the seeded state', () => {
  it('is today\'s checklist: the badge for complete venues, none for Centro Kianda', async () => {
    const rows = await listRequirements(ADMIN)
    expect(rows.map((r) => `${r.kind}:${r.supplierType ?? '*'}:${r.categoryId ?? '*'}`).sort())
      .toEqual(['commercial_registration:venue:*', 'identity:*:*', 'nif:*:*', 'space_rights:venue:*'])
    expect(rows.every((r) => r.reach >= 6)).toBe(true)
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: true, documents_complete: true })
    expect(await badgeOf(KIANDA)).toMatchObject({ verified_badge: false, verification_status: 'verified' })
  })

  it('shows visitors the badge only where it is earned, and still lists Centro Kianda', async () => {
    const { hits } = await search({})
    const horizonte = hits.find((h) => h.id === HORIZONTE)!
    const kianda = hits.find((h) => h.id === KIANDA)!
    expect(horizonte.verifiedBadge).toBe(true)
    expect(kianda.verifiedBadge).toBe(false)
    expect((await getProvider('salao-horizonte-talatona'))!.verifiedAt).not.toBeNull()
    expect((await getProvider('centro-kianda-conferencias'))!.verifiedAt).toBeNull()
  })

  it('tells the owner exactly what is missing', async () => {
    const items = await providerChecklist(KIANDA_OWNER, KIANDA)
    expect(items!.filter((i) => i.required && i.state !== 'accepted').map((i) => i.kind.slug))
      .toEqual(['commercial_registration', 'space_rights'])
    // Nobody else reads it.
    expect(await providerChecklist(CLIENT, KIANDA)).toBeNull()
    expect(await requiredKinds(CLIENT, KIANDA)).toEqual([])
  })

  it('gives the owner its document flags, and no other signed-in user', async () => {
    expect(await ownedProvider(KIANDA_OWNER, KIANDA))
      .toMatchObject({ documentsComplete: false, documentsGrace: false })
    expect(await ownedProvider(HORIZONTE_OWNER, HORIZONTE))
      .toMatchObject({ documentsComplete: true, documentsGrace: false })
    // A client cannot tell which badge-holders lack papers or keep the badge on grace.
    await expect(asUser(CLIENT, (c) => c.query(`select documents_complete from providers limit 1`)))
      .rejects.toMatchObject({ code: '42501' })
    await expect(asUser(CLIENT, (c) => c.query(`select documents_grace from providers limit 1`)))
      .rejects.toMatchObject({ code: '42501' })
    expect((await asUser(CLIENT, (c) => c.query(
      `select * from provider_document_flags($1)`, [KIANDA]))).rowCount).toBe(0)
    expect((await asUser(HORIZONTE_OWNER, (c) => c.query(
      `select * from provider_document_flags($1)`, [KIANDA]))).rowCount).toBe(0)
  })
})

describe('an administrator manages requirements', () => {
  it('adds one for a category: everyone beneath it owes it, the badge waits for it, the listing stays', async () => {
    expect(await addRequirement(ADMIN, { kind: 'proof_of_address', categoryId: EVENTOS, supplierType: null })).toBe('ok')
    expect((await requiredKinds(HORIZONTE_OWNER, HORIZONTE)).sort())
      .toEqual(['commercial_registration', 'identity', 'nif', 'proof_of_address', 'space_rights'])
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: false, verification_status: 'verified' })
    const items = await providerChecklist(HORIZONTE_OWNER, HORIZONTE)
    expect(items!.find((i) => i.kind.slug === 'proof_of_address')).toMatchObject({ required: true, state: 'missing' })
    expect((await search({})).hits.find((h) => h.id === HORIZONTE)).toMatchObject({ verifiedBadge: false })

    const queue = await verificationQueue(ADMIN, 'sem_selo')
    expect(queue.map((q) => q.id)).toEqual(expect.arrayContaining([HORIZONTE, KIANDA]))
    expect((await ruleSummary(ADMIN)).withoutBadge).toBeGreaterThanOrEqual(2)

    const row = (await listRequirements(ADMIN)).find((r) => r.kind === 'proof_of_address')!
    expect(row).toMatchObject({ categoryId: EVENTOS, categoryName: expect.any(String) })
    expect(row.reach).toBeGreaterThanOrEqual(6)

    expect(await removeRequirement(ADMIN, row.id)).toBe(true)
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: true })
  })

  it('is shown, before saving, whom a requirement reaches and who would lose the badge', async () => {
    const input = { kind: 'proof_of_address', categoryId: EVENTOS, supplierType: null }
    const preview = await previewRequirement(ADMIN, input)
    expect(preview.reach).toBe(await asSystem(async (c) => (await c.query<{ n: number }>(
      `select cardinality(document_requirement_reach($1, null)) as n`, [EVENTOS])).rows[0]!.n))
    expect(preview.reach).toBeGreaterThanOrEqual(6)
    const badges = async () => asSystem(async (c) => (await c.query<{ n: number }>(
      `select count(*)::int as n from providers where verified_badge`)).rows[0]!.n)
    const before = await badges()
    expect(preview.losing).toBeGreaterThanOrEqual(1)
    expect(await addRequirement(ADMIN, input)).toBe('ok')
    // The number shown is the number the save took.
    expect(before - (await badges())).toBe(preview.losing)
    // Nothing for anyone else.
    expect(await previewRequirement(HORIZONTE_OWNER, input)).toEqual({ reach: 0, losing: 0 })
  })

  it('cannot change a requirement in place: every change is an add or a remove, both audited', async () => {
    const id = (await listRequirements(ADMIN)).find((r) => r.kind === 'identity')!.id
    await expect(asUser(ADMIN, (c) => c.query(
      `update document_requirements set supplier_type = 'venue' where id = $1`, [id])))
      .rejects.toMatchObject({ code: '42501' })
  })

  it('refuses a scope twice, and a kind or category that does not exist', async () => {
    expect(await addRequirement(ADMIN, { kind: 'identity', categoryId: null, supplierType: null })).toBe('duplicate')
    expect(await addRequirement(ADMIN, { kind: 'carta_de_conducao', categoryId: null, supplierType: null })).toBe('unknown')
    expect(await addRequirement(ADMIN, {
      kind: 'other', categoryId: '00000000-0000-0000-0000-00000000dead', supplierType: null,
    })).toBe('unknown')
  })

  it('is refused to anyone else', async () => {
    await expect(addRequirement(CLIENT, { kind: 'other', categoryId: null, supplierType: null }))
      .rejects.toMatchObject({ code: '42501' })
    const id = (await listRequirements(ADMIN)).find((r) => r.kind === 'identity')!.id
    expect(await removeRequirement(HORIZONTE_OWNER, id)).toBe(false)
    expect((await listRequirements(ADMIN)).some((r) => r.id === id)).toBe(true)
    await expect(createKind(CLIENT, { slug: NEW_KIND, name: 'Alvará', hint: null, sortOrder: 70 }))
      .rejects.toMatchObject({ code: '42501' })
  })

  it('creates, edits and retires a document kind', async () => {
    expect(await createKind(ADMIN, { slug: 'identity', name: 'Outra', hint: null, sortOrder: 1 })).toBe('slug_taken')
    expect(await createKind(ADMIN, { slug: NEW_KIND, name: 'Alvará', hint: null, sortOrder: 70 })).toBe('ok')
    await updateKind(ADMIN, NEW_KIND, { name: 'Alvará comercial', hint: 'Emitido pela administração municipal.', sortOrder: 65 })
    expect((await listKinds(ADMIN)).find((k) => k.slug === NEW_KIND))
      .toMatchObject({ name: 'Alvará comercial', isActive: true, requirements: 0, documents: 0 })
    // A new kind is asked of nobody until asked for.
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: true })

    expect(await addRequirement(ADMIN, { kind: NEW_KIND, categoryId: null, supplierType: 'venue' })).toBe('ok')
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: false })
    // Retiring it takes it out of the upload form and out of every requirement.
    await setKindActive(ADMIN, NEW_KIND, false)
    expect((await documentKinds()).some((k) => k.slug === NEW_KIND)).toBe(false)
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: true })
    expect((await listRequirements(ADMIN)).find((r) => r.kind === NEW_KIND)).toMatchObject({ kindActive: false })
  })
})

describe('papers that stop being valid', () => {
  const identityOf = (id: string) => asSystem(async (c) => (await c.query<{ id: string }>(
    `select id from provider_documents where provider_id = $1 and kind = 'identity'`, [id])).rows[0]!.id)

  it('an administrator records the last valid day; once past, the badge goes', async () => {
    const doc = await identityOf(HORIZONTE)
    await decideDocument(ADMIN, doc, 'accepted', undefined, '2099-12-31')
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: true })
    const items = await providerChecklist(HORIZONTE_OWNER, HORIZONTE)
    expect(items!.find((i) => i.kind.slug === 'identity')).toMatchObject({ state: 'accepted', validUntil: '2099-12-31' })

    await decideDocument(ADMIN, doc, 'accepted', undefined, '2020-01-31')
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: false, documents_complete: false })
    expect((await providerChecklist(HORIZONTE_OWNER, HORIZONTE))!.find((i) => i.kind.slug === 'identity'))
      .toMatchObject({ state: 'expired' })

    // A rejection never keeps an expiry.
    await decideDocument(ADMIN, doc, 'rejected', 'Ilegível', '2099-12-31')
    expect(await asSystem(async (c) => (await c.query(
      `select valid_until from provider_documents where id = $1`, [doc])).rows[0]!.valid_until)).toBeNull()
    await decideDocument(ADMIN, doc, 'accepted')
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: true })
  })

  it('the scheduled job takes the badge from a parceiro whose paper expired overnight', async () => {
    const doc = await identityOf(HORIZONTE)
    await decideDocument(ADMIN, doc, 'accepted', undefined, '2020-01-31')
    // As the row stood yesterday, before its last day passed.
    await asSystem((c) => c.query(`update providers set documents_complete = true where id = $1`, [HORIZONTE]))
    expect(await refreshExpiredDocuments()).toBe(1)
    expect(await badgeOf(HORIZONTE)).toMatchObject({ verified_badge: false })
    expect(await refreshExpiredDocuments()).toBe(0)
  })
})

describe('parceiros verified before the rule', () => {
  it('keep the badge under grace until an administrator applies the rule', async () => {
    // As 0068 leaves a parceiro verified without every paper.
    await asSystem((c) => c.query(`update providers set documents_grace = true where id = $1`, [KIANDA]))
    expect(await badgeOf(KIANDA)).toMatchObject({ verified_badge: true })
    expect((await search({})).hits.find((h) => h.id === KIANDA)).toMatchObject({ verifiedBadge: true })
    expect((await ruleSummary(ADMIN)).grace).toBe(1)
    expect((await verificationQueue(ADMIN, 'tolerancia')).map((q) => q.id)).toEqual([KIANDA])

    // The owner cannot end (or touch) their own grace; a stranger matches nothing.
    await expect(endGrace(KIANDA_OWNER, KIANDA)).rejects.toMatchObject({ code: '42501' })
    expect(await endGrace(CLIENT, KIANDA)).toBe(0)

    expect(await endGrace(ADMIN)).toBe(1)
    expect(await badgeOf(KIANDA)).toMatchObject({ verified_badge: false, verification_status: 'verified' })
    expect((await search({})).hits.some((h) => h.id === KIANDA)).toBe(true)
    const audit = await asSystem(async (c) => (await c.query(
      `select actor_id, before, after from audit_log where target_type = 'provider' and target_id = $1
        order by created_at desc limit 1`, [KIANDA])).rows[0])
    expect(audit).toMatchObject({ actor_id: ADMIN, before: { documents_grace: true }, after: { documents_grace: false } })
  })
})
