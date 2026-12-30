import { randomBytes } from 'node:crypto'
import type { Client } from 'pg'
import { PERSONAS } from './personas'

/**
 * Rows the administrator's queue pages need, so each is tested holding
 * something to decide (slice 73, the admin queues addition). The demo seed
 * has one pending parceiro with no paper waiting, and no payment proof,
 * report, hidden content, help request or cancellation flag.
 *
 * Made by global-setup on the same guarded connection that opens the
 * personas' sessions. Where the app lets a signed-in person make the row,
 * it is written as that person, under their role and JWT claims (as
 * lib/db.ts asUser sets them), so the database's own policies and triggers
 * apply: the parceiro's paper and its request for review, João's help
 * request, his bookings and his proof, the owner's moves; the cancellation
 * flag is raised by the database, never inserted. Written directly, as
 * service_role, where going through the app is not possible or would leave
 * what cannot be removed:
 *   - both listings (onboarding makes one listing per owner, and these
 *     belong to an owner who already has one);
 *   - the report: file_report() accepts only a public listing, and this
 *     one is pending; it also counts against João's hourly allowance;
 *   - the hidden content: resolve_report() would write audit log rows,
 *     which can never be deleted, and mail the owner;
 *   - what the app records from an upload (a file's key, name and size),
 *     because the file store is not part of the suite; nothing is uploaded.
 *
 * Seeded people only (provisioning.test.ts counts profiles by role). The
 * listings belong to Salão Central's owner, as the integration tests'
 * throwaway listings do (cancellations.test.ts, moderation.test.ts):
 *
 *   - «Fotografia E2E» (pending, one paper waiting, hidden once), the
 *     report on it and João's help request belong to this run: their slug
 *     and message carry its id. They are deleted when the run ends, and a
 *     later run deletes what an interrupted one left, but never the rows
 *     of a run still going: each run holds an advisory lock on its id for
 *     as long as it lasts (holdRun), so two runs on one database (two
 *     worktrees' gates) leave each other's rows alone;
 *   - «DJ E2E» holds bookings, which can never be deleted, so it stays,
 *     verified, shared by every run, and published only while a run books
 *     on it (one run at a time). A later run reuses its proof still
 *     waiting and its open flag rather than adding more. Its bookings are
 *     on random hours of 2041–2049, as the setup project's request is:
 *     clear of the 2037 days the integration tests read.
 *
 * Tests never decide these rows (no click on Aceitar, Plausível, Arquivar,
 * Repor, Marcar como resolvido or revisto); they only check that each is
 * listed and its decision is within reach.
 */

export const SALAO_CENTRAL_OWNER = '40000000-0000-0000-0000-000000000006'
const JOAO = '40000000-0000-0000-0000-000000000091'
const JOAO_EMAIL = 'joao.cliente@exemplo.ao'
export const TALATONA = '10000000-0000-0000-0000-000000000010'
const ADMIN = PERSONAS.admin.id
/** Followed by `-<run id>`; alone on rows made before runs had ids. */
const PENDING_SLUG = 'e2e-fotografia-em-analise'
const DJ_SLUG = 'e2e-dj-cancelamentos'
/** Ends every help request the suite files, with the run's id before the
 *  closing parenthesis, so a leftover is found and its run known. */
const HELP_MARK = '(pedido de teste do conjunto e2e'
const helpMark = (runId: string) => `${HELP_MARK} ${runId})`
/** Advisory lock keys (the first of two int4): a run's own, with its id
 *  second, and the one «DJ E2E» is set up under, with 0. */
export const RUN_LOCK = 7301
const DJ_LOCK = 7302
const DJ_PRICE_MINOR = '25000000' // 250 000 Kz, in cêntimos

