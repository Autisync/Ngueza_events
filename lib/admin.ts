// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Administrative decisions.
import 'server-only'
import { isUuid } from '@/lib/safe'

import { asUser, isConstraint, type JwtClaims } from '@/lib/db'
import { isAccountStatusRefusal, type AccountStatusRefusal } from '@/lib/admin-user-labels'
import { documentStore } from '@/lib/media'

/**
 * Administration (§18, §25, §31).
 *
 * Every function runs as the signed-in administrator, so RLS decides what
 * is visible and the 0018 triggers record what changed. Nothing here uses
 * the service role — an administrator's decisions must be attributable,
 * and `auth.uid()` is what makes them so. A service-role connection would
 * write `actor_id = null` into the audit trail, which is precisely the row
 * somebody needs six months later.
 */

export interface QueueCounts {
  pendingProviders: number
  submittedDocuments: number
  openReports: number
  submittedPayments: number
  openSupport: number
  /** Parceiros flagged for repeated cancellations, not yet reviewed (0069). */
  cancellationFlags: number
}

export async function queueCounts(adminId: string): Promise<QueueCounts> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{
      providers: string; documents: string; reports: string; payments: string; support: string
      flags: string
    }>(
      `select
         (select count(*) from providers where verification_status = 'pending')::text as providers,
         (select count(*) from provider_documents where status = 'submitted')::text  as documents,
         (select count(*) from reports where status in ('open','reviewing'))::text    as reports,
         (select count(*) from payments where status = 'submitted')::text             as payments,
         (select count(*) from support_requests where status = 'open')::text          as support,
         (select count(*) from provider_cancellation_flags where status = 'open')::text as flags`,
    )
    const r = rows[0]!
    return {
      pendingProviders: Number(r.providers),
      submittedDocuments: Number(r.documents),
      openReports: Number(r.reports),
      submittedPayments: Number(r.payments),
      openSupport: Number(r.support),
      cancellationFlags: Number(r.flags),
    }
  })
}

export type DecisionKind = 'provider' | 'document' | 'payment' | 'support' | 'report' | 'flag'

export interface Decision {
  kind: DecisionKind
  id: string
  /** The parceiro or booking its page opens, where that is not the id. */
  refId: string | null
  title: string
  detail: string | null
  since: string
}

/** Longest wait first, across every kind, so the top row is the one to open. */
export const DECISION_LIMIT = 12

/**
 * Everything that waits on an administrator, as one queue (slice 92).
 * A parceiro under review is one decision whatever papers came with it;
 * papers sent later by one already decided are one decision per parceiro.
 * `oldest` is the longest wait of each kind, over all of it, not the page.
 */
export async function decisionQueue(adminId: string): Promise<{
  items: Decision[]; total: number; byKind: Partial<Record<DecisionKind, { count: number; oldest: string }>>
}> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{
      kind: DecisionKind; id: string; ref_id: string | null; title: string; detail: string | null; since: string
      n: number; oldest: string; total: number
    }>(
      `with waiting as (
         select 'provider' as kind, p.id::text as id, p.id::text as ref_id, p.name as title,
                cat.name || ' · ' || loc.name as detail, coalesce(p.submitted_at, p.updated_at) as since
           from providers p
           join categories cat on cat.id = p.category_id
           join locations  loc on loc.id = p.location_id
          where p.verification_status = 'pending'
         union all
         select 'document', p.id::text, p.id::text, p.name,
                count(*)::text || case when count(*) = 1 then ' documento' else ' documentos' end, min(d.created_at)
           from provider_documents d
           join providers p on p.id = d.provider_id
          where d.status = 'submitted' and p.verification_status <> 'pending'
          group by p.id, p.name
         union all
         select 'payment', pay.id::text, pay.booking_id::text, pr.name, coalesce(cl.full_name, cl.email::text), pay.created_at
           from payments pay
           join bookings b   on b.id = pay.booking_id
           join providers pr on pr.id = b.provider_id
           left join profiles cl on cl.id = b.client_id
          where pay.status = 'submitted'
         union all
         select 'support', s.id::text, null, s.email::text, s.topic, s.created_at
           from support_requests s where s.status = 'open'
         union all
         select 'report', r.id::text, null, r.reason, r.target_type, r.created_at
           from reports r where r.status in ('open', 'reviewing')
         union all
         select 'flag', f.id::text, p.id::text, p.name, cardinality(f.cancellation_event_ids)::text, f.created_at
           from provider_cancellation_flags f
           join providers p on p.id = f.provider_id
          where f.status = 'open'
       )
       select w.*, count(*) over (partition by kind)::int as n, min(since) over (partition by kind) as oldest,
              count(*) over ()::int as total
         from waiting w
        order by since, id`,
    )
    const byKind: Partial<Record<DecisionKind, { count: number; oldest: string }>> = {}
    for (const r of rows) byKind[r.kind] ??= { count: r.n, oldest: r.oldest }
    return {
      items: rows.slice(0, DECISION_LIMIT).map((r) => ({
        kind: r.kind, id: r.id, refId: r.ref_id, title: r.title, detail: r.detail, since: r.since,
      })),
      total: rows[0]?.total ?? 0,
      byKind,
    }
  })
}

