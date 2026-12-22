import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import {
  addResource, addService, createProvider, providerInput, recordDocument,
  removeService, serviceInput, submitForVerification, updateProvider, updateService,
} from '@/lib/onboarding'
import { signedUp } from './signup-fixtures'

/**
 * Slice 04 — a person with an account registers a business, describes it,
 * prices it, and submits paperwork. Everything runs as that person, so
 * RLS is doing the authorising throughout.
 */

const NEWCOMER = '30000000-0000-0000-0000-0000000000aa'
const OTHER = '30000000-0000-0000-0000-0000000000bb'
const SALOES = '20000000-0000-0000-0000-000000000010'   // venue category
const DJS = '20000000-0000-0000-0000-000000000020'      // service category
const EVENTOS = '20000000-0000-0000-0000-000000000001'  // the vertical: a heading
const TALATONA = '10000000-0000-0000-0000-000000000010'

const ids = async () =>
  asSystem(async (c) => {
    const { rows } = await c.query<{ id: string; owner_id: string; slug: string }>(
      `select id, owner_id, slug from providers where owner_id in ($1,$2)`, [NEWCOMER, OTHER],
    )
    return rows
  })

/**
 * Integration files share one database, so a file that leaves rows behind
 * breaks a different file's assertions — which is exactly what happened:
 * a stray supplier changed the role counts in provisioning.test.ts.
 * Clean before AND after.
 */
async function reset(): Promise<void> {
  await asSystem(async (c) => {
    await c.query(`delete from provider_documents where provider_id in
                     (select id from providers where owner_id in ($1,$2))`, [NEWCOMER, OTHER])
    await c.query(`delete from services where provider_id in
                     (select id from providers where owner_id in ($1,$2))`, [NEWCOMER, OTHER])
    await c.query(`delete from resources where provider_id in
                     (select id from providers where owner_id in ($1,$2))`, [NEWCOMER, OTHER])
    await c.query(`delete from providers where owner_id in ($1,$2)`, [NEWCOMER, OTHER])
    await c.query(`delete from profiles where id in ($1,$2)`, [NEWCOMER, OTHER])
    await c.query(`delete from auth.users where id in ($1,$2)`, [NEWCOMER, OTHER])
  })
}

beforeEach(async () => {
  await reset()
  await asSystem(async (c) => {
    await c.query(`insert into auth.users (id, email, email_confirmed_at)
             values ($1,'onboarding-a@teste.ao',now()), ($2,'onboarding-b@teste.ao',now())`,
      [NEWCOMER, OTHER])
    await signedUp(c, NEWCOMER)
    await signedUp(c, OTHER)
  })
})

afterAll(reset)

