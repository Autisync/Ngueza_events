import 'server-only'

import { z } from 'zod'
import { ALREADY_EXISTS, asSystem, asUser } from '@/lib/db'

/**
 * Which papers a parceiro owes before it shows «Verificado» (slice 54a,
 * 0068), managed by administrators at /admin/documentos.
 *
 * A requirement names a document kind and, optionally, a category (that
 * category and everything beneath it) and a supplier type. The database
 * works out each parceiro's set and whether it is complete; nothing here
 * decides that. Every call runs as the administrator, so RLS refuses
 * anyone else and the audit log names who changed what.
 */

export type ScopeType = 'venue' | 'service'

export interface Requirement {
  id: string
  kind: string
  kindName: string
  kindActive: boolean
  categoryId: string | null
  categoryName: string | null
  supplierType: ScopeType | null
  /** Parceiros, in any state, this row reaches today. */
  reach: number
}

export async function listRequirements(adminId: string): Promise<Requirement[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select r.id, r.kind, k.name as kind_name, k.is_active as kind_active,
              r.category_id, cat.name as category_name, r.supplier_type,
              (select count(*) from providers p
                where (r.supplier_type is null or p.supplier_type = r.supplier_type)
                  and (r.category_id is null
                       or p.category_id in (select id from category_descendants(r.category_id))
                       or exists (select 1 from services s
                                   where s.provider_id = p.id and s.is_active
                                     and s.category_id in (select id from category_descendants(r.category_id)))))::int as reach
         from document_requirements r
         join document_kinds k on k.slug = r.kind
         left join categories cat on cat.id = r.category_id
        order by r.category_id is not null, cat.name nulls first, r.supplier_type nulls first, k.sort_order, k.name`,
    )
    return rows.map((r: any) => ({
      id: r.id, kind: r.kind, kindName: r.kind_name, kindActive: r.kind_active,
      categoryId: r.category_id, categoryName: r.category_name, supplierType: r.supplier_type,
      reach: r.reach,
    }))
  })
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)

export const requirementInput = z.object({
  kind: z.string().regex(/^[a-z0-9]+(_[a-z0-9]+)*$/).max(60),
  categoryId: z.union([z.literal(''), uuid]).transform((v) => v || null),
  supplierType: z.enum(['', 'venue', 'service']).transform((v) => (v || null) as ScopeType | null),
})
export type RequirementInput = z.infer<typeof requirementInput>

export type AddResult = 'ok' | 'duplicate' | 'unknown'

export interface RequirementPreview {
  /** Parceiros, in any state, the requirement would reach. */
  reach: number
  /** Of those, how many show «Verificado» today and would stop at once:
   *  no accepted, unexpired document of this kind, and no grace. */
  losing: number
}

/** What adding a requirement would do, worked out by the database before
 *  the administrator confirms it (0068). */
export async function previewRequirement(adminId: string, input: RequirementInput): Promise<RequirementPreview> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{ reach: number; losing: number }>(
      `select reach, losing from document_requirement_preview($1, $2, $3)`,
      [input.kind, input.categoryId, input.supplierType])
    return { reach: rows[0]?.reach ?? 0, losing: rows[0]?.losing ?? 0 }
  })
}

/** Adds a requirement. Parceiros it reaches lose the badge at once if
 *  they lack the kind (they stay listed); the page shows how many, and
 *  asks for a confirmation, first. */
export async function addRequirement(adminId: string, input: RequirementInput): Promise<AddResult> {
  try {
    const n = await asUser(adminId, async (c) => (await c.query(
      `insert into document_requirements (kind, category_id, supplier_type, created_by)
       select k.slug, $2, $3, $4 from document_kinds k where k.slug = $1`,
      [input.kind, input.categoryId, input.supplierType, adminId])).rowCount ?? 0)
    return n === 1 ? 'ok' : 'unknown'
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code === ALREADY_EXISTS) return 'duplicate'
    // A category id that does not exist.
    if (code === '23503') return 'unknown'
    throw error
  }
}

export async function removeRequirement(adminId: string, id: string): Promise<boolean> {
  return asUser(adminId, async (c) =>
    ((await c.query(`delete from document_requirements where id = $1`, [id])).rowCount ?? 0) === 1)
}

// ---- document kinds ----------------------------------------------------

export interface AdminKind {
  slug: string
  name: string
  hint: string | null
  sortOrder: number
  isActive: boolean
  requirements: number
  documents: number
}

export async function listKinds(adminId: string): Promise<AdminKind[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select k.slug, k.name, k.hint, k.sort_order, k.is_active,
              (select count(*) from document_requirements r where r.kind = k.slug)::int as requirements,
              (select count(*) from provider_documents d where d.kind = k.slug)::int as documents
         from document_kinds k
        order by k.sort_order, k.name`,
    )
    return rows.map((r: any) => ({
      slug: r.slug, name: r.name, hint: r.hint, sortOrder: r.sort_order, isActive: r.is_active,
      requirements: r.requirements, documents: r.documents,
    }))
  })
}

