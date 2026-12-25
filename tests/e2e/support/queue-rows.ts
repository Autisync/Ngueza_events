import type { Client } from 'pg'

/**
 * Rows the administrator's queue pages need, so each is tested holding
 * something to decide (slice 73, the admin queues addition). The demo seed
 * has one pending parceiro with no paper waiting, and no payment proof,
 * report, help request or cancellation flag.
 *
 * Made by global-setup on the same guarded connection that opens the
 * personas' sessions, each row written as the person who makes it in the
 * app: the parceiro sends its paper and asks for review, João files the
 * help request, books and sends his proof, the owner accepts, confirms
 * and cancels. The database's own policies and triggers apply (a role
 * and JWT claims per write, as lib/db.ts asUser sets them), so the flag
 * is raised by the database, never inserted. What the app records from
 * an upload (a file's key, name and size) is written directly, because
 * the file store is not part of the suite; nothing is uploaded.
 *
 * Seeded people only (provisioning.test.ts counts profiles by role). The
 * listings belong to Salão Central's owner, as the integration tests'
 * throwaway listings do (cancellations.test.ts, moderation.test.ts):
 *
 *   - «Fotografia E2E» (pending, one paper waiting), the report on it
 *     and João's help request are deleted when the run ends, and any an
 *     interrupted run left are deleted before the next one starts;
 *   - «DJ E2E» holds bookings, which can never be deleted, so it stays,
 *     verified but never published outside this function. A later run
 *     reuses its proof still waiting and its open flag rather than adding
 *     more. Its bookings are on random hours of 2041–2049, as the setup
 *     project's request is: clear of the 2037 days the integration tests
 *     read.
 *
 * Tests never decide these rows (no click on Aceitar, Plausível, Arquivar,
 * Marcar como resolvido or revisto); they only check that each is listed
 * and its decision is within reach.
 */

export const SALAO_CENTRAL_OWNER = '40000000-0000-0000-0000-000000000006'
const JOAO = '40000000-0000-0000-0000-000000000091'
const JOAO_EMAIL = 'joao.cliente@exemplo.ao'
const TALATONA = '10000000-0000-0000-0000-000000000010'
const PENDING_SLUG = 'e2e-fotografia-em-analise'
const DJ_SLUG = 'e2e-dj-cancelamentos'
/** Ends every help request the suite files, so a leftover is found. */
export const HELP_MARK = '(pedido de teste do conjunto e2e)'
const DJ_PRICE_MINOR = '25000000' // 250 000 Kz, in cêntimos

export interface QueueRows {
  /** «Fotografia E2E», awaiting verification with one paper submitted. */
  pendingProviderId: string
  pendingProviderName: string
  documentId: string
  reportId: string
  helpRequestId: string
  helpMessage: string
  /** «DJ E2E», with a proof waiting and an open cancellation flag. */
  djProviderId: string
  djProviderName: string
  paymentId: string
  paymentReference: string
  paymentBookingId: string
  flagId: string
  /** One of the bookings the flag counts, for the console detail page. */
  cancelledBookingId: string
}

type Who = { role: 'service_role' } | { role: 'authenticated'; sub: string }
const SYSTEM: Who = { role: 'service_role' }
const as = (sub: string): Who => ({ role: 'authenticated', sub })

/** One transaction as one person, the way lib/db.ts asRole runs it. */
async function tx<T>(db: Client, who: Who, fn: () => Promise<T>): Promise<T> {
  await db.query('begin')
  try {
    await db.query(`set local role ${who.role}`)
    await db.query(`select set_config('request.jwt.claims', $1, true)`,
      [who.role === 'authenticated' ? JSON.stringify({ sub: who.sub, aal: 'aal1' }) : ''])
    const out = await fn()
    await db.query('commit')
    return out
  } catch (error) {
    await db.query('rollback').catch(() => {})
    throw error
  }
}

const one = async <T>(db: Client, sql: string, params: unknown[] = []): Promise<T> =>
  (await db.query(sql, params)).rows[0] as T

/** A three-hour slot on a random hour of 2041–2049. */
function farSlot(): { startsAt: string; endsAt: string } {
  const start = Date.UTC(2041, 0, 1) + Math.floor(Math.random() * 78_000) * 3_600_000
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(start + 3 * 3_600_000).toISOString() }
}

