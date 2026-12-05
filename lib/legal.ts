// Server-only. Reads the published legal documents, records who accepted
// which version, and lets administrators draft and publish new versions.
import 'server-only'

import type { PoolClient } from 'pg'
import {
  asSystem, asUser, asVisitor, isAlreadyExists, isInsufficientPrivilege, isNamed,
  CHECK_VIOLATION, INSUFFICIENT_PRIVILEGE,
} from '@/lib/db'
import { findPlaceholders } from '@/lib/legal-markdown'
import { LEGAL_KINDS, type LegalKind } from '@/lib/legal-docs'

export { LEGAL_KINDS, type LegalKind }

/**
 * Legal documents (slices 41 and 41b, 0042 and 0061). The wording is
 * NGUEZA's, written by people in the admin area; this module stores it,
 * shows the version in force, and records, for any version, who accepted
 * it, when and where. Nothing here publishes on its own.
 */

export type AcceptanceContext = 'signup' | 'booking' | 'supplier_signup'

/** One published version. title and body are null on the 0042 placeholders. */
export interface LegalVersion {
  id: string
  kind: LegalKind
  version: string
  publishedAt: Date
  title: string | null
  body: string | null
}

function toVersion(r: any): LegalVersion {
  return {
    id: r.id, kind: r.kind, version: r.version, publishedAt: new Date(r.published_at),
    title: r.title ?? null, body: r.body ?? null,
  }
}

// ---------------------------------------------------------------------
// Acceptance
// ---------------------------------------------------------------------

/**
 * Within a transaction already running as the person (asUser) — so RLS
 * checks they accept only for themselves, and only versions in force.
 */
export async function recordAcceptance(
  c: PoolClient, profileId: string, kinds: LegalKind[], context: AcceptanceContext, bookingId?: string,
): Promise<void> {
  await c.query(
    `insert into legal_acceptances (profile_id, document_id, context, booking_id)
     select $1, id, $3, $4 from legal_current where kind = any($2::text[])`,
    [profileId, kinds, context, bookingId ?? null],
  )
}

/**
 * At sign-up the person has no session yet when the address still needs
 * confirming, so this writes as the system — for the account Supabase
 * Auth has just created, and only after the action checked the box.
 */
export async function recordSignupAcceptance(profileId: string): Promise<void> {
  await asSystem(async (c) => {
    const exists = await c.query(`select 1 from profiles where id = $1`, [profileId])
    if (exists.rowCount === 0) return
    await c.query(
      `insert into legal_acceptances (profile_id, document_id, context)
       select $1, id, 'signup' from legal_current where kind in ('terms', 'privacy')`,
      [profileId],
    )
  })
}

// ---------------------------------------------------------------------
// Public pages
// ---------------------------------------------------------------------

/** The version of one kind in force now, or null when none is. */
export async function currentLegal(kind: LegalKind): Promise<LegalVersion | null> {
  return asVisitor(async (c) => {
    const { rows } = await c.query(
      `select id, kind, version, published_at, title, body from legal_current where kind = $1`, [kind])
    return rows[0] ? toVersion(rows[0]) : null
  })
}

export interface LegalPageData {
  /** In force now. */
  current: LegalVersion | null
  /** The one to show: ?versao= when it names a version, else the current. */
  shown: (LegalVersion & { upcoming: boolean }) | null
  /** Every version, newest first, upcoming ones included. */
  versions: Array<{ version: string; publishedAt: Date; hasText: boolean; upcoming: boolean }>
}

/**
 * Everything one public legal page shows. Published versions are public
 * (0042: legal_documents is readable by anyone), upcoming ones too: a
 * change announced in advance is the point of scheduling it.
 */
export async function legalPage(kind: LegalKind, requested?: string | null): Promise<LegalPageData> {
  return asVisitor(async (c) => {
    // A handful of versions per document over the years; the cap is a guard.
    const { rows } = await c.query(
      `select id, kind, version, published_at, title, body, published_at > now() as upcoming
         from legal_documents where kind = $1
        order by published_at desc, id desc
        limit 200`,
      [kind],
    )
    const all = rows.map((r: any) => ({ ...toVersion(r), upcoming: r.upcoming as boolean }))
    const current = all.find((v) => !v.upcoming) ?? null
    const asked = requested ? all.find((v) => v.version === requested) ?? null : null
    const strip = (v: (typeof all)[number] | null): LegalVersion | null =>
      v ? { id: v.id, kind: v.kind, version: v.version, publishedAt: v.publishedAt, title: v.title, body: v.body } : null
    const shown = asked ?? current
    return {
      current: strip(current),
      shown: shown ? { ...strip(shown)!, upcoming: shown.upcoming } : null,
      versions: all.map((v) => ({ version: v.version, publishedAt: v.publishedAt, hasText: v.body !== null, upcoming: v.upcoming })),
    }
  })
}

// ---------------------------------------------------------------------
// Administration (slice 41b)
// ---------------------------------------------------------------------

export interface LegalDraft {
  title: string
  body: string
  updatedAt: Date | null
  updatedBy: string | null
}

export interface LegalOverviewRow {
  kind: LegalKind
  current: { version: string; publishedAt: Date; hasText: boolean } | null
  upcoming: { version: string; publishedAt: Date } | null
  draft: LegalDraft
  /** The draft is not the text of the version in force (or none has text). */
  draftDiffers: boolean
  placeholders: number
}

const emptyDraft: LegalDraft = { title: '', body: '', updatedAt: null, updatedBy: null }

