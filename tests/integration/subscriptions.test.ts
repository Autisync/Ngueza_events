import { Client } from 'pg'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import { luandaDay, subscriptionLine } from '@/lib/subscription-labels'
import {
  adminSubscription, assignPlan, createPlan, launchDay, listPlans, setLaunchDay, setPlanActive,
  subscriptionPage, subscriptionState, updatePlan,
} from '@/lib/subscriptions'

/**
 * Slice 72 — parceiro subscriptions and the launch free period (0070),
 * through lib/ as the person each call runs for: the parceiro reads its
 * own line, a client reads nothing, an administrator sets launch day,
 * manages plans and sees every business. Nothing here charges anyone.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const JOAO = '40000000-0000-0000-0000-000000000091'      // a client
const DONO = '40000000-0000-0000-0000-000000000001'      // owns Salão Horizonte
const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const PALMEIRAS = '50000000-0000-0000-0000-000000000002'

/** The table owner, as migrations are. Launch day can never be cleared by
 *  a session role (that is the point); between tests it is, with the
 *  triggers off, so every test starts before launch. */
async function asOwner<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: process.env.DATABASE_URL })
  await c.connect()
  try { return await fn(c) } finally { await c.end() }
}

async function reset(): Promise<void> {
  await asOwner(async (c) => {
    await c.query('begin')
    await c.query(`set local session_replication_role = replica`)
    await c.query(`delete from provider_subscriptions`)
    await c.query(`delete from subscription_plans`)
    await c.query(`update platform_settings set launch_on = null, launch_change_reason = null`)
    await c.query('commit')
  })
}

/** Three months from the day the business's owner account registered its
 *  first business, in Luanda, as the database counts it. */
async function ownFreeLastDay(providerId: string): Promise<string> {
  return asSystem(async (c) => (await c.query<{ d: string }>(
    `select (((min(o.created_at) at time zone 'Africa/Luanda')::date + interval '3 months')::date)::text as d
       from providers p join providers o on o.owner_id = p.owner_id where p.id = $1`, [providerId])).rows[0]!.d)
}

const SECOND = '50000000-0000-0000-0000-0000000072b2'

/** A second business for Horizonte's owner, registered `days` after
 *  Horizonte, written as the table owner (triggers off: the terms and
 *  registration guards are a session's, not a fixture's). */
async function openSecondBusiness(days: number): Promise<void> {
  await asOwner(async (c) => {
    await c.query('begin')
    await c.query(`set local session_replication_role = replica`)
    await c.query(
      `insert into providers (id, owner_id, supplier_type, slug, name, category_id, location_id, created_at)
       select $1, owner_id, 'service', 't-slice72-second', 'Segundo negócio', category_id, location_id,
              created_at + make_interval(days => $3)
         from providers where id = $2`, [SECOND, HORIZONTE, days])
    await c.query('commit')
  })
}

async function closeSecondBusiness(): Promise<void> {
  await asOwner(async (c) => {
    await c.query('begin')
    await c.query(`set local session_replication_role = replica`)
    await c.query(`delete from provider_subscriptions where provider_id = $1`, [SECOND])
    await c.query(`delete from providers where id = $1`, [SECOND])
    await c.query('commit')
  })
}

beforeEach(reset)
afterAll(reset)

describe('before launch day is set', () => {
  it('the parceiro reads that the free period starts at launch', async () => {
    const state = await subscriptionState(DONO, HORIZONTE)
    expect(state).toMatchObject({ status: 'free_period', launchOn: null, freeLastDay: null, planName: null })
    expect(subscriptionLine(state!)).toBe('Período gratuito começa no lançamento')
  })

  it('a client and another parceiro read nothing about the business', async () => {
    expect(await subscriptionState(JOAO, HORIZONTE)).toBeNull()
    expect(await subscriptionState(DONO, PALMEIRAS)).toBeNull()
  })

  it('only an administrator reads the setting', async () => {
    expect(await launchDay(ADMIN)).toEqual({ launchOn: null, lastReason: null })
    expect(await launchDay(JOAO)).toBeNull()
    expect(await launchDay(DONO)).toBeNull()
  })
})

