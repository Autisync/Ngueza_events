// Server-only. Writes and reads support requests.
import 'server-only'

import { z } from 'zod'
import { asUser, asVisitor } from '@/lib/db'

/**
 * The help inbox (slice 35, 0038). Anyone may write — a person locked out
 * of their account most of all. RLS decides the rest: a signed-in person
 * files as themselves, nobody can file as someone else, and only an
 * administrator reads or resolves.
 */

export const TOPICS = {
  reserva: 'Uma reserva',
  pagamento: 'Um pagamento',
  conta: 'A minha conta',
  fornecedor: 'Sou fornecedor',
  fraude: 'Burla ou pedido suspeito',
  outro: 'Outro assunto',
} as const

export type Topic = keyof typeof TOPICS

export const supportInput = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  topic: z.enum(Object.keys(TOPICS) as [Topic, ...Topic[]]),
  // The 8-character reference both sides see on a booking (bookingRef()).
  bookingRef: z.string().trim().regex(/^[0-9a-fA-F]{8}$/).optional(),
  message: z.string().trim().min(10).max(4000),
})
export type SupportInput = z.infer<typeof supportInput>

/** No RETURNING: anon has no SELECT on this table (CLAUDE.md). */
export async function fileSupportRequest(profileId: string | null, input: SupportInput): Promise<void> {
  const write = (c: Parameters<Parameters<typeof asVisitor>[0]>[0]) => c.query(
    `insert into support_requests (profile_id, email, topic, booking_ref, message)
     values ($1, $2, $3, $4, $5)`,
    [profileId, input.email, input.topic, input.bookingRef?.toUpperCase() ?? null, input.message],
  )
  if (profileId) await asUser(profileId, write)
  else await asVisitor(write)
}

export interface SupportRequest {
  id: string
  email: string
  topic: Topic
  bookingRef: string | null
  message: string
  status: 'open' | 'resolved'
  createdAt: string
  resolvedAt: string | null
  /** When the team must have answered by; set on a request opened by a
   *  client's refund dispute (0067), null on one from the form. */
  respondBy: string | null
  /** The dispute this request was opened for, and its booking. */
  dispute: { attestationId: string; bookingId: string } | null
}

/** True once a request with a deadline is still open past it. */
export function isOverdue(r: Pick<SupportRequest, 'status' | 'respondBy'>, now = new Date()): boolean {
  return r.status === 'open' && r.respondBy !== null && new Date(r.respondBy).getTime() < now.getTime()
}

export async function supportQueue(adminId: string, status: 'open' | 'resolved' = 'open'): Promise<SupportRequest[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<any>(
      `select s.*, ra.booking_id as dispute_booking_id
         from support_requests s
         left join refund_attestations ra on ra.id = s.refund_attestation_id
        where s.status = $1
        order by s.created_at ${status === 'open' ? 'asc' : 'desc'} limit 100`, [status])
    return rows.map((r) => ({
      id: r.id, email: r.email, topic: r.topic, bookingRef: r.booking_ref, message: r.message,
      status: r.status, createdAt: r.created_at, resolvedAt: r.resolved_at,
      respondBy: r.respond_by ? new Date(r.respond_by).toISOString() : null,
      dispute: r.refund_attestation_id && r.dispute_booking_id
        ? { attestationId: String(r.refund_attestation_id), bookingId: r.dispute_booking_id }
        : null,
    }))
  })
}

export async function resolveSupportRequest(adminId: string, id: string): Promise<boolean> {
  return asUser(adminId, async (c) => {
    const { rowCount } = await c.query(
      `update support_requests set status = 'resolved', resolved_at = now(), resolved_by = $2
        where id = $1 and status = 'open'`, [id, adminId])
    return (rowCount ?? 0) > 0
  })
}