/** The rows an interrupted earlier run may have left, and this run's at the end. */
export async function removeQueueRows(db: Client): Promise<void> {
  await tx(db, SYSTEM, async () => {
    const help = await db.query<{ id: string }>(
      `delete from support_requests where profile_id = $1 and message like '%' || $2 returning id`, [JOAO, HELP_MARK])
    await db.query(`delete from notification_outbox where source_table = 'support_requests' and source_id = any($1::text[])`,
      [help.rows.map((r) => r.id)])
    await db.query(`delete from reports where target_type = 'provider'
                      and target_id in (select id from providers where slug = $1)`, [PENDING_SLUG])
    // Its paper goes with it (on delete cascade); it never had a booking.
    await db.query(`delete from providers where slug = $1`, [PENDING_SLUG])
  })
}

export async function makeQueueRows(db: Client): Promise<QueueRows> {
  await removeQueueRows(db)
  const OWNER = SALAO_CENTRAL_OWNER

  // ---- a parceiro waiting for verification, one paper sent ------------
  const pendingProviderName = 'Fotografia E2E em análise'
  const pendingProviderId = await tx(db, SYSTEM, async () => (await one<{ id: string }>(db,
    `insert into providers (owner_id, supplier_type, slug, name, description, category_id, location_id, phone)
     select $1, 'service', $2, $3, 'Fotografia de casamentos e aniversários.', c.id, $4, '+244923000061'
       from categories c where c.slug = 'fotografia'
     returning id`, [OWNER, PENDING_SLUG, pendingProviderName, TALATONA])).id)
  const documentId = await tx(db, as(OWNER), async () => {
    const doc = await one<{ id: string }>(db,
      `insert into provider_documents (provider_id, kind, external_id, original_filename, content_type, byte_size)
       values ($1::uuid, 'identity', $1::text || '/e2e-bilhete.pdf', 'bilhete-de-identidade.pdf', 'application/pdf', 184320)
       returning id`, [pendingProviderId])
    // As submitForVerification does: sets submitted_at (0044).
    await db.query(`update providers set verification_status = 'pending' where id = $1`, [pendingProviderId])
    return doc.id
  })

  // ---- an open report on it, from João (a confirmed account) ----------
  const reportId = await tx(db, SYSTEM, async () => (await one<{ id: string }>(db,
    `insert into reports (reporter_id, reporter_verified, target_type, target_id, reason, detail)
     values ($1, true, 'provider', $2, 'wrong_info', 'O telefone indicado não atende e a morada não existe.')
     returning id`, [JOAO, pendingProviderId])).id)

  // ---- an open help request, filed by João signed in ------------------
  const helpMessage = `Enviei o comprovativo há dois dias e a reserva continua por confirmar. ${HELP_MARK}`
  const helpRequestId = await tx(db, as(JOAO), async () => (await one<{ id: string }>(db,
    `insert into support_requests (profile_id, email, topic, message) values ($1, $2, 'pagamento', $3) returning id`,
    [JOAO, JOAO_EMAIL, helpMessage])).id)

  // ---- «DJ E2E»: a proof waiting and an open cancellation flag --------
  const djProviderName = 'DJ E2E'
  const dj = await tx(db, SYSTEM, async () => {
    let row = await one<{ id: string; service: string } | undefined>(db,
      `select p.id, (select s.id from services s where s.provider_id = p.id order by s.created_at limit 1) as service
         from providers p where p.slug = $1`, [DJ_SLUG])
    if (!row) {
      const id = (await one<{ id: string }>(db,
        `insert into providers (owner_id, supplier_type, slug, name, category_id, location_id,
                                verification_status, is_published, concurrency_limit)
         select $1, 'service', $2, $3, c.id, $4, 'verified', false, 1000 from categories c where c.slug = 'djs'
         returning id`, [OWNER, DJ_SLUG, djProviderName, TALATONA])).id
      const service = (await one<{ id: string }>(db,
        `insert into services (provider_id, category_id, name, price_mode, price_minor)
         select $1, c.id, 'Som e luz para festa', 'exact', $2 from categories c where c.slug = 'djs'
         returning id`, [id, DJ_PRICE_MINOR])).id
      row = { id, service }
    }
    // Bookable only while this function runs (a client books a public
    // listing): no visitor test ever meets it.
    await db.query(`update providers set is_published = true where id = $1`, [row.id])
    return row
  })

  try {
    const book = (): Promise<string> => tx(db, as(JOAO), async () => {
      const slot = farSlot()
      // lib/booking.ts requestBooking, as João.
      return (await one<{ id: string }>(db,
        `insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, policy_snapshot)
         values ($1, $2, $3, 'requested', $4, $5,
                 (select to_jsonb(cp) from cancellation_policies cp
                   where cp.is_active and (cp.provider_id = $1 or cp.provider_id is null)
                   order by cp.provider_id nulls last limit 1))
         returning id`, [dj.id, JOAO, dj.service, slot.startsAt, slot.endsAt])).id
    })
    const move = (bookingId: string, sql: string, params: unknown[] = []) =>
      tx(db, as(OWNER), async () => { await db.query(sql, [bookingId, ...params]) })

    // A proof waiting for a decision: reuse one an earlier run left.
    let payment = await tx(db, SYSTEM, () => one<{ id: string; reference: string; booking_id: string } | undefined>(db,
      `select p.id, p.reference, p.booking_id from payments p join bookings b on b.id = p.booking_id
        where b.provider_id = $1 and p.status = 'submitted' order by p.created_at limit 1`, [dj.id]))
    if (!payment) {
      const bookingId = await book()
      await move(bookingId, `update bookings set status = 'accepted' where id = $1`)
      await move(bookingId, `update bookings set status = 'awaiting_payment', total_minor = $2 where id = $1`, [DJ_PRICE_MINOR])
      const reference = `E2E-${bookingId.slice(0, 8).toUpperCase()}`
      // lib/payments submitPaymentProof, as João: the upload's record, then the proof.
      await tx(db, as(JOAO), async () => {
        const doc = await one<{ id: string }>(db,
          `insert into payment_documents (booking_id, uploaded_by, external_id, original_filename, content_type, byte_size)
           values ($1::uuid, $2, $1::text || '/e2e-comprovativo.pdf', 'comprovativo.pdf', 'application/pdf', 92160)
           returning id`, [bookingId, JOAO])
        await db.query(
          `insert into payments (booking_id, provider_key, reference, amount_minor, status, proof_document_id)
           values ($1, 'manual_proof', $2, $3, 'submitted', $4)`, [bookingId, reference, DJ_PRICE_MINOR, doc.id])
      })
      payment = await tx(db, SYSTEM, () => one(db,
        `select id, reference, booking_id from payments where booking_id = $1 and status = 'submitted'`, [bookingId]))
    }

    // An open flag: reuse one, or cancel confirmed bookings as the owner
    // until the database raises one (platform_settings' threshold).
    const openFlag = () => tx(db, SYSTEM, () => one<{ id: string; booking_id: string } | undefined>(db,
      `select f.id::text, e.booking_id from provider_cancellation_flags f
         join booking_events e on e.id = f.cancellation_event_ids[1]
        where f.provider_id = $1 and f.status = 'open' order by f.id limit 1`, [dj.id]))
    let flag = await openFlag()
    for (let i = 0; !flag && i < 10; i++) {
      const bookingId = await book()
      await move(bookingId, `update bookings set status = 'accepted' where id = $1`)
      await move(bookingId, `update bookings set status = 'confirmed' where id = $1`)
      await move(bookingId, `update bookings set status = 'cancelled_provider', cancellation_reason = $2 where id = $1`,
        ['Avaria no equipamento de som.'])
      flag = await openFlag()
    }
    if (!flag) throw new Error('the database raised no cancellation flag for «DJ E2E» after 10 cancellations')

    return {
      pendingProviderId, pendingProviderName, documentId, reportId, helpRequestId, helpMessage,
      djProviderId: dj.id, djProviderName, paymentId: payment!.id, paymentReference: payment!.reference,
      paymentBookingId: payment!.booking_id, flagId: flag.id, cancelledBookingId: flag.booking_id,
    }
  } finally {
    await tx(db, SYSTEM, async () => {
      await db.query(`update providers set is_published = false where id = $1`, [dj.id])
    })
  }
}
