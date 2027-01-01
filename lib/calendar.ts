import 'server-only'

import { asUser } from '@/lib/db'
import { dayState, type DayEntry, type DayState } from '@/lib/calendar-days'

/**
 * A parceiro's own calendar (slice 92): each day of each space, and what is
 * on it.
 *
 * Whether a day is taken is the database's answer, resource_is_free(), the
 * same one the public profile and the search give; the bookings beside it
 * only say why. Both run as the signed-in owner, so RLS decides which
 * bookings are read.
 */
export interface CalendarDay {
  /** YYYY-MM-DD, a Luanda day. */
  date: string
  /** Null for a business with no space of its own (time windows). */
  resourceId: string | null
  state: DayState
  entries: DayEntry[]
}

export async function providerDays(
  ownerId: string, providerId: string, from: string, days: number,
): Promise<CalendarDay[]> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<{ date: string; resource_id: string | null; free: boolean | null; entries: DayEntry[] | null }>(
      `with span as (
         select g::date as day,
                (g::date)::timestamp at time zone 'Africa/Luanda' as opens,
                ((g::date + 1)::timestamp at time zone 'Africa/Luanda') - interval '1 second' as closes
           from generate_series($2::date, $2::date + ($3::int - 1), interval '1 day') g
       ), held as (
         select b.id, b.resource_id, b.status, b.starts_at, b.ends_at, b.appointment, b.party_size,
                s.name as service_name, cc.full_name as client_name
           from bookings b
           left join services s on s.id = b.service_id
           left join lateral booking_client_contact(b.id) cc on true
          where b.provider_id = $1
            and b.status in ('requested', 'accepted', 'awaiting_payment', 'confirmed', 'completed', 'blocked')
            and b.starts_at < ($2::date + $3::int)::timestamp at time zone 'Africa/Luanda'
            and b.ends_at > ($2::date)::timestamp at time zone 'Africa/Luanda'
       ), spaces as (
         select r.id, r.sort_order, r.name from resources r where r.provider_id = $1 and r.is_active
         union all
         -- A row with no space: for a business that has none, and for what
         -- a venue also does by the hour, which takes no space.
         select null, 32767, '' where not exists (select 1 from resources r where r.provider_id = $1 and r.is_active)
                                   or exists (select 1 from held where held.resource_id is null)
       )
       select to_char(d.day, 'YYYY-MM-DD') as date, sp.id as resource_id,
              case when sp.id is null then null else resource_is_free(sp.id, d.opens, d.closes) end as free,
              (select jsonb_agg(jsonb_build_object(
                        'id', h.id, 'status', h.status, 'startsAt', h.starts_at, 'endsAt', h.ends_at,
                        'appointment', coalesce(h.appointment, false), 'partySize', h.party_size,
                        'serviceName', h.service_name, 'clientName', h.client_name) order by h.starts_at)
                 from held h
                where h.starts_at <= d.closes and h.ends_at > d.opens
                  and h.resource_id is not distinct from sp.id) as entries
         from span d cross join spaces sp
        order by sp.sort_order, sp.name, d.day`,
      [providerId, from, days],
    )
    return rows.map((r) => ({
      date: r.date, resourceId: r.resource_id, entries: r.entries ?? [],
      state: dayState(r.free, r.entries ?? []),
    }))
  })
}
