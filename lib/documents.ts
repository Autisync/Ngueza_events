import 'server-only'

import { asUser, asVisitor } from '@/lib/db'
import { documentStore } from '@/lib/media'
import { checklist, type ChecklistItem, type DocumentKind, type DocumentRow } from '@/lib/document-checklist'
import { luandaToday } from '@/lib/project-math'

/** Active document kinds, in the order suppliers should send them (0044). */
export async function documentKinds(): Promise<DocumentKind[]> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<DocumentKind>(
      `select slug, name, hint from document_kinds where is_active order by sort_order, name`,
    )
    return rows
  })
}

/**
 * The kinds this parceiro owes (0068): general requirements, those for its
 * type, and those for each category it is in. Worked out by the database,
 * for the owner or an administrator; empty for anyone else.
 */
export async function requiredKinds(userId: string, providerId: string): Promise<string[]> {
  return asUser(userId, async (c) => {
    const { rows } = await c.query<{ kind: string }>(
      `select k as kind from provider_required_document_kinds($1) k`, [providerId],
    )
    return rows.map((r) => r.kind)
  })
}

/** A provider's documents as the checklist needs them. RLS: owner or admin. */
export async function documentRows(userId: string, providerId: string): Promise<DocumentRow[]> {
  return asUser(userId, async (c) => {
    const { rows } = await c.query<{
      kind: string; status: DocumentRow['status']; review_note: string | null; created_at: Date; valid_until: string | null
    }>(
      `select kind, status, review_note, created_at, valid_until::text from provider_documents where provider_id = $1`,
      [providerId],
    )
    return rows.map((r) => ({
      kind: r.kind, status: r.status, reviewNote: r.review_note,
      createdAt: r.created_at.toISOString(), validUntil: r.valid_until,
    }))
  })
}

/**
 * A supplier withdraws a document sent by mistake (R035). Only while it
 * is still waiting: the policy (0017) refuses deleting one a reviewer
 * already decided, so the record of that decision stays. The stored file
 * goes too; if storage is unreachable the row is still gone and the
 * object is an orphan in a private bucket, which is the safe direction.
 */
export async function withdrawDocument(ownerId: string, providerId: string, documentId: string): Promise<boolean> {
  const objectId = await asUser(ownerId, async (c) => {
    const { rows } = await c.query<{ external_id: string }>(
      `delete from provider_documents
        where id = $1 and provider_id = $2 and status = 'submitted'
        returning external_id`,
      [documentId, providerId],
    )
    return rows[0]?.external_id ?? null
  })
  if (!objectId) return false
  try {
    await documentStore().deleteObject(objectId)
  } catch {
    // Storage not configured or unreachable: see above.
  }
  return true
}

/**
 * The checklist for one provider, as its owner or an administrator sees
 * it (RLS decides which). Null when the provider isn't visible to them.
 */
export async function providerChecklist(userId: string, providerId: string): Promise<ChecklistItem[] | null> {
  const mine = await asUser(userId, async (c) => {
    const { rows } = await c.query<{ ok: boolean }>(
      `select owns_provider($1) or is_admin() as ok`, [providerId],
    )
    return rows[0]?.ok === true
  })
  if (!mine) return null
  const [kinds, docs, required] = await Promise.all([
    documentKinds(), documentRows(userId, providerId), requiredKinds(userId, providerId),
  ])
  return checklist(kinds, docs, required, luandaToday())
}
