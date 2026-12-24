import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asUser, INSUFFICIENT_PRIVILEGE } from '@/lib/db'
import {
  decideDocument, providerForReview, rejectProvider, verificationQueue, verifyProvider,
} from '@/lib/admin'
import { consoleSearch } from '@/lib/console'
import { createProvider, recordDocument, setServiceAreas, submitForVerification } from '@/lib/onboarding'
import { ownedProviders, ownsProvider } from '@/lib/painel'
import { acceptRequiredDocuments } from './document-fixtures'
import { signedUp } from './signup-fixtures'

/**
 * Slice 55b — a supplier's private fields (0057, 0058).
 *
 * owner_id, email, social, verified_by and rejection_reason are no longer
 * columns a signed-in user reads. Every path below runs as the person it
 * runs for in the app (asUser), never as the service role: the painel and
 * uploads as the owner, the review page, queue and console as an
 * administrator, who is `authenticated` too.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const HORIZONTE_OWNER = '40000000-0000-0000-0000-000000000001'
const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const JOAO = '40000000-0000-0000-0000-000000000091'
const SUPPLIER = '30000000-0000-0000-0000-0000000000d5'
const SALOES = '20000000-0000-0000-0000-000000000010'
const TALATONA = '10000000-0000-0000-0000-000000000010'

async function reset() {
  await asSystem(async (c) => {
    const mine = `(select id from providers where owner_id = $1)`
    await c.query(`delete from provider_service_areas where provider_id in ${mine}`, [SUPPLIER])
    await c.query(`delete from provider_documents where provider_id in ${mine}`, [SUPPLIER])
    await c.query(`delete from resources where provider_id in ${mine}`, [SUPPLIER])
    await c.query(`delete from providers where owner_id = $1`, [SUPPLIER])
    await c.query(`delete from profiles where id = $1`, [SUPPLIER])
    await c.query(`delete from auth.users where id = $1`, [SUPPLIER])
    await c.query(`update providers set email = null where id = $1`, [HORIZONTE])
  })
}

/** Registered, paperwork sent, rejected by an administrator. Unpublished. */
async function aRejectedSupplier(): Promise<string> {
  await asSystem(async (c) => {
    await c.query(`insert into auth.users (id, email, email_confirmed_at)
             values ($1, 'privado-55b@teste.ao', now())`, [SUPPLIER])
    await signedUp(c, SUPPLIER)
  })
  const created = await createProvider(SUPPLIER, {
    name: 'Salão Privado 55b', categoryId: SALOES, locationId: TALATONA,
  })
  if (!created.ok) throw new Error('create failed')
  await recordDocument(SUPPLIER, created.providerId, {
    kind: 'identity', externalId: `${created.providerId}/bi.pdf`, filename: 'bi.pdf',
  })
  await submitForVerification(SUPPLIER, created.providerId)
  await rejectProvider(ADMIN, created.providerId, 'Documento ilegível')
  return created.providerId
}

beforeEach(reset)
afterAll(reset)

describe('the columns themselves', () => {
  it('are refused to a signed-in client and to an administrator alike', async () => {
    for (const who of [JOAO, ADMIN, HORIZONTE_OWNER]) {
      for (const column of ['owner_id', 'email', 'social', 'verified_by', 'rejection_reason']) {
        await expect(asUser(who, (c) => c.query(`select ${column} from providers where id = $1`, [HORIZONTE])))
          .rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE })
      }
    }
  })
})