export interface QueueItem {
  id: string
  name: string
  slug: string
  supplierType: 'venue' | 'service'
  verificationStatus: string
  isPublished: boolean
  categoryName: string
  locationName: string
  ownerEmail: string
  documentCount: number
  serviceCount: number
  submittedAt: string
}

export async function verificationQueue(adminId: string, status = 'pending'): Promise<QueueItem[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select p.id, p.name, p.slug, p.supplier_type, p.verification_status, p.is_published,
              cat.name as category_name, loc.name as location_name,
              pr.email as owner_email, coalesce(p.submitted_at, p.updated_at) as submitted_at,
              (select count(*) from provider_documents d where d.provider_id = p.id)::int as document_count,
              (select count(*) from services s where s.provider_id = p.id and s.is_active)::int as service_count
         from providers p
         join categories cat on cat.id = p.category_id
         join locations  loc on loc.id = p.location_id
         -- The owner through provider_private() (0057): providers.owner_id
         -- is not a column a signed-in user reads, administrators included.
         cross join lateral provider_private(p.id) pv
         join profiles   pr  on pr.id  = pv.owner_id
         -- Not columns a signed-in user reads (0068): the flags function
         -- serves them to administrators.
         left join lateral provider_document_flags(p.id) df on true
        where case $1
                when 'all' then true
                -- Listed without the «Verificado» badge: a required paper
                -- is not accepted, and no grace (0068, slice 54a).
                when 'sem_selo' then p.verification_status = 'verified'
                                     and not df.documents_complete and not df.documents_grace
                -- Verified before the rule, papers incomplete, badge kept.
                when 'tolerancia' then df.documents_grace
                else p.verification_status = $1
              end
        -- When it was submitted, not when it was last edited: editing a
        -- pending profile used to send it to the back of the queue.
        order by coalesce(p.submitted_at, p.updated_at) asc`,
      [status],
    )
    return rows.map((r) => ({
      id: r.id, name: r.name, slug: r.slug, supplierType: r.supplier_type,
      verificationStatus: r.verification_status, isPublished: r.is_published,
      categoryName: r.category_name, locationName: r.location_name,
      ownerEmail: r.owner_email, documentCount: r.document_count,
      serviceCount: r.service_count, submittedAt: r.submitted_at,
    }))
  })
}

export interface ReviewDocument {
  id: string
  kind: string
  status: string
  originalFilename: string | null
  contentType: string | null
  byteSize: number | null
  reviewNote: string | null
  /** Last valid day (YYYY-MM-DD), or null: does not expire. */
  validUntil: string | null
}

export async function providerForReview(adminId: string, providerId: string) {
  if (!isUuid(providerId)) return null
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      // Named columns: the street is read through provider_address() (0051),
      // the owner and the rejection reason through provider_private() (0057).
      `select p.id, p.name, p.slug, p.supplier_type, p.description, p.phone, p.whatsapp,
              p.website, p.years_active_declared, p.verification_status, p.is_published,
              df.documents_complete, df.documents_grace,
              pv.rejection_reason, pv.owner_id, p.address_visibility,
              (select a.address_line from provider_address(p.id) a) as address_line,
              cat.name as category_name, loc.name as location_name,
              pr.email as owner_email, pr.full_name as owner_name,
              pr.phone_verified, pr.email_verified, pr.status as owner_status,
              pr.suspension_reason as owner_suspension_reason
         from providers p
         join categories cat on cat.id = p.category_id
         join locations  loc on loc.id = p.location_id
         cross join lateral provider_private(p.id) pv
         join profiles   pr  on pr.id  = pv.owner_id
         left join lateral provider_document_flags(p.id) df on true
        where p.id = $1`,
      [providerId],
    )
    const p = rows[0]
    if (!p) return null

    const documents = await c.query<any>(
      `select id, kind, status, original_filename, content_type, byte_size, review_note,
              valid_until::text as valid_until
         from provider_documents where provider_id = $1 order by created_at`,
      [providerId],
    )
    const services = await c.query<any>(
      `select id, name, price_mode, price_minor, price_max_minor, price_unit,
              fulfilment_model, concurrency_limit
         from services where provider_id = $1 and is_active order by name`,
      [providerId],
    )
    const history = await c.query<any>(
      `select a.created_at, a.before, a.after, pr.email as actor_email
         from audit_log a
         left join profiles pr on pr.id = a.actor_id
        where a.target_type = 'provider' and a.target_id = $1
        order by a.created_at desc limit 20`,
      [providerId],
    )

    return {
      id: p.id, name: p.name, slug: p.slug, supplierType: p.supplier_type,
      description: p.description, addressLine: p.address_line,
      phone: p.phone, whatsapp: p.whatsapp, website: p.website,
      yearsActiveDeclared: p.years_active_declared,
      verificationStatus: p.verification_status, isPublished: p.is_published,
      documentsComplete: p.documents_complete as boolean, documentsGrace: p.documents_grace as boolean,
      rejectionReason: p.rejection_reason,
      categoryName: p.category_name, locationName: p.location_name,
      ownerId: p.owner_id, ownerEmail: p.owner_email, ownerName: p.owner_name,
      ownerStatus: p.owner_status,
      ownerSuspensionReason: p.owner_suspension_reason as string | null,
      emailVerified: p.email_verified, phoneVerified: p.phone_verified,
      documents: documents.rows.map((d): ReviewDocument => ({
        id: d.id, kind: d.kind, status: d.status,
        originalFilename: d.original_filename, contentType: d.content_type,
        byteSize: d.byte_size, reviewNote: d.review_note, validUntil: d.valid_until,
      })),
      services: services.rows,
      history: history.rows,
    }
  })
}

/**
 * A short-lived read URL for one identity document.
 *
 * The bucket is private, so this is the only way to see the file — and the
 * caller must be able to read the row through RLS first, which only an
 * administrator or the owner can.
 */
export async function documentViewUrl(adminId: string, documentId: string): Promise<string | null> {
  const externalId = await asUser(adminId, async (c) => {
    const { rows } = await c.query<{ external_id: string }>(
      `select external_id from provider_documents where id = $1`,
      [documentId],
    )
    return rows[0]?.external_id ?? null
  })
  if (!externalId) return null
  // Minutes, not hours: a forwarded link should stop working quickly.
  return documentStore().presignRead(externalId, 180)
}

/**
 * Accepts or rejects one document. An accepted one may carry its last
 * valid day (an identity card's expiry, YYYY-MM-DD): from the day after,
 * it no longer counts towards «Verificado» (0068). A rejected one never
 * keeps an expiry.
 */
export async function decideDocument(
  adminId: string,
  documentId: string,
  decision: 'accepted' | 'rejected',
  note?: string,
  validUntil?: string | null,
): Promise<void> {
  await asUser(adminId, (c) =>
    c.query(
      `update provider_documents
          set status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now(),
              valid_until = case when $2 = 'accepted' then $5::date end
        where id = $1`,
      [documentId, decision, note ?? null, adminId, validUntil ?? null],
    ),
  )
}

/**
 * §25 — the decision itself.
 *
 * Verifying also publishes. A supplier who has submitted paperwork and
 * waited is not then expecting to hunt for a second button; leaving them
 * verified-but-invisible is how a cold-start catalogue stays empty. They
 * can unpublish from their own dashboard at any time.
 */
export async function verifyProvider(adminId: string, providerId: string): Promise<void> {
  await asUser(adminId, (c) =>
    c.query(
      `update providers
          set verification_status = 'verified', verified_at = now(), verified_by = $2,
              rejection_reason = null, is_published = true
        where id = $1`,
      [providerId, adminId],
    ),
  )
}

export async function rejectProvider(
  adminId: string,
  providerId: string,
  reason: string,
): Promise<void> {
  await asUser(adminId, (c) =>
    c.query(
      `update providers
          set verification_status = 'rejected', rejection_reason = $2, is_published = false
        where id = $1`,
      [providerId, reason],
    ),
  )
}

export async function suspendProvider(
  adminId: string,
  providerId: string,
  reason: string,
): Promise<void> {
  await asUser(adminId, (c) =>
    c.query(
      `update providers
          set verification_status = 'suspended', rejection_reason = $2, is_published = false
        where id = $1`,
      [providerId, reason],
    ),
  )
}

export async function reinstateProvider(adminId: string, providerId: string): Promise<void> {
  await asUser(adminId, (c) =>
    c.query(
      `update providers
          set verification_status = 'verified', rejection_reason = null, is_published = true
        where id = $1 and verification_status = 'suspended'`,
      [providerId],
    ),
  )
}

export type AccountStatusResult = { ok: true } | { ok: false; reason: AccountStatusRefusal }

/** A suspension reason the person will read: 3 to 1000 characters, the
 *  same bounds as the column's CHECK (0067). */
export const SUSPENSION_REASON_MIN = 3
export const SUSPENSION_REASON_MAX = 1000

/** §18 — suspending the account behind the listings. An administrator's
 *  account is the database's to guard (profiles_guard_admin_role, 0060):
 *  an aal2 session, never one's own, never the last active
 *  administrator. Such a refusal comes back as its reason; anything else
 *  is thrown.
 *
 *  Suspending needs a reason (slice 35b): it is emailed to the person
 *  with how to appeal, so it is written for them, never an internal note.
 *  The update only applies when the status actually changes, so a second
 *  click or a replayed form changes nothing, writes no audit row and so
 *  sends no second email (0067). Reinstating clears the reason. An
 *  erased account is never reactivated or suspended (refusal 'deleted',
 *  profiles_guard_erased, 0067). */
export async function setAccountStatus(
  admin: string | JwtClaims,
  profileId: string,
  status: 'active' | 'suspended',
  reason?: string | null,
): Promise<AccountStatusResult> {
  const text = (reason ?? '').trim()
  // Counted in characters (code points), as the column's char_length
  // CHECK counts them, not in UTF-16 units: '😀😀' is two, not four.
  const length = [...text].length
  if (status === 'suspended'
      && (length < SUSPENSION_REASON_MIN || length > SUSPENSION_REASON_MAX)) {
    return { ok: false, reason: 'reason' }
  }
  try {
    await asUser(admin, (c) =>
      c.query(
        `update profiles set status = $2, suspension_reason = $3
          where id = $1 and status is distinct from $2`,
        [profileId, status, status === 'suspended' ? text : null],
      ),
    )
    return { ok: true }
  } catch (error) {
    const name = typeof error === 'object' && error !== null
      ? ((error as { constraint?: string }).constraint ?? '') : ''
    // Should the app's count and the column's CHECK ever disagree, the
    // administrator still reads the reason's bounds, not a server error.
    if (name === 'profiles_suspension_reason_check') return { ok: false, reason: 'reason' }
    const refusal = name.startsWith('admin_status_') ? name.slice('admin_status_'.length) : ''
    if (isAccountStatusRefusal(refusal)) return { ok: false, reason: refusal }
    throw error
  }
}

// ---------------------------------------------------------------------
// Reports (§30, §31)
// ---------------------------------------------------------------------
export interface QueuedReport {
  id: string
  targetType: 'provider' | 'review' | 'media' | 'booking'
  targetId: string
  reason: string
  detail: string | null
  status: string
  createdAt: string
  /** Who reported: a signed-in account, or a visitor's confirmed email
   *  (slice 58). Null: an old anonymous row, a deleted account, or an
   *  email cleared after retention. `verified` is false for a row from
   *  before 0063, whose reporter_id anyone could have chosen. */
  reporter: { kind: 'account' | 'email'; email: string; verified: boolean } | null
  /** The supplier the target belongs to, whatever the target is. */
  providerId: string | null
  providerName: string | null
  providerSlug: string | null
  reviewComment: string | null
  /** The target is already hidden, by an earlier decision on another
   *  report of it (slice 58c). */
  alreadyHidden: boolean
  /** Keyset position (created_at to the microsecond, id): pass it back as
   *  `after` for the reports that follow this one. */
  cursor: string
}

/** How many open reports the queue shows at once, oldest first. Anyone
 *  can file one now (slice 58), so the page never loads them all. */
export const REPORT_QUEUE_PAGE = 50

const REPORT_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

/** A cursor from the URL, or null when it is missing or malformed (the
 *  queue then starts from the oldest). */
export function parseReportCursor(raw: string | undefined | null): { at: string; id: string } | null {
  const m = raw ? REPORT_CURSOR.exec(raw) : null
  return m ? { at: m[1]!, id: m[2]! } : null
}

/** Open reports, oldest first, a page at a time. Keyset, never OFFSET. */
export async function reportQueue(
  adminId: string,
  opts: { after?: string | null; limit?: number } = {},
): Promise<QueuedReport[]> {
  const after = parseReportCursor(opts.after)
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select r.id, r.target_type, r.target_id, r.reason, r.detail, r.status, r.created_at,
              to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at,
              pr.email as account_email, r.reporter_email, r.reporter_verified,
              coalesce(p.id, rp.id, mp.id, bp.id)         as provider_id,
              coalesce(p.name, rp.name, mp.name, bp.name) as provider_name,
              coalesce(p.slug, rp.slug, mp.slug, bp.slug) as provider_slug,
              rv.comment as review_comment,
              -- An administrator reads every content_hides row (0066);
              -- content_is_hidden() is for the database's own code only.
              exists (select 1 from content_hides h
                       where h.target_type = r.target_type and h.target_id = r.target_id
                         and h.restored_at is null) as already_hidden
         from reports r
         left join profiles pr  on pr.id = r.reporter_id
         left join providers p  on r.target_type = 'provider' and p.id = r.target_id
         left join reviews rv   on r.target_type = 'review' and rv.id = r.target_id
         left join providers rp on rp.id = rv.provider_id
         left join media m      on r.target_type = 'media' and m.id = r.target_id
         left join providers mp on mp.id = m.provider_id
         left join bookings b   on r.target_type = 'booking' and b.id = r.target_id
         left join providers bp on bp.id = b.provider_id
        where r.status in ('open','reviewing')
          and ($1::timestamptz is null or (r.created_at, r.id) > ($1::timestamptz, $2::uuid))
        order by r.created_at, r.id
        limit $3`,
      [after?.at ?? null, after?.id ?? null, opts.limit ?? REPORT_QUEUE_PAGE],
    )
    return rows.map((r: any): QueuedReport => ({
      id: r.id,
      targetType: r.target_type,
      targetId: r.target_id,
      reason: r.reason,
      detail: r.detail,
      status: r.status,
      createdAt: r.created_at,
      reporter: r.account_email ? { kind: 'account', email: r.account_email, verified: r.reporter_verified }
        : r.reporter_email ? { kind: 'email', email: r.reporter_email, verified: r.reporter_verified } : null,
      providerId: r.provider_id,
      providerName: r.provider_name,
      providerSlug: r.provider_slug,
      reviewComment: r.review_comment,
      alreadyHidden: r.already_hidden,
      cursor: `${r.cursor_at}|${r.id}`,
    }))
  })
}

