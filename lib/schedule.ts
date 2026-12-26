// Server-only. A parceiro's opening hours and time off (slice 59a, 0077),
// read and written as the signed-in person: RLS decides whose rows they
// are, and the database refuses every shape it does not allow.
import 'server-only'

import { asUser, isNamed, isCheckViolation, isInsufficientPrivilege, isSlotTaken } from '@/lib/db'
import type { Interval, TimeOffInput } from '@/lib/schedule-input'

/** Statuses that still promise the client something (the overlap list). */
const OPEN_STATUSES = ['requested', 'accepted', 'awaiting_payment', 'confirmed'] as const

const clock = (t: string) => (t.startsWith('24:') ? '24:00' : t.slice(0, 5))

/**
 * One scope's weekly intervals: the parceiro's own (serviceId null) or one
 * offering's. Empty for someone who may not read them.
 */
export async function openingHours(userId: string, providerId: string, serviceId: string | null): Promise<Interval[]> {
  return asUser(userId, async (c) => {
    const { rows } = await c.query<{ weekday: number; opens: string; closes: string }>(
      `select weekday, opens::text as opens, closes::text as closes
         from provider_working_hours
        where provider_id = $1 and service_id is not distinct from $2::uuid
        order by weekday, opens`,
      [providerId, serviceId],
    )
    return rows.map((r) => ({ weekday: r.weekday, opens: clock(r.opens), closes: clock(r.closes) }))
  })
}

/** How many offerings have hours of their own, per offering id. */
export async function ownHoursCount(userId: string, providerId: string): Promise<Map<string, number>> {
  return asUser(userId, async (c) => {
    const { rows } = await c.query<{ service_id: string; n: number }>(
      `select service_id, count(*)::int as n from provider_working_hours
        where provider_id = $1 and service_id is not null group by service_id`,
      [providerId],
    )
    return new Map(rows.map((r) => [r.service_id, r.n]))
  })
}

export type SaveWeekResult = 'ok' | 'invalid' | 'not_allowed'

/**
 * Replaces one scope's week, in one transaction: every interval saved, or
 * none (asUser commits only if nothing threw). An empty week removes the
 * scope's hours: for an offering it goes back to the parceiro's hours.
 */
export async function saveWeek(
  userId: string, providerId: string, serviceId: string | null, intervals: Interval[],
): Promise<SaveWeekResult> {
  try {
    return await asUser(userId, async (c) => {
      const owns = await c.query<{ ok: boolean }>(`select owns_provider($1) or is_admin() as ok`, [providerId])
      if (!owns.rows[0]?.ok) return 'not_allowed' as const
      // Before the DELETE: a concurrent save of this parceiro's hours
      // finishes first, and the DELETE (a later statement) then sees and
      // replaces its rows, so the last save is the week, never both.
      await c.query(`select provider_working_hours_lock($1)`, [providerId])
      await c.query(
        `delete from provider_working_hours where provider_id = $1 and service_id is not distinct from $2::uuid`,
        [providerId, serviceId],
      )
      if (intervals.length > 0) {
        await c.query(
          `insert into provider_working_hours (provider_id, service_id, weekday, opens, closes)
           select $1, $2::uuid, w, o::time, cl::time
             from unnest($3::smallint[], $4::text[], $5::text[]) as x(w, o, cl)`,
          [providerId, serviceId, intervals.map((i) => i.weekday), intervals.map((i) => i.opens),
           intervals.map((i) => i.closes)],
        )
      }
      return 'ok' as const
    })
  } catch (error) {
    if (isSlotTaken(error) || isCheckViolation(error)) return 'invalid'
    if (isInsufficientPrivilege(error)) return 'not_allowed'
    throw error
  }
}

export interface OverlappingBooking {
  id: string
  status: string
  startsAt: string
  endsAt: string
  serviceName: string | null
}

export interface TimeOff {
  id: string
  serviceId: string | null
  serviceName: string | null
  startsAt: string
  endsAt: string
  note: string | null
  /** Open requests and bookings inside the period (at most 5 listed). */
  overlapping: OverlappingBooking[]
  overlapCount: number
}

/**
 * Time off still to end, oldest start first, keyset on (starts_at, id).
 * Each period lists the requests and bookings it overlaps: time off never
 * cancels anything, so the parceiro decides about each (D4).
 */