describe('registering a business', () => {
  it('creates the provider and promotes the account to supplier', async () => {
    const before = await asSystem(async (c) => {
      const { rows } = await c.query(`select role from profiles where id = $1`, [NEWCOMER])
      return rows[0]?.role
    })
    expect(before).toBe('client')

    const result = await createProvider(NEWCOMER, {
      name: 'Salão Boa Vista', categoryId: SALOES, locationId: TALATONA,
      description: 'Salão em Talatona.', phone: '+244 923 111 222',
    })
    expect(result.ok).toBe(true)

    const after = await asSystem(async (c) => {
      const { rows } = await c.query(`select role from profiles where id = $1`, [NEWCOMER])
      return rows[0]?.role
    })
    // Allowed only because they now own a business — and it grants no
    // access, since RLS keys off owns_provider().
    expect(after).toBe('provider')
  })

  it('takes supplier_type from the category, not from the form', async () => {
    await createProvider(NEWCOMER, { name: 'Salão A', categoryId: SALOES, locationId: TALATONA })
    await createProvider(OTHER, { name: 'DJ Kotas', categoryId: DJS, locationId: TALATONA })

    const types = await asSystem(async (c) => {
      const { rows } = await c.query<{ owner_id: string; supplier_type: string }>(
        `select owner_id, supplier_type from providers where owner_id in ($1,$2)`, [NEWCOMER, OTHER],
      )
      return Object.fromEntries(rows.map((r) => [r.owner_id, r.supplier_type]))
    })
    expect(types[NEWCOMER]).toBe('venue')
    expect(types[OTHER]).toBe('service')
  })

  it('gives a venue somewhere to be booked, because a booking requires one', async () => {
    const created = await createProvider(NEWCOMER, {
      name: 'Salão B', categoryId: SALOES, locationId: TALATONA,
    })
    if (!created.ok) throw new Error('create failed')

    const resources = await asSystem(async (c) => {
      const { rows } = await c.query(`select name from resources where provider_id = $1`,
        [created.providerId])
      return rows
    })
    expect(resources).toHaveLength(1)
  })

  it('does not create a resource for a service supplier', async () => {
    const created = await createProvider(OTHER, {
      name: 'DJ Xita', categoryId: DJS, locationId: TALATONA,
    })
    if (!created.ok) throw new Error('create failed')
    const resources = await asSystem(async (c) => {
      const { rows } = await c.query(`select 1 from resources where provider_id = $1`,
        [created.providerId])
      return rows
    })
    expect(resources).toHaveLength(0)
  })

  it('starts unpublished and unverified — nobody self-publishes', async () => {
    const created = await createProvider(NEWCOMER, {
      name: 'Salão C', categoryId: SALOES, locationId: TALATONA,
    })
    if (!created.ok) throw new Error('create failed')
    const row = await asSystem(async (c) => {
      const { rows } = await c.query(
        `select is_published, verification_status from providers where id = $1`,
        [created.providerId])
      return rows[0]
    })
    expect(row.is_published).toBe(false)
    expect(row.verification_status).toBe('unverified')
  })

  it('gives a colliding name a distinct slug rather than failing', async () => {
    const a = await createProvider(NEWCOMER, { name: 'Salão Repetido', categoryId: SALOES, locationId: TALATONA })
    const b = await createProvider(OTHER, { name: 'Salão Repetido', categoryId: SALOES, locationId: TALATONA })
    expect(a.ok && b.ok).toBe(true)
    if (a.ok && b.ok) expect(a.slug).not.toBe(b.slug)
  })
})

