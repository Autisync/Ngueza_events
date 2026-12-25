// Server-only. What a visitor may know about an appointment offering's
// times (slice 59b, 0078): its free days, its free starts on a day, and a
// parceiro's published opening hours. Reads through the database pool.
import 'server-only'

import { asVisitor } from '@/lib/db'

/**
 * Every answer here comes from a SECURITY DEFINER function that returns
 * only the public fact (service_free_days, service_free_slots), never from
 * reading bookings as a visitor: RLS hides every booking from anon, so an
 * inline "not exists" would call every time free (CLAUDE.md, "An empty
 * result is not the same as no constraint").
 */

/** The plan's budget for matching (§3): a month of free days answers in
 *  this, or the profile says so and still lets the client pick a day. */
const FREE_DAYS_TIMEOUT = '1500ms'

export type FreeDays = { ok: true; days: Set<string> } | { ok: false; reason: 'timeout' }

/**
 * The Luanda days of [fromDate, fromDate + days) with at least one free
 * start (YYYY-MM-DD). At most 35 days at once; never before today nor past
 * the booking horizon (the database bounds both). Under a statement
 * timeout: a slow answer is reported, not waited for.
 */
export async function freeDays(serviceId: string, fromDate: string, days: number): Promise<FreeDays> {
  try {
    return await asVisitor(async (c) => {
      await c.query(`set local statement_timeout = '${FREE_DAYS_TIMEOUT}'`)
      const { rows } = await c.query<{ day: string }>(
        `select to_char(d, 'YYYY-MM-DD') as day from service_free_days($1, $2::date, $3::int) d`,
        [serviceId, fromDate, days],
      )
      return { ok: true as const, days: new Set(rows.map((r) => r.day)) }
    })
  } catch (error) {
    // 57014: canceled by the statement timeout.
    if ((error as { code?: string }).code === '57014') return { ok: false, reason: 'timeout' }
    throw error
  }
}

/** The free starts of one Luanda day, earliest first, as ISO instants. */
export async function freeSlots(serviceId: string, day: string): Promise<string[]> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ s: Date }>(
      `select s from service_free_slots($1, $2::date) s`,
      [serviceId, day],
    )
    return rows.map((r) => new Date(r.s).toISOString())
  })
}

export interface PublicInterval {
  /** Null: the parceiro's hours; otherwise that offering's own. */
  serviceId: string | null
  /** ISO weekday, 1 = Monday. */
  weekday: number
  /** 'HH:MM'; closes may be '24:00'. */
  opens: string
  closes: string
}

const clock = (t: string) => (t.startsWith('24:') ? '24:00' : t.slice(0, 5))

/**
 * A public parceiro's opening hours, its own and each offering's (0077:
 * public read for public parceiros; nothing for anyone else).
 */
export async function publicOpeningHours(providerId: string): Promise<PublicInterval[]> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ service_id: string | null; weekday: number; opens: string; closes: string }>(
      `select service_id, weekday, opens::text as opens, closes::text as closes
         from provider_working_hours
        where provider_id = $1
        order by service_id nulls first, weekday, opens`,
      [providerId],
    )
    return rows.map((r) => ({ serviceId: r.service_id, weekday: r.weekday, opens: clock(r.opens), closes: clock(r.closes) }))
  })
}

export interface ServedMunicipality {
  id: string
  name: string
  /** For grouping the select by província. */
  province: string | null
}

/**
 * The municípios a public parceiro serves (slice 59c): the ones a home
 * service's address may name. The same rule the database applies to the
 * address (provider_serves_zone, slice 55: the parceiro's own município,
 * or one that contains or lies inside an area it serves), read as a
 * visitor, who sees a public parceiro's areas. Grouped by província, then
 * by name. Empty for anyone not public.
 */
export async function servedMunicipalities(providerId: string): Promise<ServedMunicipality[]> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ id: string; name: string; province: string | null }>(
      `select l.id, l.name, p.name as province
         from providers pr
         join locations l on l.is_active and l.level = 'municipality'
         left join locations p on p.id = l.parent_id
        where pr.id = $1
          and provider_serves_zone(pr.id, pr.location_id, l.id)
        order by p.name nulls last, l.name`,
      [providerId],
    )
    return rows
  })
}