describe('registration, which the free period counts from', () => {
  it('a parceiro cannot move its own to push its free period out, nor can an administrator\'s session', async () => {
    await setLaunchDay(ADMIN, { expected: null, day: '2026-01-01', reason: null })
    const before = await subscriptionState(DONO, HORIZONTE)
    for (const who of [DONO, ADMIN]) {
      await expect(asUser(who, (c) => c.query(
        `update providers set created_at = '2099-01-01T00:00:00Z' where id = $1`, [HORIZONTE])))
        .rejects.toThrow(/registration date/)
    }
    expect(await subscriptionState(DONO, HORIZONTE)).toEqual(before)
    expect(before!.freeLastDay).toBe(await ownFreeLastDay(HORIZONTE))
  })
})

describe('one free period per account (owner decision, 24 December 2026)', () => {
  afterEach(closeSecondBusiness)

  it('a second business opened later shares its owner\'s free period, before and after launch day', async () => {
    await openSecondBusiness(120)
    const unset = await subscriptionState(DONO, SECOND)
    expect(unset).toMatchObject({ status: 'free_period', launchOn: null, freeLastDay: null })

    // Launch day before both: three months from the first business, not
    // from the second's own registration four months later.
    await setLaunchDay(ADMIN, { expected: null, day: '2026-01-01', reason: null })
    const first = await subscriptionState(DONO, HORIZONTE)
    const second = await subscriptionState(DONO, SECOND)
    expect(second!.freeLastDay).toBe(first!.freeLastDay)
    expect(second!.freeLastDay).toBe(await ownFreeLastDay(HORIZONTE))
    expect(second!.parceiroSince).toBe(first!.parceiroSince)
    expect(subscriptionLine(second!)).toBe(subscriptionLine(first!))
  })

  it('the plan stays per business, and the team sees one end day for the account', async () => {
    await openSecondBusiness(30)
    await setLaunchDay(ADMIN, { expected: null, day: '2037-01-15', reason: null })
    await createPlan(ADMIN, { name: 'Essencial', priceMinor: 1_500_000n, periodMonths: 1, isActive: true })
    expect(await assignPlan(ADMIN, HORIZONTE, (await listPlans(ADMIN))[0]!.id)).toBe('ok')

    expect((await subscriptionState(DONO, HORIZONTE))!.planName).toBe('Essencial')
    expect((await subscriptionState(DONO, SECOND))!.planName).toBeNull()

    const { rows } = await subscriptionPage(ADMIN, { limit: 200 })
    const days = rows.filter((r) => r.providerId === HORIZONTE || r.providerId === SECOND).map((r) => r.freeLastDay)
    expect(days).toEqual(['2037-04-15', '2037-04-15'])

    const sub = await adminSubscription(ADMIN, SECOND)
    expect(sub!.state.parceiroSince).toBe((await subscriptionState(DONO, HORIZONTE))!.parceiroSince)
    // The owner still reads nothing of another owner's business.
    expect(await subscriptionState(DONO, PALMEIRAS)).toBeNull()
  })
})

