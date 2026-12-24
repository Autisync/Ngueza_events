import { asSystem, asUser } from '@/lib/db'
import { decideDocument } from '@/lib/admin'

/**
 * What a reviewer has in front of them before verifying (slice 54a, 0068):
 * every kind this parceiro owes, accepted. The database refuses to verify
 * with any of them missing, so tests that verify a parceiro call this.
 *
 * Kinds the parceiro has not sent are recorded as sent (the owner's
 * upload, written as the system), then every waiting document is accepted
 * by the administrator, as the review page does: the audit log names them.
 */
export async function acceptRequiredDocuments(adminId: string, providerId: string): Promise<void> {
  const owed = await asUser(adminId, async (c) =>
    (await c.query<{ kind: string }>(`select k as kind from provider_required_document_kinds($1) k`, [providerId]))
      .rows.map((r) => r.kind))
  const waiting = await asSystem(async (c) => {
    for (const kind of owed) {
      await c.query(
        `insert into provider_documents (provider_id, kind, external_id, original_filename)
         select $1::uuid, $2::text, $1::text || '/fixture-' || $2::text || '.pdf', 'fixture-' || $2::text || '.pdf'
          where not exists (select 1 from provider_documents
                             where provider_id = $1::uuid and kind = $2::text and status in ('submitted', 'accepted'))`,
        [providerId, kind])
    }
    return (await c.query<{ id: string }>(
      `select id from provider_documents where provider_id = $1 and status = 'submitted'`, [providerId])).rows.map((r) => r.id)
  })
  for (const id of waiting) await decideDocument(adminId, id, 'accepted')
}
