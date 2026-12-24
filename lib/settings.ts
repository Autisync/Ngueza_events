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