export const kindInput = z.object({
  slug: z.string().regex(/^[a-z0-9]+(_[a-z0-9]+)*$/).max(60),
  name: z.string().trim().min(2).max(80),
  hint: z.string().trim().max(300).transform((v) => v || null),
  sortOrder: z.coerce.number().int().min(0).max(10000),
})
export type KindInput = z.infer<typeof kindInput>

export async function createKind(adminId: string, input: KindInput): Promise<'ok' | 'slug_taken'> {
  try {
    await asUser(adminId, (c) => c.query(
      `insert into document_kinds (slug, name, hint, sort_order) values ($1, $2, $3, $4)`,
      [input.slug, input.name, input.hint, input.sortOrder]))
    return 'ok'
  } catch (error) {
    if ((error as { code?: string })?.code === ALREADY_EXISTS) return 'slug_taken'
    throw error
  }
}

export async function updateKind(adminId: string, slug: string, input: Omit<KindInput, 'slug'>): Promise<void> {
  await asUser(adminId, (c) => c.query(
    `update document_kinds set name = $2, hint = $3, sort_order = $4 where slug = $1`,
    [slug, input.name, input.hint, input.sortOrder]))
}

/** Retiring a kind takes it out of the upload form and out of every
 *  requirement that names it; documents already sent stay. */
export async function setKindActive(adminId: string, slug: string, isActive: boolean): Promise<void> {
  await asUser(adminId, (c) => c.query(
    `update document_kinds set is_active = $2 where slug = $1`, [slug, isActive]))
}

// ---- the rule for parceiros verified before it ----------------------------

export interface RuleSummary {
  /** Verified (or suspended) before 0068 without every paper: they keep the
   *  badge until an administrator applies the rule. */
  grace: number
  /** Verified, listed, but a required paper is not accepted: no badge. */
  withoutBadge: number
  /** Waiting for review with a required paper not yet accepted: the
   *  database refuses to verify them until it is. */
  pendingIncomplete: number
}

export async function ruleSummary(adminId: string): Promise<RuleSummary> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{ grace: number; without_badge: number; pending_incomplete: number }>(
      // The flags through provider_document_flags() (0068): not columns a
      // signed-in user reads, administrators included.
      `select count(*) filter (where f.documents_grace)::int as grace,
              count(*) filter (where p.verification_status = 'verified' and not f.documents_complete
                                 and not f.documents_grace)::int as without_badge,
              count(*) filter (where p.verification_status = 'pending' and not f.documents_complete)::int as pending_incomplete
         from providers p
         cross join lateral provider_document_flags(p.id) f
        where not p.is_demo`,
    )
    const r = rows[0]!
    return { grace: r.grace, withoutBadge: r.without_badge, pendingIncomplete: r.pending_incomplete }
  })
}

/**
 * Applies the rule to parceiros verified before it: their grace ends, and
 * those still missing a paper lose the badge (they stay listed). One
 * parceiro, or all of them when `providerId` is omitted. Returns how many
 * changed. The database lets an administrator end a grace, never start one.
 */
export async function endGrace(adminId: string, providerId?: string): Promise<number> {
  return asUser(adminId, async (c) => (await c.query(
    `update providers p set documents_grace = false
      where ($1::uuid is null or p.id = $1::uuid)
        and (select f.documents_grace from provider_document_flags(p.id) f)`,
    [providerId ?? null])).rowCount ?? 0)
}

/**
 * The scheduled job (app/api/cron/expire): parceiros whose accepted paper
 * passed its last valid day lose «Verificado» until a current one is
 * accepted. The database works out who; this only asks it to. Returns how
 * many changed.
 */
export async function refreshExpiredDocuments(): Promise<number> {
  return asSystem(async (c) =>
    (await c.query<{ n: number }>(`select refresh_expired_documents() as n`)).rows[0]?.n ?? 0)
}
