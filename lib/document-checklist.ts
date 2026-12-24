/**
 * The verification checklist (slice 46, review R035; requirements as rows
 * in slice 54a), worked out from rows already loaded — no database here,
 * so the rules are unit-tested.
 *
 * Which kinds a parceiro owes is the database's answer
 * (provider_required_document_kinds(), 0068): general requirements, those
 * for its type, and those for each of its categories. This module only
 * lays the facts out. One line per required kind, plus any optional kind
 * they sent anyway. A kind counts as:
 *   accepted   a document of that kind was accepted and has not expired
 *   submitted  otherwise, one is waiting for review
 *   expired    otherwise, the latest decided one was accepted but is past
 *              its last valid day
 *   rejected   otherwise, the latest decided one was rejected (with the
 *              reviewer's note)
 *   missing    nothing sent
 */

export type ItemState = 'accepted' | 'submitted' | 'expired' | 'rejected' | 'missing'

export interface DocumentKind { slug: string; name: string; hint: string | null }
export interface DocumentRow {
  kind: string
  status: 'submitted' | 'accepted' | 'rejected'
  reviewNote: string | null
  createdAt: string
  /** Last valid day, YYYY-MM-DD in Luanda; null: does not expire. */
  validUntil: string | null
}
export interface ChecklistItem {
  kind: DocumentKind
  required: boolean
  state: ItemState
  note: string | null
  /** For an accepted kind: the last day it counts, or null when it does not expire. */
  validUntil: string | null
}

/** An accepted document that has not passed its last valid day (the
 *  same rule as document_counts() in 0068). `today` is YYYY-MM-DD in Luanda. */
export const documentCounts = (d: Pick<DocumentRow, 'status' | 'validUntil'>, today: string) =>
  d.status === 'accepted' && (d.validUntil === null || d.validUntil >= today)

export function checklist(
  kinds: DocumentKind[],
  docs: DocumentRow[],
  required: Iterable<string>,
  today: string,
): ChecklistItem[] {
  const owed = new Set(required)
  return kinds
    .map((kind): ChecklistItem => {
      const mine = docs.filter((d) => d.kind === kind.slug)
      const counting = mine.filter((d) => documentCounts(d, today))
      const latestDecided = mine
        .filter((d) => d.status !== 'submitted')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      const state: ItemState = counting.length ? 'accepted'
        : mine.some((d) => d.status === 'submitted') ? 'submitted'
        : latestDecided?.status === 'accepted' ? 'expired'
        : latestDecided ? 'rejected' : 'missing'
      // The accepted document that lasts longest; one that never expires wins.
      const validUntil = state !== 'accepted' || counting.some((d) => d.validUntil === null) ? null
        : counting.map((d) => d.validUntil!).sort().at(-1) ?? null
      return {
        kind,
        required: owed.has(kind.slug),
        state,
        note: state === 'rejected' ? latestDecided?.reviewNote ?? null : null,
        validUntil,
      }
    })
    .filter((item) => item.required || item.state !== 'missing')
}

/** Required kinds with nothing usable sent: missing, rejected, or expired. */
export const outstanding = (items: ChecklistItem[]) =>
  items.filter((i) => i.required && (i.state === 'missing' || i.state === 'rejected' || i.state === 'expired'))

/** Required kinds not yet accepted — what a reviewer still has to see. */
export const notYetAccepted = (items: ChecklistItem[]) =>
  items.filter((i) => i.required && i.state !== 'accepted')

/**
 * What the public «Verificado» says about a listing (0068):
 *   shown         verified, every required document accepted
 *   grace         verified before the rule, papers incomplete; the badge
 *                 stays until an administrator applies the rule
 *   missing       verified, but a required document is not accepted:
 *                 listed without the badge
 *   not_verified  not verified (pending, rejected, suspended, unverified)
 */
export type BadgeState = 'shown' | 'grace' | 'missing' | 'not_verified'

export function badgeState(p: { verificationStatus: string; documentsComplete: boolean; documentsGrace: boolean }): BadgeState {
  if (p.verificationStatus !== 'verified') return 'not_verified'
  if (p.documentsComplete) return 'shown'
  return p.documentsGrace ? 'grace' : 'missing'
}

/** "31/03/2027" from "2027-03-31". */
export const formatDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`