describe('the team\'s list, one free period per account', () => {
  afterEach(closeSecondBusiness)

  /** The two businesses of Horizonte's owner, as the team's list shows them. */
  async function listed(status: 'free_period' | 'active' | 'lapsed' | null) {
    const { rows } = await subscriptionPage(ADMIN, { status, limit: 200 })
    return { first: rows.find((r) => r.providerId === HORIZONTE), second: rows.find((r) => r.providerId === SECOND) }
  }

  it('counts a later business from its account\'s first, not from its own registration, and says when that was', async () => {
    // Launch day before both registrations, which are four months apart:
    // counted per business, the second would end four months later.
    await openSecondBusiness(120)
    await setLaunchDay(ADMIN, { expected: null, day: '2026-01-01', reason: null })
    const owner = (await subscriptionState(DONO, HORIZONTE))!
    for (const status of [null, 'free_period'] as const) {
      const { first, second } = await listed(status)
      expect(first).toMatchObject({ status: 'free_period', freeLastDay: owner.freeLastDay, parceiroSince: owner.parceiroSince })
      expect(second).toMatchObject({ status: 'free_period', freeLastDay: owner.freeLastDay, parceiroSince: owner.parceiroSince })
      expect(luandaDay(second!.registeredAt)).not.toBe(second!.parceiroSince)
      expect(luandaDay(first!.registeredAt)).toBe(first!.parceiroSince)
    }
    expect((await listed('lapsed')).second).toBeUndefined()
  })

  it('files both businesses under the same status, a lapsed account\'s and a paid business\'s', async () => {
    // The account's first business 200 days before Horizonte: three months
    // from it ended long ago, so both of its businesses have lapsed,
    // Horizonte too, although it registered today.
    await openSecondBusiness(-200)
    await setLaunchDay(ADMIN, { expected: null, day: '2026-01-01', reason: null })
    expect((await listed('lapsed'))).toMatchObject({ first: { status: 'lapsed' }, second: { status: 'lapsed' } })
    expect((await listed('free_period'))).toEqual({ first: undefined, second: undefined })

    // A paid period on Horizonte (nothing in the app writes one yet: as
    // the table owner, as a billing slice's server path would).
    await createPlan(ADMIN, { name: 'Essencial', priceMinor: 1_500_000n, periodMonths: 1, isActive: true })
    await assignPlan(ADMIN, HORIZONTE, (await listPlans(ADMIN))[0]!.id)
    await asOwner((c) => c.query(
      `update provider_subscriptions set active_until = now() + interval '1 month' where provider_id = $1`, [HORIZONTE]))
    const active = await listed('active')
    expect(active.first).toMatchObject({ status: 'active', planName: 'Essencial' })
    expect(active.second).toBeUndefined()
    expect(await listed('lapsed')).toMatchObject({ first: undefined, second: { status: 'lapsed' } })
    expect((await listed(null)).first!.freeLastDay).toBe((await listed(null)).second!.freeLastDay)
  })
})

describe('a build ahead of the migration', () => {
  it('reads no state instead of failing the dashboard while subscription_state() is missing', async () => {
    await asOwner((c) => c.query(`alter function subscription_state(uuid) rename to subscription_state_hidden`))
    try {
      expect(await subscriptionState(DONO, HORIZONTE)).toBeNull()
    } finally {
      await asOwner((c) => c.query(`alter function subscription_state_hidden(uuid) rename to subscription_state`))
    }
    expect(await subscriptionState(DONO, HORIZONTE)).not.toBeNull()
  })
})

