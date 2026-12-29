// Server-only. Holds what public pages read from the database, shared by
// every request this server instance answers.
import 'server-only'

/**
 * A short-lived, per-instance memo for public page data (slice 76).
 *
 * The home page and the site footer read the same public facts on every
 * request: which categories and zones have supply, which venues are free
 * on the coming Saturday. Reading them once per `ttlMs` takes those
 * queries off the time to first byte, which is what the LCP budget on `/`
 * is most sensitive to.
 *
 * Rules, because a cache can lie:
 *   - only for what every visitor may see alike (read as the visitor
 *     role, asVisitor); never for anything read as a person;
 *   - the key carries every input (the Saturday's date, say), so a new
 *     day is a new entry, never yesterday's answer;
 *   - at most five minutes (MAX_TTL_MS): a stale «Livre» on a card books
 *     nothing, because the profile asks the database again, but it should
 *     not stay wrong for long;
 *   - a failed read is not kept: the next request tries again.
 *
 * Concurrent requests for a missing key share one read.
 */

export const MAX_TTL_MS = 5 * 60 * 1000

interface Entry { at: number; value: Promise<unknown> }

const entries = new Map<string, Entry>()

/** Old entries are dropped as new ones are written, so the map stays small. */
const MAX_ENTRIES = 64

export function memo<T>(
  key: string,
  ttlMs: number,
  read: () => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  const ttl = Math.min(Math.max(ttlMs, 0), MAX_TTL_MS)
  const t = now()
  const hit = entries.get(key)
  if (hit && t - hit.at < ttl) return hit.value as Promise<T>

  const value = read()
  entries.set(key, { at: t, value })
  // A rejected read must not answer the next request.
  value.catch(() => { if (entries.get(key)?.value === value) entries.delete(key) })
  if (entries.size > MAX_ENTRIES) {
    for (const [k, e] of entries) if (t - e.at >= MAX_TTL_MS || entries.size > MAX_ENTRIES) entries.delete(k)
  }
  return value
}

/** For tests: forget everything. */
export function clearMemo(): void {
  entries.clear()
}
