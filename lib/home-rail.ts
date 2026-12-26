/**
 * Which parceiro rail the home page shows (slice 76, plan §4.2 item 4).
 *
 * Pure and browser-safe: no database, no secret. The page reads the two
 * lists (lib/home.ts: free venues per resource_is_free, parceiros with a
 * photo) and hands them here with a test of whether a card's photo can be
 * drawn (coverImageUrl). The rules live here, not in the page, so a test
 * holds them:
 *
 *   - a card whose photo cannot be drawn is never in a rail;
 *   - «Com datas livres neste sábado» only with at least SATURDAY_RAIL_MIN
 *     drawable cards (a rail of one or two «Livre» reads as an empty site);
 *   - otherwise «Descubra parceiros» if any card is drawable;
 *   - otherwise nothing, and the page shows its empty state.
 */

/** How few drawable free venues hide the Saturday rail. */
export const SATURDAY_RAIL_MIN = 4

export type HomeRail<T> =
  | { kind: 'saturday'; cards: T[] }
  | { kind: 'parceiros'; cards: T[] }
  | { kind: 'empty' }

export function pickHomeRail<T>(free: readonly T[], parceiros: readonly T[], drawable: (card: T) => boolean): HomeRail<T> {
  const freeCards = free.filter(drawable)
  if (freeCards.length >= SATURDAY_RAIL_MIN) return { kind: 'saturday', cards: freeCards }
  const parceiroCards = parceiros.filter(drawable)
  if (parceiroCards.length) return { kind: 'parceiros', cards: parceiroCards }
  return { kind: 'empty' }
}