export async function timeOffPage(
  userId: string, providerId: string, after: { startsAt: string; id: string } | null, limit = 10,
): Promise<{ items: TimeOff[]; more: boolean }> {
  const n = Math.min(Math.max(limit, 1), 50)
  return asUser(userId, async (c) => {
    const { rows } = await c.query<any>(
      `select t.id, t.service_id, s.name as service_name, t.starts_at, t.ends_at, t.note,
              coalesce(o.items, '[]'::json) as overlapping, coalesce(o.n, 0)::int as overlap_count
         from provider_time_off t
         left join services s on s.id = t.service_id
         left join lateral (
           select count(*) as n,
                  json_agg(json_build_object('id', b.id, 'status', b.status, 'startsAt', b.starts_at,
                                             'endsAt', b.ends_at, 'serviceName', bs.name)
                           order by b.starts_at, b.id) filter (where b.rn <= 5) as items
             from (select b.*, row_number() over (order by b.starts_at, b.id) as rn
                     from bookings b
                    where b.provider_id = t.provider_id
                      and b.status = any($5::text[])
                      and tstzrange(b.starts_at, b.ends_at) && tstzrange(t.starts_at, t.ends_at)
                      and (t.service_id is null or b.service_id = t.service_id)) b
             left join services bs on bs.id = b.service_id
         ) o on true
        where t.provider_id = $1 and t.ends_at > now()
          and ($2::timestamptz is null or (t.starts_at, t.id) > ($2::timestamptz, $3::uuid))
        order by t.starts_at, t.id
        limit $4`,
      [providerId, after?.startsAt ?? null, after?.id ?? null, n + 1, OPEN_STATUSES],
    )
    const items: TimeOff[] = rows.slice(0, n).map((r) => ({
      id: r.id, serviceId: r.service_id, serviceName: r.service_name,
      startsAt: new Date(r.starts_at).toISOString(), endsAt: new Date(r.ends_at).toISOString(),
      note: r.note,
      overlapping: (r.overlapping as any[]).map((b) => ({
        id: b.id, status: b.status, serviceName: b.serviceName,
        startsAt: new Date(b.startsAt).toISOString(), endsAt: new Date(b.endsAt).toISOString(),
      })),
      overlapCount: r.overlap_count,
    }))
    return { items, more: rows.length > n }
  })
}

export type AddTimeOffResult =
  | { ok: true; id: string }
  | { ok: false; reason: 'past' | 'limit' | 'invalid' | 'not_allowed' }

/**
 * Adds a period, its local Luanda times turned into instants by the
 * database ("at time zone 'Africa/Luanda'"; nothing here assumes +01:00).
 */
export async function addTimeOff(userId: string, providerId: string, input: TimeOffInput): Promise<AddTimeOffResult> {
  try {
    const id = await asUser(userId, async (c) => {
      // RETURNING needs a SELECT policy: the owner and administrators have one.
      const { rows } = await c.query<{ id: string }>(
        `insert into provider_time_off (provider_id, service_id, starts_at, ends_at, note)
         values ($1, $2::uuid, $3::timestamp at time zone 'Africa/Luanda',
                 $4::timestamp at time zone 'Africa/Luanda', $5)
         returning id`,
        [providerId, input.serviceId, input.startsLocal, input.endsLocal, input.note],
      )
      return rows[0]!.id
    })
    return { ok: true, id }
  } catch (error) {
    if (isNamed(error, '23514', 'provider_time_off_past')) return { ok: false, reason: 'past' }
    if (isNamed(error, '23514', 'provider_time_off_limit')) return { ok: false, reason: 'limit' }
    if (isCheckViolation(error)) return { ok: false, reason: 'invalid' }
    if (isInsufficientPrivilege(error)) return { ok: false, reason: 'not_allowed' }
    throw error
  }
}

/** Removes a period. False when there was nothing this person may remove. */
export async function removeTimeOff(userId: string, providerId: string, timeOffId: string): Promise<boolean> {
  return asUser(userId, async (c) => {
    const { rowCount } = await c.query(
      `delete from provider_time_off where id = $1 and provider_id = $2`, [timeOffId, providerId])
    return (rowCount ?? 0) > 0
  })
}

