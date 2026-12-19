// Server-only. Hiding reported content and putting it back (slice 58c).
import 'server-only'

import { asUser, isConstraint } from '@/lib/db'
import { isResolveOutcome, type HideTarget, type ResolveOutcome, type RestoreOutcome } from '@/lib/moderation-labels'

/**
 * Every function here runs as the person it is for, so RLS decides what
 * they read (content_hides_read: an administrator, the supplier's owner
 * for a listing or a photograph, a review's author for a review) and the
 * two SECURITY DEFINER functions of 0066 decide what changes:
 * resolve_report() and restore_content(), which check is_admin()
 * themselves and write the audit log and the owner's notification.
 *
 * Whether hidden content is visible is not decided here: RLS and the
 * definer functions refuse it to everyone else on every read path.
 */

export type ResolveResult =
  | { ok: true; outcome: ResolveOutcome }
  | { ok: false; reason: 'choice_required' | 'not_applicable' | 'retry' }

/**
 * An administrator decides a report. `hide`: for an upheld report of a
 * listing, review or photograph, true (hide) or false (keep); null when
 * nothing was chosen, which the database refuses for those targets.
 * Two administrators deciding one report: the second answers
 * 'already_decided' and changes nothing.
 */
export async function decideReport(
  adminId: string,
  reportId: string,
  outcome: 'upheld' | 'dismissed',
  opts: { hide?: boolean | null; note?: string | null } = {},
): Promise<ResolveResult> {
  try {
    const value = await asUser(adminId, async (c) => {
      const { rows } = await c.query<{ outcome: string }>(
        `select resolve_report($1, $2, $3, $4) as outcome`,
        [reportId, outcome, opts.hide ?? null, opts.note ?? null],
      )
      return rows[0]?.outcome
    })
    if (!isResolveOutcome(value)) throw new Error(`resolve_report answered ${String(value)}`)
    return { ok: true, outcome: value }
  } catch (error) {
    if (isConstraint(error, 'report_hide_choice_required')) return { ok: false, reason: 'choice_required' }
    if (isConstraint(error, 'report_hide_not_applicable')) return { ok: false, reason: 'not_applicable' }
    // Another administrator changed this supplier's photographs at the same
    // moment (a cover hidden against the one that would replace it). The
    // decision rolled back whole; trying again sees their change.
    if (isConstraint(error, 'media_hidden_cover')) return { ok: false, reason: 'retry' }
    throw error
  }
}

export interface HiddenItem {
  id: string
  targetType: HideTarget
  targetId: string
  reason: string
  hiddenAt: string
  providerId: string
  providerName: string | null
  providerSlug: string | null
  /** A review's text, or a photograph's caption: what the administrator
   *  looks at before restoring. Null when the target was deleted since. */
  excerpt: string | null
  /** False when the review or photograph no longer exists. */
  exists: boolean
  /** Keyset position: hidden_at to the microsecond, then id. */
  cursor: string
}

export const HIDDEN_PAGE = 50

const HIDDEN_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

export function parseHiddenCursor(raw: string | undefined | null): { at: string; id: string } | null {
  const m = raw ? HIDDEN_CURSOR.exec(raw) : null
  return m ? { at: m[1]!, id: m[2]! } : null
}

/** What is hidden now, newest first, a page at a time (keyset, never OFFSET). */
export async function hiddenContentPage(
  adminId: string,
  opts: { after?: string | null; limit?: number } = {},
): Promise<{ items: HiddenItem[]; next: string | null }> {
  const after = parseHiddenCursor(opts.after)
  const size = opts.limit ?? HIDDEN_PAGE
  const rows = await asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select h.id, h.target_type, h.target_id, h.reason, h.hidden_at, h.provider_id,
              to_char(h.hidden_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at,
              p.name as provider_name, p.slug as provider_slug,
              case h.target_type when 'review' then rv.comment when 'media' then m.alt_text end as excerpt,
              case h.target_type when 'review' then rv.id is not null
                                 when 'media' then m.id is not null
                                 else p.id is not null end as target_exists
         from content_hides h
         left join providers p on p.id = h.provider_id
         left join reviews rv  on h.target_type = 'review' and rv.id = h.target_id
         left join media m     on h.target_type = 'media' and m.id = h.target_id
        where h.restored_at is null
          and ($1::timestamptz is null or (h.hidden_at, h.id) < ($1::timestamptz, $2::uuid))
        order by h.hidden_at desc, h.id desc
        limit $3`,
      [after?.at ?? null, after?.id ?? null, size + 1],
    )
    return rows
  })
  const items = rows.slice(0, size).map((r: any): HiddenItem => ({
    id: r.id,
    targetType: r.target_type,
    targetId: r.target_id,
    reason: r.reason,
    hiddenAt: r.hidden_at instanceof Date ? r.hidden_at.toISOString() : String(r.hidden_at),
    providerId: r.provider_id,
    providerName: r.provider_name,
    providerSlug: r.provider_slug,
    excerpt: r.excerpt,
    exists: r.target_exists,
    cursor: `${r.cursor_at}|${r.id}`,
  }))
  return { items, next: rows.length > size ? items[items.length - 1]!.cursor : null }
}

/** An administrator puts hidden content back. A second restore of the
 *  same hide (another administrator, a moment ago) answers 'not_hidden'. */
export async function restoreContent(adminId: string, hideId: string, note?: string | null): Promise<RestoreOutcome> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{ outcome: RestoreOutcome }>(
      `select restore_content($1, $2) as outcome`,
      [hideId, note ?? null],
    )
    return rows[0]!.outcome
  })
}

export interface OwnerHide {
  id: string
  targetType: 'provider' | 'media'
  targetId: string
  reason: string
  hiddenAt: string
}

/** What is hidden of one business, for its owner: the listing and any
 *  photograph. RLS gives them exactly these rows; reviews about them are
 *  their authors' to see, not theirs. */
export async function hiddenForProvider(ownerId: string, providerId: string): Promise<OwnerHide[]> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<any>(
      `select id, target_type, target_id, reason, hidden_at
         from content_hides
        where provider_id = $1 and restored_at is null and target_type in ('provider', 'media')
        order by hidden_at desc, id desc`,
      [providerId],
    )
    return rows.map((r: any): OwnerHide => ({
      id: r.id, targetType: r.target_type, targetId: r.target_id, reason: r.reason,
      hiddenAt: r.hidden_at instanceof Date ? r.hidden_at.toISOString() : String(r.hidden_at),
    }))
  })
}

export interface OwnReview {
  id: string
  ratingOverall: number
  comment: string | null
  /** The reason category when the review is hidden; null when it is public. */
  hiddenReason: string | null
}

/** The review this person left on their booking, hidden or not: its
 *  author reads it either way (reviews_public_read), marked when hidden. */
export async function myReviewForBooking(actorId: string, bookingId: string): Promise<OwnReview | null> {
  return asUser(actorId, async (c) => {
    const { rows } = await c.query<any>(
      `select r.id, r.rating_overall, r.comment,
              (select h.reason from content_hides h
                where h.target_type = 'review' and h.target_id = r.id and h.restored_at is null) as hidden_reason
         from reviews r
        where r.booking_id = $1 and r.author_id = $2`,
      [bookingId, actorId],
    )
    const r = rows[0]
    return r ? { id: r.id, ratingOverall: r.rating_overall, comment: r.comment, hiddenReason: r.hidden_reason } : null
  })
}