describe('launch day', () => {
  it('is set once freely, then the parceiro reads its last free day', async () => {
    expect(await setLaunchDay(ADMIN, { expected: null, day: '2037-01-15', reason: null })).toBe('ok')
    const state = await subscriptionState(DONO, HORIZONTE)
    // Registered before launch: three months from launch day.
    expect(state).toMatchObject({ status: 'free_period', launchOn: '2037-01-15', freeLastDay: '2037-04-15' })
    expect(subscriptionLine(state!)).toBe('Gratuito até 15 de abril de 2037')
  })

  it('a parceiro registered after launch day counts three months from its registration', async () => {
    expect(await setLaunchDay(ADMIN, { expected: null, day: '2026-01-01', reason: null })).toBe('ok')
    const state = await subscriptionState(DONO, HORIZONTE)
    expect(state!.freeLastDay).toBe(await ownFreeLastDay(HORIZONTE))
    expect(state!.status).toBe('free_period')
  })

  it('moves only with a written reason, and not over someone else\'s change', async () => {
    expect(await setLaunchDay(ADMIN, { expected: null, day: '2037-01-15', reason: null })).toBe('ok')
    expect(await setLaunchDay(ADMIN, { expected: '2037-01-15', day: '2037-02-01', reason: null })).toBe('needs_reason')
    // Someone set it meanwhile: the screen showed "unset".
    expect(await setLaunchDay(ADMIN, { expected: null, day: '2037-02-01', reason: 'Adiado pela equipa.' })).toBe('stale')
    expect(await setLaunchDay(ADMIN, { expected: '2037-01-15', day: '2037-01-15', reason: null })).toBe('unchanged')
    expect(await setLaunchDay(ADMIN, { expected: '2037-01-15', day: '2037-02-01', reason: 'Adiado pela equipa.' })).toBe('ok')
    expect(await launchDay(ADMIN)).toEqual({ launchOn: '2037-02-01', lastReason: 'Adiado pela equipa.' })
    // The same reason again is not a new one.
    expect(await setLaunchDay(ADMIN, { expected: '2037-02-01', day: '2037-03-01', reason: 'Adiado pela equipa.' })).toBe('needs_reason')
    expect((await subscriptionState(DONO, HORIZONTE))!.freeLastDay).toBe('2037-05-01')
  })

  it('refuses a day out of range', async () => {
    expect(await setLaunchDay(ADMIN, { expected: null, day: '2207-01-01', reason: null })).toBe('out_of_range')
  })

  it('is not a client\'s or a parceiro\'s to set', async () => {
    expect(await setLaunchDay(JOAO, { expected: null, day: '2037-01-15', reason: null })).toBe('stale')
    expect(await setLaunchDay(DONO, { expected: null, day: '2037-01-15', reason: null })).toBe('stale')
    expect(await launchDay(ADMIN)).toEqual({ launchOn: null, lastReason: null })
  })

  it('every setting and move is in the audit trail, under the administrator, with the reason', async () => {
    const since = await asSystem(async (c) => (await c.query<{ t: Date }>(`select clock_timestamp() as t`)).rows[0]!.t)
    await setLaunchDay(ADMIN, { expected: null, day: '2037-01-15', reason: null })
    await setLaunchDay(ADMIN, { expected: '2037-01-15', day: '2037-02-01', reason: 'Adiado pela equipa.' })
    const rows = await asSystem(async (c) => (await c.query<{ actor_id: string; after: Record<string, unknown> }>(
      `select actor_id, after from audit_log
        where target_type = 'setting' and created_at >= $1 and after ? 'launch_on'
        order by created_at, id`, [since])).rows)
    expect(rows.map((r) => r.actor_id)).toEqual([ADMIN, ADMIN])
    expect(rows.map((r) => r.after.launch_on)).toEqual(['2037-01-15', '2037-02-01'])
    expect(rows[1]!.after.launch_change_reason).toBe('Adiado pela equipa.')
  })
})