export interface QueueRows {
  /** The run these rows belong to (holdRun). */
  runId: string
  /** «Fotografia E2E», awaiting verification with one paper submitted. */
  pendingProviderId: string
  pendingProviderName: string
  documentId: string
  reportId: string
  /** One of its photographs, hidden after an upheld report. */
  hideId: string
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

export type Who = { role: 'service_role' } | { role: 'authenticated'; sub: string }
export const SYSTEM: Who = { role: 'service_role' }
export const as = (sub: string): Who => ({ role: 'authenticated', sub })

/** One transaction as one person, the way lib/db.ts asRole runs it. */
export async function tx<T>(db: Client, who: Who, fn: () => Promise<T>): Promise<T> {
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

export const one = async <T>(db: Client, sql: string, params: unknown[] = []): Promise<T> =>
  (await db.query(sql, params)).rows[0] as T

/** A three-hour slot on a random hour of 2041–2049. */
function farSlot(): { startsAt: string; endsAt: string } {
  const start = Date.UTC(2041, 0, 1) + Math.floor(Math.random() * 78_000) * 3_600_000
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(start + 3 * 3_600_000).toISOString() }
}

/** A run's id, eight hex digits: its advisory lock key as an int4. */
export const lockKey = (runId: string): number => parseInt(runId, 16) | 0

/**
 * Starts a run: a new id, locked on `lock` (a connection of its own, not
 * yet connected) until release(). While the lock is held no other run
 * deletes this run's rows; if this process dies the connection goes and
 * the lock with it, so the next run removes what it left.
 */
export async function holdRun(lock: Client): Promise<{ runId: string; release: () => Promise<void> }> {
  const runId = randomBytes(4).toString('hex')
  lock.on('error', (error) => console.warn(`e2e run ${runId}: the connection holding its lock failed (${error.message})`))
  await lock.connect()
  await lock.query('select pg_advisory_lock($1, $2)', [RUN_LOCK, lockKey(runId)])
  return { runId, release: () => lock.end() }
}

/** One run's rows; null: those made before runs had ids. */
async function removeRunRows(db: Client, runId: string | null): Promise<void> {
  const slug = runId ? `${PENDING_SLUG}-${runId}` : PENDING_SLUG
  const mark = runId ? helpMark(runId) : `${HELP_MARK})`
  await tx(db, SYSTEM, async () => {
    const help = await db.query<{ id: string }>(
      `delete from support_requests where profile_id = $1 and right(message, length($2)) = $2 returning id`, [JOAO, mark])
    // The team's email about it (0038, redefined in 0067): its source_id is
    // a hash of the request's id, which only the context carries as is.
    await db.query(`delete from notification_outbox where kind = 'support_request_new'
                      and context->>'support_request_id' = any($1::text[])`, [help.rows.map((r) => r.id)])
    await db.query(`delete from reports where target_type = 'provider'
                      and target_id in (select id from providers where slug = $1)`, [slug])
    // Its paper, photograph and hide go with it (on delete cascade); it
    // never had a booking.
    await db.query(`delete from providers where slug = $1`, [slug])
  })
}

/** This run's rows, when it ends. */
export async function removeQueueRows(db: Client, runId: string): Promise<void> {
  await removeRunRows(db, runId)
}

/** What runs that are no longer going left: an interrupted run's rows, and
 *  rows made before runs had ids. A run still holding its lock is skipped. */
async function removeLeftovers(db: Client, ownRunId: string): Promise<void> {
  const { rows } = await tx(db, SYSTEM, () => db.query<{ run: string | null }>(
    `select substring(slug from '^' || $1 || '-([0-9a-f]{8})$') as run
       from providers where slug = $1 or starts_with(slug, $1 || '-')
     union
     select substring(message from '\\(pedido de teste do conjunto e2e ([0-9a-f]{8})\\)$')
       from support_requests where profile_id = $2 and strpos(message, $3) > 0`,
    [PENDING_SLUG, JOAO, HELP_MARK]))
  for (const { run } of rows) {
    if (run === ownRunId) continue
    if (run === null) {
      await removeRunRows(db, null)
      continue
    }
    const { rows: [lock] } = await db.query<{ free: boolean }>(
      'select pg_try_advisory_lock($1, $2) as free', [RUN_LOCK, lockKey(run)])
    if (!lock!.free) continue // still going
    try {
      await removeRunRows(db, run)
    } finally {
      await db.query('select pg_advisory_unlock($1, $2)', [RUN_LOCK, lockKey(run)])
    }
  }
  // The team's emails about suite help requests already deleted: what the
  // cleanup before cd89be1's review left (it matched source_id, a hash).
  // A request still there, a running run's, keeps its email.
  await tx(db, SYSTEM, () => db.query(
    `delete from notification_outbox o where o.kind = 'support_request_new'
        and strpos(o.context->>'message', $1) > 0
        and not exists (select 1 from support_requests s where s.id::text = o.context->>'support_request_id')`,
    [HELP_MARK]))
}

/** This run's rows (runId from holdRun, whose lock must be held). */
export async function makeQueueRows(db: Client, runId: string): Promise<QueueRows> {
  await removeLeftovers(db, runId)
  const OWNER = SALAO_CENTRAL_OWNER

  // ---- a parceiro waiting for verification, one paper sent ------------
  const pendingProviderName = 'Fotografia E2E em análise'
  const pendingProviderId = await tx(db, SYSTEM, async () => (await one<{ id: string }>(db,
    `insert into providers (owner_id, supplier_type, slug, name, description, category_id, location_id, phone)
     select $1, 'service', $2, $3, 'Fotografia de casamentos e aniversários.', c.id, $4, '+244923000061'
       from categories c where c.slug = 'fotografia'
     returning id`, [OWNER, `${PENDING_SLUG}-${runId}`, pendingProviderName, TALATONA])).id)
  const documentId = await tx(db, as(OWNER), async () => {
    const doc = await one<{ id: string }>(db,
      `insert into provider_documents (provider_id, kind, external_id, original_filename, content_type, byte_size)
       values ($1::uuid, 'identity', $1::text || '/e2e-bilhete.pdf', 'bilhete-de-identidade.pdf', 'application/pdf', 184320)
       returning id`, [pendingProviderId])
    // As submitForVerification does: sets submitted_at (0044).
    await db.query(`update providers set verification_status = 'pending' where id = $1`, [pendingProviderId])
    return doc.id
  })

  // ---- one of its photographs, hidden after an upheld report ----------
  // lib/photos.ts recordPhoto, as the owner; the hide as resolve_report()
  // writes it, without its audit rows and mail (see the top of this file).
  const mediaId = await tx(db, as(OWNER), async () => (await one<{ id: string }>(db,
    `insert into media (provider_id, kind, external_id, alt_text)
     values ($1::uuid, 'image', $1::text || '/e2e-foto.jpg', 'Mesa de casamento decorada') returning id`,
    [pendingProviderId])).id)
  const hideId = await tx(db, SYSTEM, async () => (await one<{ id: string }>(db,
    `insert into content_hides (target_type, target_id, provider_id, reason, hidden_by)
     values ('media', $1, $2, 'misleading_photos', $3) returning id`, [mediaId, pendingProviderId, ADMIN])).id)

  // ---- an open report on it, from João (a confirmed account) ----------
  const reportId = await tx(db, SYSTEM, async () => (await one<{ id: string }>(db,
    `insert into reports (reporter_id, reporter_verified, target_type, target_id, reason, detail)
     values ($1, true, 'provider', $2, 'wrong_info', 'O telefone indicado não atende e a morada não existe.')
     returning id`, [JOAO, pendingProviderId])).id)

  // ---- an open help request from João --------------------------------
  // lib/support.ts fileSupportRequest writes it as the server: since 0081
  // a session role inserts nothing into support_requests.
  const helpMessage = `Enviei o comprovativo há dois dias e a reserva continua por confirmar. ${helpMark(runId)}`
  const helpRequestId = await tx(db, SYSTEM, async () => (await one<{ id: string }>(db,
    `insert into support_requests (profile_id, email, topic, message) values ($1, $2, 'pagamento', $3) returning id`,
    [JOAO, JOAO_EMAIL, helpMessage])).id)

  // ---- «DJ E2E»: a proof waiting and an open cancellation flag --------
  // One run at a time: two runs must not create it at once, nor one
  // unpublish it while another books on it.
  const djProviderName = 'DJ E2E'
  await db.query('select pg_advisory_lock($1, 0)', [DJ_LOCK])
  let published: string | null = null
  try {
    const dj = await tx(db, SYSTEM, async () => {
      const row = await one<{ id: string; service: string } | undefined>(db,
        `select p.id, (select s.id from services s where s.provider_id = p.id order by s.created_at limit 1) as service
           from providers p where p.slug = $1`, [DJ_SLUG])
      if (row) return row
      const id = (await one<{ id: string }>(db,
        `insert into providers (owner_id, supplier_type, slug, name, category_id, location_id,
                                verification_status, is_published, concurrency_limit)
         select $1, 'service', $2, $3, c.id, $4, 'verified', false, 1000 from categories c where c.slug = 'djs'
         returning id`, [OWNER, DJ_SLUG, djProviderName, TALATONA])).id
      const service = (await one<{ id: string }>(db,
        `insert into services (provider_id, category_id, name, price_mode, price_minor)
         select $1, c.id, 'Som e luz para festa', 'exact', $2 from categories c where c.slug = 'djs'
         returning id`, [id, DJ_PRICE_MINOR])).id
      return { id, service }
    })

    const book = async (): Promise<string> => {
      // A client books a public listing: published from the first booking
      // to the end of this block, which a run reusing the proof and the
      // flag never reaches.
      if (!published) {
        await tx(db, SYSTEM, () => db.query(`update providers set is_published = true where id = $1`, [dj.id]))
        published = dj.id
      }
      return tx(db, as(JOAO), async () => {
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
    }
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
      runId, pendingProviderId, pendingProviderName, documentId, reportId, hideId, helpRequestId, helpMessage,
      djProviderId: dj.id, djProviderName, paymentId: payment!.id, paymentReference: payment!.reference,
      paymentBookingId: payment!.booking_id, flagId: flag.id, cancelledBookingId: flag.booking_id,
    }
  } finally {
    try {
      if (published) {
        await tx(db, SYSTEM, () => db.query(`update providers set is_published = false where id = $1`, [published]))
      }
    } finally {
      await db.query('select pg_advisory_unlock($1, 0)', [DJ_LOCK])
    }
  }
}
