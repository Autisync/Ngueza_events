// Server-only. Reads and flips the platform kill switches.
import 'server-only'

import { asUser, asVisitor } from '@/lib/db'

/**
 * Kill switches (slice 37, 0039). Public to read — the site shows the
 * notice to everyone — and only an administrator flips one; every flip
 * lands in the audit trail.
 */
export type SwitchKey = 'bookings_paused' | 'signups_paused' | 'home_visits_open'

/** The switches that stop something while on (and show the public a notice). */
export type PauseKey = Exclude<SwitchKey, 'home_visits_open'>

export const SWITCH_KEYS: readonly SwitchKey[] = ['bookings_paused', 'signups_paused', 'home_visits_open']
export const isSwitchKey = (v: string): v is SwitchKey => (SWITCH_KEYS as readonly string[]).includes(v)

export interface Switch {
  key: SwitchKey
  isOn: boolean
  message: string | null
  updatedAt: string
}

export async function switches(): Promise<Switch[]> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ key: SwitchKey; is_on: boolean; message: string | null; updated_at: string }>(
      `select key, is_on, message, updated_at from platform_switches order by key`)
    return rows.map((r) => ({ key: r.key, isOn: r.is_on, message: r.message, updatedAt: r.updated_at }))
  })
}

/** The notice to show, or null when the switch is off. Never throws: a
 *  page that cannot read a switch renders as if it were off — the
 *  database still refuses a paused booking either way. */
export async function pausedNotice(key: PauseKey): Promise<string | null> {
  try {
    const s = (await switches()).find((x) => x.key === key)
    if (!s?.isOn) return null
    return s.message?.trim() || DEFAULT_NOTICE[key]
  } catch {
    return null
  }
}

const DEFAULT_NOTICE: Record<PauseKey, string> = {
  bookings_paused: 'Os novos pedidos de reserva estão temporariamente suspensos. As reservas existentes não são afectadas.',
  signups_paused: 'A criação de novas contas está temporariamente suspensa. Volte a tentar mais tarde.',
}

/**
 * Whether parceiros may offer services at the client's home (slice 59a,
 * 0077). Unlike the other two, «on» allows something. Never throws: a page
 * that cannot read it hides the choice, and the database refuses it anyway
 * while the switch is off (services_home_visits_closed).
 */
export async function homeVisitsOpen(): Promise<boolean> {
  try {
    return (await switches()).find((s) => s.key === 'home_visits_open')?.isOn === true
  } catch {
    return false
  }
}

export async function setSwitch(adminId: string, key: SwitchKey, isOn: boolean, message: string | null): Promise<boolean> {
  return asUser(adminId, async (c) => {
    const { rowCount } = await c.query(
      `update platform_switches set is_on = $2, message = $3 where key = $1`,
      [key, isOn, message?.trim().slice(0, 300) || null])
    return (rowCount ?? 0) > 0
  })
}
