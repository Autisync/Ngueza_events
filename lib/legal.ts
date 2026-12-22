// Server-only. Reads the published legal documents, records who accepted
// which version, and lets administrators draft and publish new versions.
import 'server-only'

import type { PoolClient } from 'pg'
import {
  asSystem, asUser, asVisitor, isAlreadyExists, isInsufficientPrivilege, isNamed,
  ALREADY_EXISTS, CHECK_VIOLATION, INSUFFICIENT_PRIVILEGE, type JwtClaims,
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
 * Auth has just created, and only after the action checked the box. The
 * box also says «Tenho 18 anos ou mais», recorded in age_confirmations
 * (slice 41c, 0065), so this account never sees /aceitar-termos.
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
    if (await acceptanceSchemaReady(c)) {
      await c.query(
        `insert into age_confirmations (profile_id) values ($1) on conflict (profile_id) do nothing`, [profileId])
    }
  })
}

// ---------------------------------------------------------------------
// The one-time acceptance screen (slice 41c)
// ---------------------------------------------------------------------

/**
 * Whether the database has 0065 (age_confirmations and its functions).
 *
 * Slice 41c is deployed BEFORE 0065 is applied: 0065 makes the database
 * refuse bookings, quotes, reviews, reports and supplier registration from
 * accounts without the 18+ statement, which is every account until the
 * screen records it, so it must never meet a build without the screen.
 * Until 0065 is in, this build asks nobody and records no 18+ statement,
 * as before; once the database answers yes, this process stops asking.
 */
let acceptanceSchema = false
export async function acceptanceSchemaReady(c: PoolClient): Promise<boolean> {
  if (!acceptanceSchema) {
    const { rows } = await c.query<{ ok: boolean }>(
      `select to_regprocedure('public.signup_requirements_missing(uuid)') is not null
          and to_regprocedure('public.accept_signup_terms(uuid[], boolean)') is not null
          and to_regclass('public.age_confirmations') is not null as ok`)
    acceptanceSchema = rows[0]?.ok === true
  }
  return acceptanceSchema
}

/**
 * What the account still lacks, of 'terms', 'privacy' and 'age', as the
 * select-list expression for a query on `profiles` (signup_requirements_missing,
 * 0065); nothing before 0065 is applied. Run as the system.
 */
export async function missingRequirementsSql(c: PoolClient, idColumn = 'id'): Promise<string> {
  return (await acceptanceSchemaReady(c)) ? `signup_requirements_missing(${idColumn})` : `'{}'::text[]`
}

/** A document the screen links to: the version in force of terms or privacy. */
export interface SignupDocument {
  id: string
  kind: 'terms' | 'privacy'
  version: string
  title: string | null
  url: string
}

/** The terms and privacy versions in force, terms first. Public facts (0042). */
export async function signupDocuments(): Promise<SignupDocument[]> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<SignupDocument>(
      `select id, kind, version, title, url from legal_current
        where kind in ('terms', 'privacy') order by kind = 'privacy', kind`)
    return rows
  })
}

export type AcceptOutcome = 'ok' | 'age_required' | 'stale' | 'forbidden'

/**
 * Records, for the signed-in person only, what their account still lacks:
 * the terms and privacy versions the screen showed (`documentIds`) and the
 * 18+ statement. accept_signup_terms() (0065) decides everything: it
 * refuses a version that is no longer in force ('stale', so the screen is
 * shown again with the new one) and a missing statement ('age_required').
 */
export async function acceptSignupTerms(
  who: string | JwtClaims, documentIds: string[], adult: boolean,
): Promise<AcceptOutcome> {
  try {
    await asUser(who, (c) => c.query(`select accept_signup_terms($1::uuid[], $2)`, [documentIds, adult]))
    return 'ok'
  } catch (error) {
    if (isNamed(error, CHECK_VIOLATION, 'signup_acceptance_stale')) return 'stale'
    if (isNamed(error, CHECK_VIOLATION, 'signup_acceptance_age')) return 'age_required'
    if (isInsufficientPrivilege(error)) return 'forbidden'
    throw error
  }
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

/** Whether a version of one kind is in force, without reading its text. */
export async function legalInForce(kind: LegalKind): Promise<{ version: string } | null> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ version: string }>(
      `select version from legal_current where kind = $1`, [kind])
    return rows[0] ?? null
  })
}

export interface LegalPageData {
  /** In force now. Its body only when it is the one shown. */
  current: (Omit<LegalVersion, 'body'> & { hasText: boolean }) | null
  /** The one to show, with its text: ?versao= when it names a version, else the current. */
  shown: (LegalVersion & { upcoming: boolean }) | null
  /** Every version, newest first, upcoming ones included. */
  versions: Array<{ version: string; publishedAt: Date; hasText: boolean; upcoming: boolean }>
}

