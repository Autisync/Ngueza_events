import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSystem, asVisitor } from '@/lib/db'
import { getProvider, nextFreeDays, trustFacts } from '@/lib/provider'

/**
 * Slice 75 (0073), as the person it runs for: a visitor reading a
 * parceiro's profile. Its own service parceiro, a new one each run
 * (bookings are undeletable, so a rerun must not inherit the last run's)
 * under one category and zone made once, published only while this file runs, so other files' searches
 * never meet it. The per-role rules and the edge cases of the median are
 * in tests/sql/75_provider_trust_facts.sql.
 */

// Seeded people only: provisioning.test.ts counts profiles by role. The
// owner of the seed's one unpublished parceiro owns this one too (as in
// moderation.test.ts).
const OWNER = '40000000-0000-0000-0000-000000000006'
const ANA = '40000000-0000-0000-0000-000000000090'
const TAG = 'it75'

let provider = ''

/** A request Ana made `hoursAgo` ago, answered (or lapsed) `after` hours later. */
async function request(hoursAgo: number, to: 'accepted' | 'rejected' | 'expired', after: number): Promise<void> {
  await asSystem(async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `insert into bookings (provider_id, client_id, status, starts_at, ends_at, created_at)
       values ($1, $2, $3, now() + interval '90 days', now() + interval '90 days 4 hours',
               now() - make_interval(hours => $4))
       returning id`, [provider, ANA, to, hoursAgo])
    // The trail as the parceiro's answer (or the job's expiry) writes it.
    await c.query(
      `insert into booking_events (booking_id, from_status, to_status, created_at)
       values ($1, 'requested', $2, now() - make_interval(hours => $3) + make_interval(hours => $4))`,
      [rows[0]!.id, to, hoursAgo, after])
  })
}

async function completed(daysAgo: number): Promise<void> {
  await asSystem((c) => c.query(
    `insert into bookings (provider_id, client_id, status, starts_at, ends_at)
     values ($1, $2, 'completed', now() - make_interval(days => $3), now() - make_interval(days => $3) + interval '4 hours')`,
    [provider, ANA, daysAgo]))
}

beforeAll(async () => {
  provider = await asSystem(async (c) => {
    const first = await c.query<{ category_id: string; location_id: string }>(
      `select category_id, location_id from providers where slug = $1`, [`t-${TAG}-service`])
    const id = first.rows[0]
      ? (await c.query<{ id: string }>(
          `insert into providers (owner_id, supplier_type, slug, name, category_id, location_id,
                                  verification_status, is_published)
           values ($1, 'service', $2, 'Fornecedor ${TAG}', $3, $4, 'verified', true) returning id`,
          [OWNER, `t-${TAG}-${Date.now().toString(36)}`, first.rows[0].category_id, first.rows[0].location_id])).rows[0]!.id
      : (await c.query<{ id: string }>(`select tests_provider($1, 'service', $2) as id`, [OWNER, TAG])).rows[0]!.id
    await c.query(`update providers set concurrency_limit = 1000 where id = $1`, [id])
    return id
  })
})

afterAll(async () => {
  await asSystem((c) => c.query(`update providers set is_published = false where slug like 't-${TAG}-%'`))
})

describe('the trust block, as a visitor (slice 75, 0073)', () => {
  it('reads no number at all for a parceiro with no history, not zero', async () => {
    expect(await trustFacts(provider)).toEqual({ completedBookings: null, responseHours: null })
  })

  it('shows completed bookings only from 3', async () => {
    await completed(40)
    await completed(41)
    expect((await trustFacts(provider))?.completedBookings).toBeNull()
    await completed(42)
    expect((await trustFacts(provider))?.completedBookings).toBe(3)
  })

  it('shows the median hours to answer from 3 requests, rounded up', async () => {
    await request(200, 'accepted', 2)
    await request(190, 'rejected', 5)
    expect((await trustFacts(provider))?.responseHours).toBeNull()
    await request(180, 'accepted', 3)
    // 2, 3, 5 hours: the median is 3.
    expect((await trustFacts(provider))?.responseHours).toBe(3)
  })

  it('says nothing once half the requests lapsed', async () => {
    await request(170, 'expired', 48)
    await request(160, 'expired', 48)
    await request(150, 'expired', 48)
    expect((await trustFacts(provider))?.responseHours).toBeNull()
    // The completed bookings are another fact, and stay.
    expect((await trustFacts(provider))?.completedBookings).toBe(3)
  })

  it('while the visitor reads none of the bookings behind it', async () => {
    const seen = await asVisitor(async (c) =>
      (await c.query<{ n: number }>(`select count(*)::int as n from bookings where provider_id = $1`, [provider])).rows[0]!.n)
    expect(seen).toBe(0)
  })

  it('reads nothing for a parceiro a visitor cannot see, or an id that is not one', async () => {
    expect(await trustFacts('not-a-uuid')).toBeNull()
    expect(await trustFacts('00000000-0000-0000-0000-000000000000')).toBeNull()
    await asSystem((c) => c.query(`update providers set is_published = false where id = $1`, [provider]))
    expect(await trustFacts(provider)).toBeNull()
    await asSystem((c) => c.query(`update providers set is_published = true where id = $1`, [provider]))
  })
})

describe('what the profile reads besides (slice 75)', () => {
  it('knows which units are per person, for «mín.» beside the price', async () => {
    const p = await getProvider('salao-horizonte-talatona')
    expect(p?.services[0]?.priceCountsPeople).toBe(false)
    expect(p?.categoryId).toMatch(/^[0-9a-f-]{36}$/)
    expect(p?.locationId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('offers the nearest free days of the same space after a taken day', async () => {
    // The demo seed's confirmed booking takes Salão Principal on 15 Dec 2037.
    const p = await getProvider('salao-horizonte-talatona')
    const days = await nextFreeDays([p!.resources[0]!.id], '2037-12-15')
    expect(days).toEqual(['2037-12-16', '2037-12-17', '2037-12-18'])
    expect(await nextFreeDays([], '2037-12-15')).toEqual([])
  })
})
