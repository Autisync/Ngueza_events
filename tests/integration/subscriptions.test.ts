import { Client } from 'pg'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import { subscriptionLine } from '@/lib/subscription-labels'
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

/** Three months from a business's own registration day in Luanda, as the
 *  database counts it. */
async function ownFreeLastDay(providerId: string): Promise<string> {
  return asSystem(async (c) => (await c.query<{ d: string }>(
    `select (((created_at at time zone 'Africa/Luanda')::date + interval '3 months')::date)::text as d
       from providers where id = $1`, [providerId])).rows[0]!.d)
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