/**
 * Everything one public legal page shows. Published versions are public
 * (0042: legal_documents is readable by anyone), upcoming ones too: a
 * change announced in advance is the point of scheduling it. The list
 * carries no text; only the version shown has its body read.
 */
export async function legalPage(kind: LegalKind, requested?: string | null): Promise<LegalPageData> {
  return asVisitor(async (c) => {
    // A handful of versions per document over the years; the cap is a guard.
    // The order matches legal_current's, so the page and the acceptance
    // records agree on which version is in force.
    const { rows } = await c.query(
      `select id, kind, version, published_at, title, body is not null as has_text,
              published_at > now() as upcoming
         from legal_documents where kind = $1
        order by published_at desc, id desc
        limit 200`,
      [kind],
    )
    const all = rows.map((r: any) => ({
      id: r.id as string, kind: r.kind as LegalKind, version: r.version as string,
      publishedAt: new Date(r.published_at), title: (r.title ?? null) as string | null,
      hasText: r.has_text as boolean, upcoming: r.upcoming as boolean,
    }))
    const current = all.find((v) => !v.upcoming) ?? null
    const asked = requested ? all.find((v) => v.version === requested) ?? null : null
    const shown = asked ?? current
    let body: string | null = null
    if (shown?.hasText) {
      const text = await c.query<{ body: string }>(`select body from legal_documents where id = $1`, [shown.id])
      body = text.rows[0]?.body ?? null
    }
    const strip = ({ upcoming: _upcoming, ...v }: (typeof all)[number]) => v
    return {
      current: current ? strip(current) : null,
      shown: shown
        ? { id: shown.id, kind: shown.kind, version: shown.version, publishedAt: shown.publishedAt,
            title: shown.title, body, upcoming: shown.upcoming }
        : null,
      versions: all.map((v) => ({ version: v.version, publishedAt: v.publishedAt, hasText: v.hasText, upcoming: v.upcoming })),
    }
  })
}

// ---------------------------------------------------------------------
// Administration (slice 41b)
// ---------------------------------------------------------------------

/**
 * An administrator on the session lib/auth.ts verified. `aal` comes from
 * that token, never from a form: writing a draft and publishing both need
 * 'aal2' (0061), and the database checks it, not this module.
 */
export interface AdminSession {
  id: string
  aal: 'aal1' | 'aal2'
}

const claims = (admin: AdminSession): JwtClaims => ({ sub: admin.id, aal: admin.aal })