describe('the painel (ownedProviders)', () => {
  it('lists exactly the owner\'s suppliers, unpublished and rejected ones included, with the reason', async () => {
    const id = await aRejectedSupplier()
    const mine = await ownedProviders(SUPPLIER)
    expect(mine.map((p) => p.id)).toEqual([id])
    expect(mine[0]).toMatchObject({
      verificationStatus: 'rejected', isPublished: false, rejectionReason: 'Documento ilegível',
    })
  })

  it('does not hand anyone every published supplier', async () => {
    expect(await ownedProviders(JOAO)).toEqual([])
    const owned = await asSystem(async (c) =>
      (await c.query<{ id: string }>(`select id from providers where owner_id = $1 order by id`, [HORIZONTE_OWNER])).rows.map((r) => r.id))
    expect((await ownedProviders(HORIZONTE_OWNER)).map((p) => p.id).sort()).toEqual(owned)
    expect(owned).toContain(HORIZONTE)
  })

  it('lets the owner resubmit after a rejection, which clears the reason', async () => {
    const id = await aRejectedSupplier()
    await recordDocument(SUPPLIER, id, { kind: 'identity', externalId: `${id}/bi-2.pdf`, filename: 'bi-2.pdf' })
    expect(await submitForVerification(SUPPLIER, id)).toBe('submitted')
    expect((await ownedProviders(SUPPLIER))[0]).toMatchObject({ verificationStatus: 'pending', rejectionReason: null })
  })
})

describe('ownership checks (upload routes, service areas)', () => {
  it('recognises the owner, and no one else: not a client, not an administrator', async () => {
    const id = await aRejectedSupplier()
    expect(await ownsProvider(SUPPLIER, id)).toBe(true)
    expect(await ownsProvider(JOAO, id)).toBe(false)
    expect(await ownsProvider(ADMIN, id)).toBe(false)
    expect(await ownsProvider(SUPPLIER, HORIZONTE)).toBe(false)
  })

  it('saves the owner\'s service areas and ignores anyone else\'s attempt', async () => {
    const id = await aRejectedSupplier()
    const areas = async () => asSystem(async (c) =>
      (await c.query(`select location_id from provider_service_areas where provider_id = $1`, [id])).rows.length)
    await setServiceAreas(JOAO, id, [TALATONA])
    expect(await areas()).toBe(0)
    await setServiceAreas(SUPPLIER, id, [TALATONA])
    expect(await areas()).toBe(1)
  })
})

describe('the administrator', () => {
  it('reads the owner and the rejection reason on the review page', async () => {
    const id = await aRejectedSupplier()
    const p = await providerForReview(ADMIN, id)
    expect(p).toMatchObject({
      ownerId: SUPPLIER, ownerEmail: 'privado-55b@teste.ao', rejectionReason: 'Documento ilegível',
    })
  })

  it('sees the owner\'s email in the queue', async () => {
    const id = await aRejectedSupplier()
    const item = (await verificationQueue(ADMIN, 'rejected')).find((q) => q.id === id)
    expect(item?.ownerEmail).toBe('privado-55b@teste.ao')
  })

  it('finds a supplier by its contact email in the console', async () => {
    await asSystem((c) => c.query(`update providers set email = 'reservas@horizonte.ao' where id = $1`, [HORIZONTE]))
    expect((await consoleSearch(ADMIN, 'reservas@horizonte')).providers.map((p) => p.id)).toContain(HORIZONTE)
  })

  it('does not find a supplier by email for someone who is not an administrator', async () => {
    await asSystem((c) => c.query(`update providers set email = 'reservas@horizonte.ao' where id = $1`, [HORIZONTE]))
    expect((await consoleSearch(JOAO, 'reservas@horizonte')).providers).toEqual([])
  })

  it('verifies a supplier, recording who did', async () => {
    const id = await aRejectedSupplier()
    await recordDocument(SUPPLIER, id, { kind: 'identity', externalId: `${id}/bi-2.pdf`, filename: 'bi-2.pdf' })
    await submitForVerification(SUPPLIER, id)
    const doc = await asSystem(async (c) =>
      (await c.query<{ id: string }>(`select id from provider_documents where provider_id = $1 and status = 'submitted' limit 1`, [id])).rows[0]!.id)
    await decideDocument(ADMIN, doc, 'accepted')
    // And the rest of what it owes (0068).
    await acceptRequiredDocuments(ADMIN, id)
    await verifyProvider(ADMIN, id)
    const row = await asSystem(async (c) =>
      (await c.query(`select verification_status, verified_by from providers where id = $1`, [id])).rows[0])
    expect(row).toMatchObject({ verification_status: 'verified', verified_by: ADMIN })
  })
})