/**
 * One page of the queue, and the cursor of the next page only when there
 * is one: it reads one row more than it shows, so a queue of exactly 50
 * does not offer «Denúncias seguintes →» onto an empty page.
 */
export async function reportQueuePage(
  adminId: string,
  opts: { after?: string | null; limit?: number } = {},
): Promise<{ reports: QueuedReport[]; next: string | null }> {
  const size = opts.limit ?? REPORT_QUEUE_PAGE
  const rows = await reportQueue(adminId, { after: opts.after, limit: size + 1 })
  const reports = rows.slice(0, size)
  return { reports, next: rows.length > size ? reports[reports.length - 1]!.cursor : null }
}

// Deciding a report is decideReport() in lib/moderation.ts (slice 58c):
// upholding may hide what was reported, through resolve_report().

// ---------------------------------------------------------------------
export async function recentAudit(adminId: string, limit = 60) {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select a.id, a.created_at, a.target_type, a.target_id, a.before, a.after,
              pr.email as actor_email,
              case a.target_type
                when 'provider' then (select x.name from providers x where x.id::text = a.target_id::text)
                when 'category' then (select x.name from categories x where x.id::text = a.target_id::text)
                when 'service'  then (select x.name from services x where x.id::text = a.target_id::text)
                when 'profile'  then (select x.email::text from profiles x where x.id::text = a.target_id::text)
              end as target_name
         from audit_log a
         left join profiles pr on pr.id = a.actor_id
        order by a.created_at desc, a.id desc
        limit $1`,
      [limit],
    )
    return rows
  })
}

// ---------------------------------------------------------------------
// Payment proofs (§28, §29) — reviewing what a client submitted,
// deciding nothing about the money itself. Confirming here only marks
// the record; it is still the supplier who decides, from their own
// booking screen, that the booking is actually paid.
// ---------------------------------------------------------------------

export interface PaymentQueueItem {
  id: string
  bookingId: string
  providerName: string
  clientName: string | null
  clientEmail: string | null
  amountMinor: string
  currency: string
  reference: string | null
  createdAt: string
  documentId: string | null
}

export async function paymentQueue(adminId: string): Promise<PaymentQueueItem[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select p.id, p.booking_id, p.amount_minor, p.currency, p.reference, p.created_at,
              p.proof_document_id, pr.name as provider_name,
              cl.full_name as client_name, cl.email as client_email
         from payments p
         join bookings b   on b.id = p.booking_id
         join providers pr on pr.id = b.provider_id
         left join profiles cl on cl.id = b.client_id
        where p.status = 'submitted'
        order by p.created_at`,
    )
    return rows.map((r: any) => ({
      id: r.id, bookingId: r.booking_id, providerName: r.provider_name,
      clientName: r.client_name, clientEmail: r.client_email,
      amountMinor: r.amount_minor, currency: r.currency, reference: r.reference,
      createdAt: r.created_at, documentId: r.proof_document_id,
    }))
  })
}