export interface LegalDraft {
  title: string
  body: string
  updatedAt: Date | null
  updatedBy: string | null
  /** legal_draft_fingerprint() of the saved text; null when nothing is saved. */
  fingerprint: string | null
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

const emptyDraft: LegalDraft = { title: '', body: '', updatedAt: null, updatedBy: null, fingerprint: null }

function toDraft(r: any): LegalDraft {
  if (!r || r.d_kind === null) return emptyDraft
  return {
    title: r.d_title, body: r.d_body, updatedAt: r.d_updated_at ? new Date(r.d_updated_at) : null,
    updatedBy: r.d_updated_by_email ?? null, fingerprint: r.d_fingerprint ?? null,
  }
}

/** The six documents: what is in force, what is scheduled, and the draft. */
export async function legalOverview(adminId: string): Promise<LegalOverviewRow[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query(
      `select k.kind,
              cur.version as c_version, cur.published_at as c_published_at, cur.title as c_title, cur.body as c_body,
              up.version as u_version, up.published_at as u_published_at,
              d.kind as d_kind, d.title as d_title, d.body as d_body, d.updated_at as d_updated_at,
              legal_draft_fingerprint(d.title, d.body) as d_fingerprint,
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

export interface LegalHistoryEntry {
  id: string
  version: string
  publishedAt: Date
  title: string | null
  hasText: boolean
  upcoming: boolean
  publishedByEmail: string | null
  /** legal_draft_fingerprint() of its title and text, to compare with the draft's. */
  fingerprint: string | null
}

/**
 * One document's draft, every published version newest first (without
 * text), and the text of the one version `open` names, if any. Who
 * published comes from audit_log: published_by is not readable outside
 * the database (0061).
 */
export async function legalAdminDocument(
  adminId: string, kind: LegalKind, open?: string | null,
): Promise<{ draft: LegalDraft; history: LegalHistoryEntry[]; opened: LegalVersion | null }> {
  return asUser(adminId, async (c) => {
    const draft = await c.query(
      `select d.kind as d_kind, d.title as d_title, d.body as d_body, d.updated_at as d_updated_at,
              legal_draft_fingerprint(d.title, d.body) as d_fingerprint,
              pr.email as d_updated_by_email
         from legal_drafts d left join profiles pr on pr.id = d.updated_by
        where d.kind = $1`,
      [kind],
    )
    const history = await c.query(
      `select l.id, l.version, l.published_at, l.title, l.body is not null as has_text,
              case when l.body is not null then legal_draft_fingerprint(l.title, l.body) end as fingerprint,
              l.published_at > now() as upcoming, pub.email as published_by_email
         from legal_documents l
         left join lateral (
           select pr.email from audit_log a join profiles pr on pr.id = a.actor_id
            where a.target_type = 'legal_document' and a.target_id = l.id
            order by a.created_at limit 1) pub on true
        where l.kind = $1
        order by l.published_at desc, l.id desc
        limit 200`,
      [kind],
    )
    let opened: LegalVersion | null = null
    if (open) {
      const text = await c.query(
        `select id, kind, version, published_at, title, body from legal_documents
          where kind = $1 and version = $2 and body is not null`,
        [kind, open],
      )
      opened = text.rows[0] ? toVersion(text.rows[0]) : null
    }
    return {
      draft: toDraft(draft.rows[0]),
      history: history.rows.map((r: any) => ({
        id: r.id, version: r.version, publishedAt: new Date(r.published_at), title: r.title ?? null,
        hasText: r.has_text, upcoming: r.upcoming, publishedByEmail: r.published_by_email ?? null,
        fingerprint: r.fingerprint ?? null,
      })),
      opened,
    }
  })
}

export const DRAFT_TITLE_MAX = 120
export const DRAFT_BODY_MAX = 200_000

/**
 * Saves the working draft of one kind. Who and when come from the
 * session; the database refuses anyone but an administrator on an aal2
 * session (0061), which is 'forbidden' here.
 */
export async function saveLegalDraft(
  admin: AdminSession, kind: LegalKind, draft: { title: string; body: string },
): Promise<'ok' | 'too_long' | 'forbidden'> {
  const title = draft.title.trim()
  const body = draft.body.replace(/\r\n?/g, '\n')
  if (title.length > DRAFT_TITLE_MAX || body.length > DRAFT_BODY_MAX) return 'too_long'
  try {
    await asUser(claims(admin), (c) => c.query(
      `insert into legal_drafts (kind, title, body) values ($1, $2, $3)
       on conflict (kind) do update set title = excluded.title, body = excluded.body`,
      [kind, title, body],
    ))
  } catch (error) {
    if (isInsufficientPrivilege(error)) return 'forbidden'
    throw error
  }
  return 'ok'
}

export type PublishRefusal =
  | 'needs_mfa' | 'forbidden' | 'placeholder' | 'empty' | 'backdated' | 'too_far' | 'version'
  | 'version_taken' | 'same_instant' | 'draft_changed'

export type PublishOutcome = { ok: true; id: string } | { ok: false; reason: PublishRefusal }

/**
 * Publishes the saved draft of one kind as a new version, provided it is
 * still the text the administrator reviewed (`fingerprint`, from
 * legalAdminDocument at the review step). The database decides everything
 * (publish_legal_document, 0061): administrator, a session that passed a
 * second factor, the draft unchanged since review, no placeholder, not
 * empty, not in the past nor more than a year ahead, no other version at
 * the same instant.
 */
export async function publishLegalDocument(
  admin: AdminSession,
  input: { kind: LegalKind; version: string; effectiveAt: Date | null; fingerprint: string },
): Promise<PublishOutcome> {
  try {
    const id = await asUser(claims(admin), async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `select publish_legal_document($1, $2, $3, coalesce($4::timestamptz, now())) as id`,
        [input.kind, input.version, input.fingerprint, input.effectiveAt?.toISOString() ?? null],
      )
      return rows[0]!.id
    })
    return { ok: true, id }
  } catch (error) {
    if (isNamed(error, ALREADY_EXISTS, 'legal_documents_kind_effective_key')) return { ok: false, reason: 'same_instant' }
    if (isAlreadyExists(error)) return { ok: false, reason: 'version_taken' }
    if (isNamed(error, INSUFFICIENT_PRIVILEGE, 'legal_publish_needs_aal2')) return { ok: false, reason: 'needs_mfa' }
    if (isInsufficientPrivilege(error)) return { ok: false, reason: 'forbidden' }
    const rules: Array<[string, PublishRefusal]> = [
      ['legal_publish_placeholder', 'placeholder'], ['legal_publish_empty', 'empty'],
      ['legal_publish_backdated', 'backdated'], ['legal_publish_too_far', 'too_far'],
      ['legal_publish_version', 'version'], ['legal_publish_same_instant', 'same_instant'],
      ['legal_publish_draft_changed', 'draft_changed'],
    ]
    for (const [constraint, reason] of rules) {
      if (isNamed(error, CHECK_VIOLATION, constraint)) return { ok: false, reason }
    }
    throw error
  }
}