describe('one supplier cannot touch another', () => {
  it('refuses an edit to a business they do not own', async () => {
    const mine = await createProvider(NEWCOMER, {
      name: 'Meu Salão', categoryId: SALOES, locationId: TALATONA,
    })
    if (!mine.ok) throw new Error('create failed')

    const changed = await updateProvider(OTHER, mine.providerId, {
      name: 'Roubado', categoryId: SALOES, locationId: TALATONA,
    })
    expect(changed).toBe('not_found')

    const name = await asSystem(async (c) => {
      const { rows } = await c.query(`select name from providers where id = $1`, [mine.providerId])
      return rows[0]?.name
    })
    expect(name).toBe('Meu Salão')
  })

  it('keeps a listing in a category of its own mode (0047)', async () => {
    const mine = await createProvider(NEWCOMER, {
      name: 'Salão Fixo', categoryId: SALOES, locationId: TALATONA,
    })
    if (!mine.ok) throw new Error('create failed')

    // A venue moved into "DJs" would keep venue behaviour under a service label.
    expect(await updateProvider(NEWCOMER, mine.providerId, {
      name: 'Salão Fixo', categoryId: DJS, locationId: TALATONA,
    })).toBe('category_mode')
    expect(await updateProvider(NEWCOMER, mine.providerId, {
      name: 'Salão Fixo, renomeado', categoryId: SALOES, locationId: TALATONA,
    })).toBe('ok')

    // And the owner cannot flip the switch itself, whatever the app sends.
    const flipped = await asUser(NEWCOMER, (c) =>
      c.query(`update providers set supplier_type = 'service' where id = $1`, [mine.providerId]),
    ).then(() => 'flipped', (e: { code?: string }) => e.code)
    expect(flipped).toBe('42501')
  })

  it('names only an assignable category: never a heading such as Eventos (0049)', async () => {
    expect(await createProvider(NEWCOMER, {
      name: 'Tudo em Eventos', categoryId: EVENTOS, locationId: TALATONA,
    })).toEqual({ ok: false, reason: 'category_unavailable' })

    const mine = await createProvider(NEWCOMER, {
      name: 'Salão G', categoryId: SALOES, locationId: TALATONA,
    })
    if (!mine.ok) throw new Error('create failed')
    expect(await updateProvider(NEWCOMER, mine.providerId, {
      name: 'Salão G', categoryId: EVENTOS, locationId: TALATONA,
    })).toBe('category_unavailable')
    expect(await addService(NEWCOMER, mine.providerId,
      serviceInput.parse({ name: 'Tudo', categoryId: EVENTOS, priceMode: 'on_request' }),
    )).toBe('category_unavailable')
  })

  it('prices a service only in an offered unit (0050)', async () => {
    const mine = await createProvider(NEWCOMER, {
      name: 'Salão H', categoryId: SALOES, locationId: TALATONA,
    })
    if (!mine.ok) throw new Error('create failed')
    // m² is a row, but not switched on: the form does not offer it.
    expect(await addService(NEWCOMER, mine.providerId,
      serviceInput.parse({ name: 'Por área', categoryId: SALOES, priceMode: 'exact', price: '5.000', priceUnit: 'm2' }),
    )).toBe('unit_unavailable')
    // A slug that is not a row at all is refused the same way.
    expect(await addService(NEWCOMER, mine.providerId,
      serviceInput.parse({ name: 'Por galão', categoryId: SALOES, priceMode: 'exact', price: '5.000', priceUnit: 'galao' }),
    )).toBe('unit_unavailable')
    expect(await addService(NEWCOMER, mine.providerId,
      serviceInput.parse({ name: 'Por dia', categoryId: SALOES, priceMode: 'exact', price: '5.000', priceUnit: 'day' }),
    )).toBe('ok')
  })

  it('refuses a service added to someone else\'s business', async () => {
    const mine = await createProvider(NEWCOMER, {
      name: 'Salão D', categoryId: SALOES, locationId: TALATONA,
    })
    if (!mine.ok) throw new Error('create failed')

    await expect(
      addService(OTHER, mine.providerId, {
        name: 'Serviço intruso', categoryId: SALOES, priceMode: 'exact',
        price: 100n, priceUnit: 'event',
      } as never),
    ).rejects.toThrow()
  })
})

describe('prices', () => {
  it('accepts every mode in the spectrum', async () => {
    const created = await createProvider(NEWCOMER, {
      name: 'Salão E', categoryId: SALOES, locationId: TALATONA,
    })
    if (!created.ok) throw new Error('create failed')

    for (const input of [
      { name: 'Dia inteiro', priceMode: 'exact' as const, price: '180.000' },
      { name: 'Meio dia', priceMode: 'from' as const, price: '95.000' },
      { name: 'Casamento', priceMode: 'range' as const, price: '350.000', priceMax: '620.000' },
      { name: 'Personalizado', priceMode: 'on_request' as const },
    ]) {
      const parsed = serviceInput.parse({ ...input, categoryId: SALOES })
      await addService(NEWCOMER, created.providerId, parsed)
    }

    const services = await asSystem(async (c) => {
      const { rows } = await c.query<{ price_mode: string; price_minor: string | null }>(
        `select price_mode, price_minor from services where provider_id = $1 order by name`,
        [created.providerId])
      return rows
    })
    expect(services).toHaveLength(4)
    // 180.000 Kz stored as cêntimos, exactly.
    const exact = services.find((s) => s.price_mode === 'exact')
    expect(exact?.price_minor).toBe('18000000')
  })

  it('rejects a range whose maximum is below its minimum, with a field error', () => {
    const result = serviceInput.safeParse({
      name: 'Errado', categoryId: SALOES, priceMode: 'range',
      price: '600.000', priceMax: '300.000',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['priceMax'])
    }
  })

  it('rejects a missing price on a mode that needs one', () => {
    const result = serviceInput.safeParse({
      name: 'Sem preço', categoryId: SALOES, priceMode: 'exact',
    })
    expect(result.success).toBe(false)
  })

  it('rejects a price on "sob consulta"', () => {
    const result = serviceInput.safeParse({
      name: 'Contraditório', categoryId: SALOES, priceMode: 'on_request', price: '100.000',
    })
    expect(result.success).toBe(false)
  })
})