/** Minutes, not hours: a forwarded link should stop working quickly —
 *  the same rule documentViewUrl uses for identity paperwork. */
export async function paymentProofUrl(adminId: string, documentId: string): Promise<string | null> {
  const externalId = await asUser(adminId, async (c) => {
    const { rows } = await c.query<{ external_id: string }>(
      `select external_id from payment_documents where id = $1`,
      [documentId],
    )
    return rows[0]?.external_id ?? null
  })
  if (!externalId) return null
  return documentStore().presignRead(externalId, 180)
}

export async function decidePayment(
  adminId: string,
  paymentId: string,
  decision: 'confirmed' | 'failed',
): Promise<boolean> {
  return asUser(adminId, async (c) => {
    const result = await c.query(
      `update payments set status = $2, confirmed_by = $3, confirmed_at = now()
        where id = $1 and status = 'submitted'`,
      [paymentId, decision, adminId],
    )
    return (result.rowCount ?? 0) > 0
  })
}

// ---------------------------------------------------------------------
// The waitlist (§37, slice 00.5/24) — not a marketing list to admin has
// wondered about, the evidence that was the whole point of collecting
// it: which categories and municípios people actually want, so
// recruitment (and eventually a real campaign, once "systems are
// ready") knows where to go.
// ---------------------------------------------------------------------

