// Server-only. Reads and changes the platform's runtime settings as the
// signed-in administrator.
import 'server-only'

import { asUser } from '@/lib/db'

/**
 * Settings an administrator changes without a deploy (platform_settings,
 * 0067): one row, typed columns. RLS lets only administrators read or
 * change it, and every change is in audit_log under their name.
 */

/** The bounds of dispute_response_hours, as its CHECK holds them. */
export const DISPUTE_HOURS_MIN = 1
export const DISPUTE_HOURS_MAX = 720

export interface PlatformSettings {
  /** How long the team has to answer a help request opened by a
   *  client's refund dispute. Applies to disputes opened afterwards. */
  disputeResponseHours: number
}

/** Null for anyone RLS hides the row from (everyone but administrators). */
export async function platformSettings(adminId: string): Promise<PlatformSettings | null> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{ dispute_response_hours: number }>(
      `select dispute_response_hours from platform_settings`)
    return rows[0] ? { disputeResponseHours: rows[0].dispute_response_hours } : null
  })
}

/** Parses a form's hours: a whole number within the bounds, or null. */
export function parseDisputeHours(raw: unknown): number | null {
  const text = String(raw ?? '').trim()
  if (!/^\d{1,4}$/.test(text)) return null
  const n = Number.parseInt(text, 10)
  return n >= DISPUTE_HOURS_MIN && n <= DISPUTE_HOURS_MAX ? n : null
}

/** False when nothing was changed (not an administrator: RLS matches no row). */
export async function setDisputeResponseHours(adminId: string, hours: number): Promise<boolean> {
  if (!Number.isInteger(hours) || hours < DISPUTE_HOURS_MIN || hours > DISPUTE_HOURS_MAX) return false
  return asUser(adminId, async (c) => {
    const { rowCount } = await c.query(
      `update platform_settings set dispute_response_hours = $1`, [hours])
    return (rowCount ?? 0) > 0
  })
}

// ---------------------------------------------------------------------
// A parceiro's cancellations (slice 47b, 0069): when repeated
// cancellations flag a parceiro for review, and from how many confirmed
// bookings clients see the numbers. Read and written on their own, so
// this slice and 0067's deadline never rewrite each other's query.
// ---------------------------------------------------------------------

/** The bounds of each value, as its CHECK holds them. */
export const CANCELLATION_BOUNDS = {
  threshold: { min: 2, max: 50 },
  windowDays: { min: 7, max: 730 },
  publicMinBookings: { min: 1, max: 1000 },
} as const

export interface CancellationSettings {
  /** This many counted cancellations inside the window raise a flag. */
  threshold: number
  windowDays: number
  /** Clients see a parceiro's numbers from this many confirmed bookings. */
  publicMinBookings: number
}

/** Null for anyone RLS hides the row from (everyone but administrators). */
export async function cancellationSettings(adminId: string): Promise<CancellationSettings | null> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{ t: number; w: number; m: number }>(
      `select cancellation_flag_threshold as t, cancellation_flag_window_days as w,
              cancellation_public_min_bookings as m
         from platform_settings`)
    const r = rows[0]
    return r ? { threshold: r.t, windowDays: r.w, publicMinBookings: r.m } : null
  })
}

const whole = (raw: unknown, { min, max }: { min: number; max: number }): number | null => {
  const text = String(raw ?? '').trim()
  if (!/^\d{1,4}$/.test(text)) return null
  const n = Number.parseInt(text, 10)
  return n >= min && n <= max ? n : null
}

/** Parses the form's three numbers, or null if any is outside its bounds. */
export function parseCancellationSettings(form: {
  threshold: unknown; windowDays: unknown; publicMinBookings: unknown
}): CancellationSettings | null {
  const threshold = whole(form.threshold, CANCELLATION_BOUNDS.threshold)
  const windowDays = whole(form.windowDays, CANCELLATION_BOUNDS.windowDays)
  const publicMinBookings = whole(form.publicMinBookings, CANCELLATION_BOUNDS.publicMinBookings)
  return threshold === null || windowDays === null || publicMinBookings === null
    ? null : { threshold, windowDays, publicMinBookings }
}

/** False when nothing was changed (not an administrator: RLS matches no row). */
export async function setCancellationSettings(adminId: string, settings: CancellationSettings): Promise<boolean> {
  const valid = parseCancellationSettings(settings)
  if (!valid) return false
  return asUser(adminId, async (c) => {
    const { rowCount } = await c.query(
      `update platform_settings
          set cancellation_flag_threshold = $1, cancellation_flag_window_days = $2,
              cancellation_public_min_bookings = $3`,
      [valid.threshold, valid.windowDays, valid.publicMinBookings])
    return (rowCount ?? 0) > 0
  })
}