describe('verification (§25)', () => {
  it('will not submit a business with no paperwork', async () => {
    const created = await createProvider(NEWCOMER, {
      name: 'Salão F', categoryId: SALOES, locationId: TALATONA,
    })
    if (!created.ok) throw new Error('create failed')
    expect(await submitForVerification(NEWCOMER, created.providerId)).toBe('no_documents')
  })

  it('moves to pending once paperwork is attached', async () => {
    const created = await createProvider(NEWCOMER, {
      name: 'Salão G', categoryId: SALOES, locationId: TALATONA,
    })
    if (!created.ok) throw new Error('create failed')

    await recordDocument(NEWCOMER, created.providerId, {
      kind: 'identity', externalId: `${created.providerId}/bi.pdf`,
      filename: 'bi.pdf', contentType: 'application/pdf', byteSize: 1024,
    })
    expect(await submitForVerification(NEWCOMER, created.providerId)).toBe('submitted')

    const status = await asSystem(async (c) => {
      const { rows } = await c.query(`select verification_status from providers where id = $1`,
        [created.providerId])
      return rows[0]?.verification_status
    })
    expect(status).toBe('pending')
  })

  it('cannot mark its own paperwork accepted', async () => {
    const created = await createProvider(NEWCOMER, {
      name: 'Salão H', categoryId: SALOES, locationId: TALATONA,
    })
    if (!created.ok) throw new Error('create failed')
    await recordDocument(NEWCOMER, created.providerId, {
      kind: 'nif', externalId: `${created.providerId}/nif.pdf`,
    })

    // RLS filters, it does not raise: with no UPDATE policy matching a
    // non-admin, the statement succeeds and touches zero rows. Asserting
    // a throw here would have passed for the wrong reason on a schema
    // that had no policy at all.
    const changed = await asUser(NEWCOMER, async (c) => {
      const result = await c.query(
        `update provider_documents set status = 'accepted' where provider_id = $1`,
        [created.providerId])
      return result.rowCount ?? 0
    })
    expect(changed).toBe(0)

    const status = await asSystem(async (c) => {
      const { rows } = await c.query(
        `select status from provider_documents where provider_id = $1`, [created.providerId])
      return rows[0]?.status
    })
    expect(status).toBe('submitted')
  })

  it('keeps another supplier out of the paperwork entirely', async () => {
    const created = await createProvider(NEWCOMER, {
      name: 'Salão I', categoryId: SALOES, locationId: TALATONA,
    })
    if (!created.ok) throw new Error('create failed')
    await recordDocument(NEWCOMER, created.providerId, {
      kind: 'identity', externalId: `${created.providerId}/bi.pdf`,
    })

    const seen = await asUser(OTHER, async (c) => {
      const { rows } = await c.query(`select id from provider_documents`)
      return rows.length
    })
    expect(seen).toBe(0)
  })
})

describe('resources', () => {
  it('adds a second bookable space with its own capacity', async () => {
    const created = await createProvider(NEWCOMER, {
      name: 'Quinta J', categoryId: SALOES, locationId: TALATONA,
    })
    if (!created.ok) throw new Error('create failed')

    await addResource(NEWCOMER, created.providerId, { name: 'Jardim', capacity: 400 })
    const rows = await asSystem(async (c) => {
      const { rows } = await c.query<{ name: string; capacity: number | null }>(
        `select name, capacity from resources where provider_id = $1 order by name`,
        [created.providerId])
      return rows
    })
    expect(rows.map((r) => r.name)).toEqual(['Espaço principal', 'Jardim'])
    expect(rows.find((r) => r.name === 'Jardim')?.capacity).toBe(400)
  })
})