export interface WaitlistSubscriber {
  id: string
  email: string
  audience: 'client' | 'provider'
  status: 'pending' | 'confirmed' | 'unsubscribed' | 'bounced' | 'complained'
  categoryNames: string[]
  locationNames: string[]
  otherCategory: string | null
  otherLocation: string | null
  eventMonth: string | null
  source: string | null
  sourceDetail: string | null
  createdAt: string
  confirmedAt: string | null
}

export async function waitlistSubscribers(
  adminId: string,
  filter?: { status?: string },
): Promise<WaitlistSubscriber[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select
         s.id, s.email, s.audience, s.status, s.source, s.source_detail,
         s.interests, s.created_at, s.confirmed_at,
         (select array_agg(cat.name order by cat.name) from categories cat
           where cat.id::text in (
             select jsonb_array_elements_text(coalesce(s.interests->'categories', '[]'::jsonb))
           )
         ) as category_names,
         (select array_agg(loc.name order by loc.name) from locations loc
           where loc.id::text in (
             select jsonb_array_elements_text(coalesce(s.interests->'locations', '[]'::jsonb))
           )
         ) as location_names
       from newsletter_subscribers s
       where $1::text is null or s.status = $1
       order by s.created_at desc
       limit 300`,
      [filter?.status ?? null],
    )
    return rows.map((r: any) => ({
      id: r.id,
      email: r.email,
      audience: r.audience,
      status: r.status,
      categoryNames: r.category_names ?? [],
      locationNames: r.location_names ?? [],
      otherCategory: r.interests?.other_category ?? null,
      otherLocation: r.interests?.other_location ?? null,
      eventMonth: r.interests?.event_month ?? null,
      source: r.source,
      sourceDetail: r.source_detail,
      createdAt: r.created_at,
      confirmedAt: r.confirmed_at,
    }))
  })
}

export interface WaitlistDemandRow {
  name: string
  count: number
}

/** What tells recruitment where to go, made explicit: how many people —
 *  pending or confirmed, either way they typed a real interest — want
 *  each category and each município. */
export async function waitlistDemand(
  adminId: string,
): Promise<{ categories: WaitlistDemandRow[]; locations: WaitlistDemandRow[] }> {
  return asUser(adminId, async (c) => {
    const categories = await c.query<{ name: string; n: string }>(
      `select cat.name, count(distinct s.id)::text as n
         from newsletter_subscribers s,
              lateral jsonb_array_elements_text(coalesce(s.interests->'categories', '[]'::jsonb)) as cat_id
         join categories cat on cat.id::text = cat_id
        where s.status in ('confirmed', 'pending') and s.audience = 'client'
        group by cat.name
        order by count(distinct s.id) desc, cat.name
        limit 12`,
    )
    const locations = await c.query<{ name: string; n: string }>(
      `select loc.name, count(distinct s.id)::text as n
         from newsletter_subscribers s,
              lateral jsonb_array_elements_text(coalesce(s.interests->'locations', '[]'::jsonb)) as loc_id
         join locations loc on loc.id::text = loc_id
        where s.status in ('confirmed', 'pending') and s.audience = 'client'
        group by loc.name
        order by count(distinct s.id) desc, loc.name
        limit 12`,
    )
    return {
      categories: categories.rows.map((r) => ({ name: r.name, count: Number(r.n) })),
      locations: locations.rows.map((r) => ({ name: r.name, count: Number(r.n) })),
    }
  })
}

/** How a booking of an offering behaves (0053, slice 56). */
export const FULFILMENT_MODELS = ['exclusive_slot', 'capacity_slot', 'on_request'] as const
export type FulfilmentModel = (typeof FULFILMENT_MODELS)[number]

/**
 * An administrator sets how an offering is booked, and how many bookings
 * of it may overlap (null: the supplier's own limit). Suppliers cannot:
 * services_guard_fulfilment refuses them. Audited (services_audit).
 * Bookings already made keep their shape (bookings_set_shape, 0053).
 */
export async function setServiceFulfilment(
  adminId: string, serviceId: string, model: FulfilmentModel, concurrencyLimit: number | null,
): Promise<'ok' | 'not_found' | 'in_use'> {
  try {
    return await asUser(adminId, async (c) => {
      const { rowCount } = await c.query(
        `update services set fulfilment_model = $2,
              concurrency_limit = case when $2 = 'capacity_slot' then $3::int else null end
        where id = $1`,
        [serviceId, model, concurrencyLimit],
      )
      return (rowCount ?? 0) > 0 ? 'ok' : 'not_found'
    })
  } catch (error) {
    // services_guard_fulfilment (0053): not while bookings of it are open.
    if (isConstraint(error, 'services_fulfilment_in_use')) return 'in_use'
    throw error
  }
}