function toDraft(r: any): LegalDraft {
  if (!r || r.d_kind === null) return emptyDraft
  return { title: r.d_title, body: r.d_body, updatedAt: r.d_updated_at ? new Date(r.d_updated_at) : null, updatedBy: r.d_updated_by_email ?? null }
}

/** The six documents: what is in force, what is scheduled, and the draft. */
export async function legalOverview(adminId: string): Promise<LegalOverviewRow[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query(
      `select k.kind,
              cur.version as c_version, cur.published_at as c_published_at, cur.title as c_title, cur.body as c_body,
              up.version as u_version, up.published_at as u_published_at,
              d.kind as d_kind, d.title as d_title, d.body as d_body, d.updated_at as d_updated_at,
              pr.email as d_updated_by_email
         from unnest($1::text[]) with ordinality as k(kind, ord)
         left join legal_current cur on cur.kind = k.kind
         left join lateral (
           select version, published_at from legal_documents l
            where l.kind = k.kind and l.published_at > now()
            order by published_at limit 1) up on true
         left join legal_drafts d on d.kind = k.kind
         left join profiles pr on pr.id = d.updated_by
        order by k.ord`,
      [LEGAL_KINDS],
    )
    return rows.map((r: any) => {
      const draft = toDraft(r)
      return {
        kind: r.kind,
        current: r.c_version
          ? { version: r.c_version, publishedAt: new Date(r.c_published_at), hasText: r.c_body !== null }
          : null,
        upcoming: r.u_version ? { version: r.u_version, publishedAt: new Date(r.u_published_at) } : null,
        draft,
        draftDiffers: draft.title.trim() !== (r.c_title ?? '').trim() || draft.body !== (r.c_body ?? ''),
        placeholders: findPlaceholders(`${draft.title}\n${draft.body}`).length,
      }
    })
  })
}

export interface LegalHistoryEntry extends LegalVersion {
  upcoming: boolean
  publishedByEmail: string | null
}

/** One document's draft and every published version, newest first. */
export async function legalAdminDocument(
  adminId: string, kind: LegalKind,
): Promise<{ draft: LegalDraft; history: LegalHistoryEntry[] }> {
  return asUser(adminId, async (c) => {
    const draft = await c.query(
      `select d.kind as d_kind, d.title as d_title, d.body as d_body, d.updated_at as d_updated_at,
              pr.email as d_updated_by_email
         from legal_drafts d left join profiles pr on pr.id = d.updated_by
        where d.kind = $1`,
      [kind],
    )
    const history = await c.query(
      `select l.id, l.kind, l.version, l.published_at, l.title, l.body,
              l.published_at > now() as upcoming, pr.email as published_by_email
         from legal_documents l left join profiles pr on pr.id = l.published_by
        where l.kind = $1
        order by l.published_at desc, l.id desc
        limit 200`,
      [kind],
    )
    return {
      draft: toDraft(draft.rows[0]),
      history: history.rows.map((r: any) => ({ ...toVersion(r), upcoming: r.upcoming, publishedByEmail: r.published_by_email ?? null })),
    }
  })
}

export const DRAFT_TITLE_MAX = 120
export const DRAFT_BODY_MAX = 200_000

/** Saves the working draft of one kind. Who and when come from the session. */
export async function saveLegalDraft(
  adminId: string, kind: LegalKind, draft: { title: string; body: string },
): Promise<'ok' | 'too_long'> {
  const title = draft.title.trim()
  const body = draft.body.replace(/\r\n?/g, '\n')
  if (title.length > DRAFT_TITLE_MAX || body.length > DRAFT_BODY_MAX) return 'too_long'
  await asUser(adminId, (c) => c.query(
    `insert into legal_drafts (kind, title, body) values ($1, $2, $3)
     on conflict (kind) do update set title = excluded.title, body = excluded.body`,
    [kind, title, body],
  ))
  return 'ok'
}

export type PublishOutcome =
  | { ok: true; id: string }
  | { ok: false; reason: 'needs_mfa' | 'forbidden' | 'placeholder' | 'empty' | 'backdated' | 'version' | 'version_taken' }

/**
 * Publishes the saved draft of one kind as a new version. The database
 * decides everything (publish_legal_document, 0061): administrator, a
 * session that passed a second factor, no placeholder, not empty, not in
 * the past. `aal` is the one lib/auth.ts read from the verified token.
 */
export async function publishLegalDocument(
  adminId: string, aal: 'aal1' | 'aal2',
  input: { kind: LegalKind; version: string; effectiveAt: Date | null },
): Promise<PublishOutcome> {
  try {
    const id = await asUser(adminId, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `select publish_legal_document($1, $2, coalesce($3::timestamptz, now())) as id`,
        [input.kind, input.version, input.effectiveAt?.toISOString() ?? null],
      )
      return rows[0]!.id
    }, { aal })
    return { ok: true, id }
  } catch (error) {
    if (isAlreadyExists(error)) return { ok: false, reason: 'version_taken' }
    if (isNamed(error, INSUFFICIENT_PRIVILEGE, 'legal_publish_needs_aal2')) return { ok: false, reason: 'needs_mfa' }
    if (isInsufficientPrivilege(error)) return { ok: false, reason: 'forbidden' }
    const rules: Array<[string, 'placeholder' | 'empty' | 'backdated' | 'version']> = [
      ['legal_publish_placeholder', 'placeholder'], ['legal_publish_empty', 'empty'],
      ['legal_publish_backdated', 'backdated'], ['legal_publish_version', 'version'],
    ]
    for (const [constraint, reason] of rules) {
      if (isNamed(error, CHECK_VIOLATION, constraint)) return { ok: false, reason }
    }
    throw error
  }
}