describe('plans', () => {
  const ESSENCIAL = { name: 'Essencial', priceMinor: 1_500_000n, periodMonths: 1 as const, isActive: true }

  it('an administrator creates, renames, reprices and retires them; names are unique whatever the case', async () => {
    expect(await createPlan(ADMIN, ESSENCIAL)).toBe('ok')
    expect(await createPlan(ADMIN, { ...ESSENCIAL, name: '  essencial ' })).toBe('name_taken')
    const [plan] = await listPlans(ADMIN)
    expect(plan).toMatchObject({ name: 'Essencial', priceMinor: 1_500_000n, periodMonths: 1, isActive: true, providers: 0 })
    expect(await updatePlan(ADMIN, plan!.id, { name: 'Essencial anual', priceMinor: 15_000_000n, periodMonths: 12 })).toBe('ok')
    await setPlanActive(ADMIN, plan!.id, false)
    expect((await listPlans(ADMIN))[0]).toMatchObject({ name: 'Essencial anual', priceMinor: 15_000_000n, periodMonths: 12, isActive: false })
  })

  it('a client and a parceiro read no plan and change none', async () => {
    await createPlan(ADMIN, ESSENCIAL)
    const id = (await listPlans(ADMIN))[0]!.id
    expect(await listPlans(JOAO)).toEqual([])
    expect(await listPlans(DONO)).toEqual([])
    await expect(createPlan(DONO, { ...ESSENCIAL, name: 'Grátis' })).rejects.toThrow(/row-level security/)
    await updatePlan(DONO, id, { name: 'Mudado', priceMinor: 0n, periodMonths: 1 })
    await setPlanActive(JOAO, id, false)
    expect((await listPlans(ADMIN))[0]).toMatchObject({ name: 'Essencial', isActive: true })
  })

  it('an administrator puts a business on an active plan, not on a retired one, and the parceiro reads it', async () => {
    await createPlan(ADMIN, ESSENCIAL)
    await createPlan(ADMIN, { ...ESSENCIAL, name: 'Antigo' })
    const plans = await listPlans(ADMIN)
    const essencial = plans.find((p) => p.name === 'Essencial')!
    const antigo = plans.find((p) => p.name === 'Antigo')!
    await setPlanActive(ADMIN, antigo.id, false)

    expect(await assignPlan(ADMIN, HORIZONTE, antigo.id)).toBe('retired')
    expect(await assignPlan(ADMIN, HORIZONTE, essencial.id)).toBe('ok')
    expect((await subscriptionState(DONO, HORIZONTE))!.planName).toBe('Essencial')
    expect((await listPlans(ADMIN)).find((p) => p.id === essencial.id)!.providers).toBe(1)

    // Retiring the plan the business is on keeps it there.
    await setPlanActive(ADMIN, essencial.id, false)
    expect((await subscriptionState(DONO, HORIZONTE))!.planName).toBe('Essencial')

    // Back to no plan, and the history says who did what.
    expect(await assignPlan(ADMIN, HORIZONTE, null)).toBe('ok')
    const sub = await adminSubscription(ADMIN, HORIZONTE)
    expect(sub!.planId).toBeNull()
    expect(sub!.history.map((h) => h.after.plan_id ?? null)).toEqual([null, essencial.id])
    expect(sub!.history.every((h) => h.actor !== null)).toBe(true)
  })

  it('a parceiro cannot put its business on a plan', async () => {
    await createPlan(ADMIN, ESSENCIAL)
    const id = (await listPlans(ADMIN))[0]!.id
    await expect(assignPlan(DONO, HORIZONTE, id)).rejects.toThrow(/row-level security/)
    expect((await subscriptionState(DONO, HORIZONTE))!.planName).toBeNull()
    expect(await adminSubscription(JOAO, HORIZONTE)).toBeNull()
  })
})

describe('every business, for the team', () => {
  it('pages newest first by keyset, without repeats, and filters by status', async () => {
    const first = await subscriptionPage(ADMIN, { limit: 2 })
    expect(first.rows).toHaveLength(2)
    expect(first.next).not.toBeNull()
    const second = await subscriptionPage(ADMIN, { limit: 2, after: first.next })
    const ids = [...first.rows, ...second.rows].map((r) => r.providerId)
    expect(new Set(ids).size).toBe(ids.length)
    expect(first.rows.every((r) => r.status === 'free_period' && r.freeLastDay === null)).toBe(true)

    expect((await subscriptionPage(ADMIN, { status: 'lapsed' })).rows).toEqual([])
    expect((await subscriptionPage(ADMIN, { status: 'free_period', limit: 1 })).rows).toHaveLength(1)
  })

  it('reads every business\'s last free day once launch day is set', async () => {
    await setLaunchDay(ADMIN, { expected: null, day: '2037-01-15', reason: null })
    const { rows } = await subscriptionPage(ADMIN, { limit: 200 })
    expect(rows.find((r) => r.providerId === HORIZONTE)).toMatchObject({ status: 'free_period', freeLastDay: '2037-04-15' })
  })

  it('is empty for anyone but an administrator', async () => {
    expect((await subscriptionPage(JOAO)).rows).toEqual([])
    expect((await subscriptionPage(DONO)).rows).toEqual([])
  })

  it('a malformed cursor starts from the newest', async () => {
    const a = await subscriptionPage(ADMIN, { limit: 1 })
    const b = await subscriptionPage(ADMIN, { limit: 1, after: "x' or 1=1 --" })
    expect(b.rows[0]!.providerId).toBe(a.rows[0]!.providerId)
  })
})
