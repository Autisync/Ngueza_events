// Server-only. Reads a parceiro's cancellation record (0069) as the
// person it is for: a visitor, the parceiro, an administrator.
import 'server-only'

import { asUser, asVisitor } from '@/lib/db'
import { isUuid } from '@/lib/safe'

/**
 * A parceiro's cancellations (slice 47b). The database decides what
 * counts (provider_counted_cancellations, 0069): a confirmed booking with
 * a client that the parceiro's own account cancelled. Not a client's
 * cancellation, an administrator's, an expiry, a rejection, or a
 * cancellation before confirmation. Nothing here counts anything.
 */

export interface CancellationRate {
  cancellations: number
  bookings: number
}

/**
 * What a client may see on the public profile: the two numbers, or null
 * until the parceiro has the minimum number of confirmed bookings (an
 * administrator setting), and for anyone a visitor cannot see. Through a
 * SECURITY DEFINER function: a visitor reads no booking, so a count as
 * anon would say "no cancellations" for everyone.
 */
export async function cancellationRate(providerId: string): Promise<CancellationRate | null> {
  if (!isUuid(providerId)) return null
  try {
    return await asVisitor(async (c) => {
      const { rows } = await c.query<{ cancellations: number; bookings: number }>(
        `select cancellations, bookings from provider_cancellation_rate($1)`, [providerId])
      return rows[0] ? { cancellations: rows[0].cancellations, bookings: rows[0].bookings } : null
    })
  } catch (error) {
    // The public profile reads this alongside everything else. A build
    // that reaches a database without 0069 (42883, undefined_function)
    // shows no line rather than failing the page; anything else is real.
    if ((error as { code?: string }).code === '42883') return null
    throw error
  }
}

export interface CancellationSummary extends CancellationRate {
  /** Counted cancellations inside the review window. */
  recentCancellations: number
  windowDays: number
  /** From how many confirmed bookings clients see the numbers. */
  publicMinBookings: number
  /** Whether clients see them on the profile now. */
  shownPublicly: boolean
}

/** The parceiro's own numbers (and an administrator's view of them);
 *  null for anyone else. */
export async function cancellationSummary(userId: string, providerId: string): Promise<CancellationSummary | null> {
  if (!isUuid(providerId)) return null
  return asUser(userId, async (c) => {
    const { rows } = await c.query<{
      cancellations: number; bookings: number; recent_cancellations: number
      window_days: number; public_min_bookings: number; shown_publicly: boolean
    }>(`select * from provider_cancellation_summary($1)`, [providerId])
    const r = rows[0]
    return r ? {
      cancellations: r.cancellations, bookings: r.bookings, recentCancellations: r.recent_cancellations,
      windowDays: r.window_days, publicMinBookings: r.public_min_bookings, shownPublicly: r.shown_publicly,
    } : null
  })
}

// ---------------------------------------------------------------------
// The administrators' queue.
// ---------------------------------------------------------------------

export interface FlaggedCancellation {
  bookingId: string
  startsAt: string
  cancelledAt: string
  reason: string | null
}

export interface CancellationFlag {
  id: string
  providerId: string
  providerName: string
  providerSlug: string
  createdAt: string
  threshold: number
  windowDays: number
  /** The cancellations that raised it, oldest first. */
  cancellations: FlaggedCancellation[]
  /** The parceiro's record today, all time. */
  totalCancellations: number
  totalBookings: number
  cursor: string
}

export const FLAG_QUEUE_PAGE = 30
const FLAG_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|(\d{1,18})$/

/** A cursor from the URL, or null when missing or malformed (the queue
 *  then starts from the oldest). */
export function parseFlagCursor(raw: string | undefined | null): { at: string; id: string } | null {
  const m = raw ? FLAG_CURSOR.exec(raw) : null
  return m ? { at: m[1]!, id: m[2]! } : null
}

/** Open flags, oldest first, a page at a time (keyset, never OFFSET).
 *  Empty for anyone but an administrator (RLS). */
export async function cancellationFlagQueue(
  adminId: string,
  opts: { after?: string | null; limit?: number } = {},
): Promise<{ flags: CancellationFlag[]; next: string | null }> {
  const after = parseFlagCursor(opts.after)
  const size = opts.limit ?? FLAG_QUEUE_PAGE
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select f.id::text, f.provider_id, p.name as provider_name, p.slug as provider_slug,
              f.created_at, f.threshold, f.window_days,
              to_char(f.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at,
              t.cancellations as total_cancellations, t.bookings as total_bookings,
              coalesce((select json_agg(json_build_object(
                                'bookingId', b.id, 'startsAt', b.starts_at,
                                'cancelledAt', e.created_at, 'reason', b.cancellation_reason)
                              order by e.id)
                          from booking_events e join bookings b on b.id = e.booking_id
                         where e.id = any (f.cancellation_event_ids)), '[]'::json) as cancellations
         from provider_cancellation_flags f
         join providers p on p.id = f.provider_id
         left join lateral provider_cancellation_summary(f.provider_id) t on true
        where f.status = 'open'
          and ($1::timestamptz is null or (f.created_at, f.id) > ($1::timestamptz, $2::bigint))
        order by f.created_at, f.id
        limit $3`,
      [after?.at ?? null, after?.id ?? null, size + 1],
    )
    const flags = rows.slice(0, size).map((r: any): CancellationFlag => ({
      id: r.id,
      providerId: r.provider_id,
      providerName: r.provider_name,
      providerSlug: r.provider_slug,
      createdAt: new Date(r.created_at).toISOString(),
      threshold: r.threshold,
      windowDays: r.window_days,
      cancellations: (r.cancellations as any[]).map((x) => ({
        bookingId: x.bookingId, startsAt: x.startsAt, cancelledAt: x.cancelledAt, reason: x.reason ?? null,
      })),
      totalCancellations: r.total_cancellations ?? 0,
      totalBookings: r.total_bookings ?? 0,
      cursor: `${r.cursor_at}|${r.id}`,
    }))
    return { flags, next: rows.length > size ? flags[flags.length - 1]!.cursor : null }
  })
}

/**
 * Records that an administrator looked at a flag, with an optional note.
 * False when nothing changed: already reviewed (by someone else, say),
 * unknown, or not an administrator. What to do about the parceiro is a
 * person's decision, made elsewhere (suspension, a conversation).
 */
export async function reviewCancellationFlag(adminId: string, flagId: string, note?: string): Promise<boolean> {
  if (!/^\d{1,18}$/.test(flagId)) return false
  // In characters, as the CHECK counts them, so an emoji is never cut in half.
  const text = note?.trim() ? Array.from(note.trim()).slice(0, 1000).join('') : null
  return asUser(adminId, async (c) => {
    const { rowCount } = await c.query(
      `update provider_cancellation_flags set status = 'reviewed', review_note = $2
        where id = $1 and status = 'open'`,
      [flagId, text],
    )
    return (rowCount ?? 0) > 0
  })
}