describe('editing a service in place (slice 29)', () => {
  async function withService() {
    const created = await createProvider(NEWCOMER, { name: 'Salão Edição', categoryId: SALOES, locationId: TALATONA })
    if (!created.ok) throw new Error('create failed')
    await addService(NEWCOMER, created.providerId,
      serviceInput.parse({ name: 'Dia inteiro', categoryId: SALOES, priceMode: 'exact', price: '180.000' }))
    const serviceId = await asSystem(async (c) => {
      const { rows } = await c.query<{ id: string }>(`select id from services where provider_id = $1`, [created.providerId])
      return rows[0]!.id
    })
    return { providerId: created.providerId, serviceId }
  }
  const row = (id: string) => asSystem(async (c) => {
    const { rows } = await c.query(`select * from services where id = $1`, [id])
    return rows[0]
  })

  it('changes price, mode, unit and description without creating a new service', async () => {
    const { providerId, serviceId } = await withService()
    const ok = await updateService(NEWCOMER, providerId, serviceId, serviceInput.parse({
      name: 'Dia inteiro (sábado)', categoryId: SALOES, priceMode: 'range',
      price: '200.000', priceMax: '250.000,50', priceUnit: 'day',
      description: 'Inclui mesas, cadeiras e limpeza.',
    }))
    expect(ok).toBe(true)
    const r = await row(serviceId)
    expect(r.name).toBe('Dia inteiro (sábado)')
    expect(r.price_mode).toBe('range')
    expect(r.price_minor).toBe('20000000')
    expect(r.price_max_minor).toBe('25000050')
    expect(r.price_unit).toBe('day')
    expect(r.description).toBe('Inclui mesas, cadeiras e limpeza.')
    const count = await asSystem(async (c) =>
      (await c.query(`select count(*)::int as n from services where provider_id = $1`, [providerId])).rows[0].n)
    expect(count).toBe(1)
  })

  it('clears the price when switched to sob consulta', async () => {
    const { providerId, serviceId } = await withService()
    await updateService(NEWCOMER, providerId, serviceId,
      serviceInput.parse({ name: 'Dia inteiro', categoryId: SALOES, priceMode: 'on_request' }))
    const r = await row(serviceId)
    expect(r.price_mode).toBe('on_request')
    expect(r.price_minor).toBeNull()
  })

  it('does nothing to another supplier\'s service, or to one posted under the wrong business', async () => {
    const { providerId, serviceId } = await withService()
    const input = serviceInput.parse({ name: 'Roubado', categoryId: SALOES, priceMode: 'exact', price: '1' })
    expect(await updateService(OTHER, providerId, serviceId, input)).toBe(false)
    const other = await createProvider(OTHER, { name: 'Salão Vizinho', categoryId: SALOES, locationId: TALATONA })
    if (!other.ok) throw new Error('create failed')
    expect(await updateService(OTHER, other.providerId, serviceId, input)).toBe(false)
    expect((await row(serviceId)).name).toBe('Dia inteiro')
  })

  it('does not edit a service that was removed', async () => {
    const { providerId, serviceId } = await withService()
    await removeService(NEWCOMER, serviceId)
    expect(await updateService(NEWCOMER, providerId, serviceId,
      serviceInput.parse({ name: 'Voltou', categoryId: SALOES, priceMode: 'on_request' }))).toBe(false)
  })
})

describe('the website field', () => {
  const base = { name: 'Salão Teste', categoryId: SALOES, locationId: TALATONA }
  it('accepts http(s) and an empty value', () => {
    expect(providerInput.safeParse({ ...base, website: 'https://salao.ao' }).success).toBe(true)
    expect(providerInput.safeParse({ ...base, website: '' }).success).toBe(true)
  })
  it('refuses a javascript: or data: link, which url() alone would accept', () => {
    expect(providerInput.safeParse({ ...base, website: 'javascript:alert(1)' }).success).toBe(false)
    expect(providerInput.safeParse({ ...base, website: 'data:text/html,x' }).success).toBe(false)
  })
})
