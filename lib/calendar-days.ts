import 'server-only'

import type { BookingStatus } from '@/lib/booking'

/**
 * The words for a day in the parceiro's calendar (slice 92). Pure: whether
 * a day is taken comes from the database (lib/calendar.ts), never from here.
 */
export type DayState = 'livre' | 'pedido' | 'reservado' | 'bloqueado' | 'vazio'

export const DAY_STATE_LABEL: Record<DayState, string> = {
  livre: 'livre', pedido: 'pedido', reservado: 'reservado', bloqueado: 'bloqueado',
  // A business with no space takes several clients a day: a day with nobody is empty, not «livre».
  vazio: 'vazio',
}

export interface DayEntry {
  id: string
  status: BookingStatus
  startsAt: string
  endsAt: string
  appointment: boolean
  partySize: number | null
  serviceName: string | null
  clientName: string | null
}

/** Still the parceiro's or the client's to move; the database does not hold the date for them yet. */
const ASKED = ['requested', 'accepted']

/**
 * `free` is resource_is_free() for a space, or null where there is no
 * space. A taken day is never called free, whatever the bookings say: the
 * entries only choose between «reservado» and «bloqueado».
 */
export function dayState(free: boolean | null, entries: readonly Pick<DayEntry, 'status'>[]): DayState {
  const taken = entries.filter((e) => !ASKED.includes(e.status))
  const asked = entries.length > taken.length
  if (free === false) return taken.length > 0 && taken.every((e) => e.status === 'blocked') ? 'bloqueado' : 'reservado'
  if (asked) return 'pedido'
  if (taken.length > 0) return taken.every((e) => e.status === 'blocked') ? 'bloqueado' : 'reservado'
  return free === null ? 'vazio' : 'livre'
}

/** One day across the whole business: what the parceiro must see first wins. */
export function businessDay(rows: readonly { resourceId: string | null; state: DayState }[]): { state: DayState; note: string | null } {
  const states = rows.map((r) => r.state)
  const spaces = rows.filter((r) => r.resourceId !== null)
  const free = spaces.filter((r) => r.state === 'livre' || r.state === 'pedido').length
  const state = (['pedido', 'livre', 'reservado', 'bloqueado'] as const).find((s) => states.includes(s)) ?? 'vazio'
  return { state, note: spaces.length > 1 && free > 0 && free < spaces.length ? `${free} de ${spaces.length} livres` : null }
}

/** The Saturdays from `today` for `weeks` weeks, YYYY-MM-DD. */
export function saturdays(today: string, weeks: number): string[] {
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7))
  return Array.from({ length: weeks }, () => {
    const ymd = d.toISOString().slice(0, 10)
    d.setUTCDate(d.getUTCDate() + 7)
    return ymd
  })
}
