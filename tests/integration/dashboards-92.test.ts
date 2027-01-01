import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from 'pg'
import { asSystem } from '@/lib/db'
import { DECISION_LIMIT, decisionQueue, queueCounts, recentAudit } from '@/lib/admin'
import { providerDays } from '@/lib/calendar'
import { providerAttention } from '@/lib/dashboard'

/** Slice 92: the calendar, the two figures and the administrator's queue,
 *  each as the person it runs for. */

const OWNER = '40000000-0000-0000-0000-000000000001'
const OTHER = '40000000-0000-0000-0000-000000000002'
const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const JOAO = '40000000-0000-0000-0000-000000000091'
const ADMIN = '40000000-0000-0000-0000-000000000099'
const DAY = '2061-05-14'
const NEXT = '2061-05-15'

let bookings: string[] = []
let support = ''

beforeAll(async () => {
  await asSystem(async (c) => {
    const { rows: [space] } = await c.query<{ id: string }>(
      `select id from resources where provider_id = $1 and is_active order by sort_order, name limit 1`, [HORIZONTE])
    const { rows } = await c.query<{ id: string }>(
      `insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
       values ($1, $2, $3, 'confirmed', ($4 || ' 15:00')::timestamp at time zone 'Africa/Luanda', ($4 || ' 23:00')::timestamp at time zone 'Africa/Luanda'),
              ($1, $2, $3, 'requested', ($5 || ' 15:00')::timestamp at time zone 'Africa/Luanda', ($5 || ' 23:00')::timestamp at time zone 'Africa/Luanda')
       returning id`, [HORIZONTE, JOAO, space!.id, DAY, NEXT])
    bookings = rows.map((r) => r.id)
    const { rows: [s] } = await c.query<{ id: string }>(
      `insert into support_requests (email, topic, message, created_at) values ('fila92@exemplo.ao', 'outro', 'Preciso de ajuda, por favor.', '2020-01-01') returning id`)
    support = s!.id
  })
})
afterAll(async () => {
  // As the owner of the tables: booking_events is append-only for the app.
  const db = new Client({ connectionString: process.env.DATABASE_URL })
  await db.connect()
  try {
    await db.query(`delete from support_requests where id = $1`, [support])
    await db.query(`alter table booking_events disable trigger booking_events_append_only`)
    await db.query(`delete from bookings where id = any($1::uuid[])`, [bookings])
  } finally {
    await db.query(`alter table booking_events enable trigger booking_events_append_only`)
    await db.end()
  }
})

describe('the parceiro’s calendar', () => {
  it('a confirmed day is reservado, a request is pedido, the day after is livre', async () => {
    const days = await providerDays(OWNER, HORIZONTE, DAY, 3)
    const space = days.find((d) => d.entries.some((x) => x.id === bookings[0]))!.resourceId
    expect(days.filter((d) => d.resourceId === space).map((d) => [d.date, d.state]))
      .toEqual([[DAY, 'reservado'], [NEXT, 'pedido'], ['2061-05-16', 'livre']])
  })
  it('another parceiro sees no name and no booking of it', async () => {
    const days = await providerDays(OTHER, HORIZONTE, DAY, 2)
    expect(days.flatMap((d) => d.entries)).toEqual([])
  })
})

describe('who looked and who asked', () => {
  it('two whole numbers for the owner, nothing for anybody else', async () => {
    const mine = await providerAttention(OWNER, HORIZONTE)
    expect(mine!.requests).toBeGreaterThanOrEqual(2)
    expect(Number.isInteger(mine!.viewers)).toBe(true)
    expect(await providerAttention(OTHER, HORIZONTE)).toBeNull()
    expect(await providerAttention(JOAO, HORIZONTE)).toBeNull()
  })
})

describe('the administrator’s queue', () => {
  it('opens on the longest wait, whatever its kind, and agrees with the menu', async () => {
    const [q, counts] = await Promise.all([decisionQueue(ADMIN), queueCounts(ADMIN)])
    expect(q.items[0]).toMatchObject({ kind: 'support', id: support, detail: 'outro' })
    const at = q.items.map((d) => new Date(d.since).getTime())
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(q.items.length).toBeLessThanOrEqual(DECISION_LIMIT)
    expect(q.byKind.support!.count).toBe(counts.openSupport)
    expect(q.byKind.provider?.count ?? 0).toBe(counts.pendingProviders)
    expect(Object.values(q.byKind).reduce((n, k) => n + k.count, 0)).toBe(q.total)
  })
  it('a client reading it sees no one else’s request for help', async () => {
    const q = await decisionQueue(JOAO)
    expect(q.items.some((d) => d.id === support)).toBe(false)
  })
  it('the audit log names what it is about', async () => {
    const rows = await recentAudit(ADMIN, 200)
    expect(rows.filter((r: { target_type: string }) => r.target_type === 'category').every((r: { target_name: unknown }) => r.target_name === null || typeof r.target_name === 'string')).toBe(true)
  })
})
