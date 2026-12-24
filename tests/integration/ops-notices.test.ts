import { readFile, rm } from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import { setAccountStatus } from '@/lib/admin'
import { userDetail } from '@/lib/admin-users'
import { requestBooking, transition } from '@/lib/booking'
import { bookingTimeline } from '@/lib/console'
import { recordRun } from '@/lib/jobs'
import { confirm, purgeUnsubscribed, subscribe, unsubscribe } from '@/lib/newsletter'
import { claimAndSend } from '@/lib/notifications'
import { answerRefund, attestRefund, refundsFor } from '@/lib/refunds'
import { platformSettings, setDisputeResponseHours } from '@/lib/settings'
import { supportQueue } from '@/lib/support'
import { GET as dailyCron } from '@/app/api/cron/daily/route'

/**
 * Slice 35b (0067), as the people it runs for: an administrator
 * suspending and reinstating an account, the daily job purging the
 * newsletter, a client disputing a refund and the team seeing the help
 * request it opened.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const OWNER = '40000000-0000-0000-0000-000000000001'
const JOAO = '40000000-0000-0000-0000-000000000091'
const ANA = '40000000-0000-0000-0000-000000000090'
const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const SALAO = '60000000-0000-0000-0000-000000000001'
// A throwaway account, so no seeded person is suspended.
const TEMP = '30000000-0000-0000-0000-00000000035b'
const TEMP_EMAIL = 'suspensa-35b@teste.ao'
const OUTBOX = '.outbox/test-ops-35b.jsonl'

async function removeTemp() {
  await asSystem(async (c) => {
    await c.query(`delete from notification_outbox where recipient_id = $1`, [TEMP])
    await c.query(`delete from legal_acceptances where profile_id = $1`, [TEMP])
    await c.query(`delete from profiles where id = $1`, [TEMP])
    await c.query(`delete from auth.users where id = $1`, [TEMP])
  })
}

async function sentTo(email: string): Promise<Array<{ to: string; subject: string; text: string; replyTo?: string }>> {
  try {
    const raw = await readFile(OUTBOX, 'utf8')
    return raw.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((m) => m.to === email)
  } catch {
    return []
  }
}

const outboxFor = (recipient: string) =>
  asSystem(async (c) => (await c.query<{ kind: string; context: Record<string, unknown>; status: string }>(
    `select kind, context, status from notification_outbox
      where recipient_id = $1 and kind in ('account_suspended', 'account_reinstated') order by id`,
    [recipient])).rows)

beforeAll(() => {
  process.env.MAIL_OUTBOX = OUTBOX
  delete process.env.SUPPORT_EMAIL
})
afterAll(async () => {
  await removeTemp()
  await rm(OUTBOX, { force: true })
})

describe('suspending an account (§18, slice 35b)', () => {
  beforeEach(async () => {
    await removeTemp()
    await rm(OUTBOX, { force: true })
    // The claim takes the oldest pending rows first. In the full suite,
    // earlier files leave hundreds pending, so this test's email would
    // fall outside claimAndSend(500). Settle them first, as
    // notifications.test.ts does.
    await asSystem((c) => c.query(
      `update notification_outbox set status = 'sent', sent_at = now() where status in ('pending', 'sending')`))
    await asSystem((c) => c.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
       values ($1, $2, now(), '{"app_role":"client"}', '{"full_name":"Marta Teste"}')`, [TEMP, TEMP_EMAIL]))
    await asSystem((c) => c.query(`update profiles set full_name = 'Marta Teste' where id = $1`, [TEMP]))
  })

  it('needs a reason the person can read', async () => {
    expect(await setAccountStatus(ADMIN, TEMP, 'suspended')).toEqual({ ok: false, reason: 'reason' })
    expect(await setAccountStatus(ADMIN, TEMP, 'suspended', '  ok ')).toEqual({ ok: false, reason: 'reason' })
    expect(await setAccountStatus(ADMIN, TEMP, 'suspended', 'x'.repeat(1001))).toEqual({ ok: false, reason: 'reason' })
    expect(await outboxFor(TEMP)).toEqual([])
  })

  it('counts the reason in characters, as the database does, so emoji never become a server error', async () => {
    // Two characters, four UTF-16 units: too short for the column's CHECK.
    expect(await setAccountStatus(ADMIN, TEMP, 'suspended', '😀😀')).toEqual({ ok: false, reason: 'reason' })
    // 1000 characters, 2000 UTF-16 units: within the CHECK.
    expect(await setAccountStatus(ADMIN, TEMP, 'suspended', '😀'.repeat(1000))).toEqual({ ok: true })
    expect((await outboxFor(TEMP)).map((r) => r.kind)).toEqual(['account_suspended'])
  })

  it('never brings an erased account back, nor suspends it, and writes to nobody', async () => {
    await asSystem((c) => c.query(`update profiles set status = 'deleted', deleted_at = now() where id = $1`, [TEMP]))
    expect(await setAccountStatus(ADMIN, TEMP, 'active')).toEqual({ ok: false, reason: 'deleted' })
    expect(await setAccountStatus(ADMIN, TEMP, 'suspended', 'Reabrir uma conta apagada.'))
      .toEqual({ ok: false, reason: 'deleted' })
    const row = await asSystem(async (c) => (await c.query<{ status: string; deleted_at: Date | null }>(
      `select status, deleted_at from profiles where id = $1`, [TEMP])).rows[0]!)
    expect(row.status).toBe('deleted')
    expect(row.deleted_at).not.toBeNull()
    expect(await outboxFor(TEMP)).toEqual([])
  })

  it('keeps the emailed reason as the one shown while the account stays suspended', async () => {
    await setAccountStatus(ADMIN, TEMP, 'suspended', 'Motivo enviado.')
    await expect(asUser(ADMIN, (c) => c.query(
      `update profiles set suspension_reason = 'Outro motivo, nunca enviado.' where id = $1`, [TEMP])))
      .rejects.toMatchObject({ code: '23514', constraint: 'suspension_reason_fixed' })
    expect((await userDetail({ id: ADMIN, sessionId: null, aal: 'aal1' }, TEMP))?.suspensionReason).toBe('Motivo enviado.')
  })

  it('sends one email with the reason and how to appeal, however often the form is sent', async () => {
    const reason = 'Pediu pagamentos fora da plataforma.'
    expect(await setAccountStatus(ADMIN, TEMP, 'suspended', reason)).toEqual({ ok: true })
    expect(await setAccountStatus(ADMIN, TEMP, 'suspended', reason)).toEqual({ ok: true })
    await Promise.all([1, 2, 3].map(() => setAccountStatus(ADMIN, TEMP, 'suspended', reason)))

    const rows = await outboxFor(TEMP)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.context).toEqual({ profile_id: TEMP, full_name: 'Marta Teste', reason })

    await claimAndSend(500)
    const mail = await sentTo(TEMP_EMAIL)
    expect(mail).toHaveLength(1)
    expect(mail[0]!.subject).toBe('A sua conta NGUEZA foi suspensa')
    expect(mail[0]!.text).toContain(`Motivo: ${reason}`)
    expect(mail[0]!.text).toContain('suporte@ngueza.co.ao')
    expect(mail[0]!.text).toContain('/ajuda?assunto=conta#contacto')
    expect(mail[0]!.replyTo).toBe('suporte@ngueza.co.ao')
  })

  it('never puts the team\'s internal notes in the email', async () => {
    await asUser(ADMIN, (c) => c.query(
      `insert into admin_notes (author_id, target_type, target_id, body) values ($1, 'profile', $2, $3)`,
      [ADMIN, TEMP, 'NOTA INTERNA: falar com o banco.']))
    await setAccountStatus(ADMIN, TEMP, 'suspended', 'Motivo para a pessoa.')
    const [row] = await outboxFor(TEMP)
    expect(JSON.stringify(row!.context)).not.toContain('NOTA INTERNA')
    await claimAndSend(500)
    expect((await sentTo(TEMP_EMAIL))[0]!.text).not.toContain('NOTA INTERNA')
  })

  it('shows the administrator the reason given, and clears it on reinstatement, with one email', async () => {
    await setAccountStatus(ADMIN, TEMP, 'suspended', 'Documento falso.')
    expect((await userDetail({ id: ADMIN, sessionId: null, aal: 'aal1' }, TEMP))?.suspensionReason).toBe('Documento falso.')

    expect(await setAccountStatus(ADMIN, TEMP, 'active')).toEqual({ ok: true })
    expect(await setAccountStatus(ADMIN, TEMP, 'active')).toEqual({ ok: true })
    expect((await userDetail({ id: ADMIN, sessionId: null, aal: 'aal1' }, TEMP))?.suspensionReason).toBeNull()
    expect((await outboxFor(TEMP)).map((r) => r.kind)).toEqual(['account_suspended', 'account_reinstated'])

    await claimAndSend(500)
    const back = (await sentTo(TEMP_EMAIL)).find((m) => m.subject === 'A sua conta NGUEZA foi reactivada')
    expect(back?.text).toContain('/entrar')
    expect(back?.text).not.toContain('Documento falso.')
  })

  it('refuses a client suspending anyone, and sends nothing', async () => {
    await setAccountStatus(JOAO, TEMP, 'suspended', 'Não sou administrador.').catch(() => null)
    const status = await asSystem(async (c) =>
      (await c.query<{ status: string }>(`select status from profiles where id = $1`, [TEMP])).rows[0]!.status)
    expect(status).toBe('active')
    expect(await outboxFor(TEMP)).toEqual([])
  })
})

describe('the daily job (newsletter retention)', () => {
  const clean = () => asSystem((c) => c.query(`delete from newsletter_subscribers where email like '%@teste-35b.ao'`))
  beforeEach(async () => {
    await clean()
    await rm(OUTBOX, { force: true })
  })
  afterAll(clean)

  it('deletes rows unsubscribed over 30 days ago, keeps the rest, and is safe twice', async () => {
    await asSystem((c) => c.query(
      `insert into newsletter_subscribers (email, status, unsubscribed_at, confirmed_at, source) values
         ('velho@teste-35b.ao',     'unsubscribed', now() - interval '31 days', null,  'footer'),
         ('recente@teste-35b.ao',   'unsubscribed', now() - interval '29 days', null,  'footer'),
         ('confirmado@teste-35b.ao','confirmed',    null,                       now(), 'footer')`))
    expect(await purgeUnsubscribed()).toBeGreaterThanOrEqual(1)
    expect(await purgeUnsubscribed()).toBe(0)
    const left = await asSystem(async (c) => (await c.query<{ email: string }>(
      `select email from newsletter_subscribers where email like '%@teste-35b.ao' order by email`)).rows.map((r) => r.email))
    expect(left).toEqual(['confirmado@teste-35b.ao', 'recente@teste-35b.ao'])
  })

  it('runs from /api/cron/daily behind the shared secret, and records its heartbeat', async () => {
    const before = process.env.CRON_SECRET
    process.env.CRON_SECRET = 'segredo-35b'
    try {
      expect((await dailyCron(new Request('http://x/api/cron/daily'))).status).toBe(401)
      await asSystem((c) => c.query(
        `insert into newsletter_subscribers (email, status, unsubscribed_at, source)
         values ('velho2@teste-35b.ao', 'unsubscribed', now() - interval '60 days', 'footer')`))
      const res = await dailyCron(new Request('http://x/api/cron/daily', { headers: { authorization: 'Bearer segredo-35b' } }))
      expect(res.status).toBe(200)
      expect((await res.json()).newsletterDeleted).toBeGreaterThanOrEqual(1)
      const run = await asSystem(async (c) => (await c.query<{ ok: boolean; summary: { newsletterDeleted: number } }>(
        `select ok, summary from job_runs where job = 'daily' order by id desc limit 1`)).rows[0])
      expect(run?.ok).toBe(true)
      expect(await recordRun('daily', async () => ({ newsletterDeleted: await purgeUnsubscribed() })))
        .toEqual({ newsletterDeleted: 0 })
    } finally {
      if (before === undefined) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = before
    }
  })

  it('an address that left cannot be put back by an old link or a new signup until its row is gone', async () => {
    const email = 'saiu@teste-35b.ao'
    await subscribe({ email, audience: 'client', categories: [], locations: [], source: 'footer', consent: true }, {})
    const first = (await sentTo(email))[0]!.text.match(/\/confirmar\/([a-f0-9]{48})/)![1]!
    const row = async () => (await asSystem(async (c) => (await c.query<{ status: string; unsubscribe_token: string }>(
      `select status, unsubscribe_token from newsletter_subscribers where email = $1`, [email])).rows[0]))
    expect(await unsubscribe((await row())!.unsubscribe_token)).toBe('unsubscribed')

    // The confirmation link from the first email no longer works.
    expect(await confirm(first)).toBe('unknown')
    // A new signup with the address changes nothing and sends nothing.
    await rm(OUTBOX, { force: true })
    await subscribe({ email, audience: 'client', categories: [], locations: [], source: 'footer', consent: true }, {})
    expect((await row())!.status).toBe('unsubscribed')
    expect(await sentTo(email)).toEqual([])

    // After 30 days the row is purged; the address is unknown again, and a
    // signup starts a fresh double opt-in.
    await asSystem((c) => c.query(
      `update newsletter_subscribers set unsubscribed_at = now() - interval '31 days' where email = $1`, [email]))
    await purgeUnsubscribed()
    expect(await row()).toBeUndefined()
    await subscribe({ email, audience: 'client', categories: [], locations: [], source: 'footer', consent: true }, {})
    expect((await row())!.status).toBe('pending')
    expect(await sentTo(email)).toHaveLength(1)
  })
})

describe('a client\'s refund dispute opens a help request (slice 35b)', () => {
  // A far, random day so reruns never collide with an earlier run's rows.
  const day = () => new Date(Date.UTC(2032, 0, 1) + Math.floor(Math.random() * 3000) * 86_400_000).toISOString().slice(0, 10)
  let bookingId = ''
  let attestationId = ''

  const requestsFor = (att: string) => asSystem(async (c) =>
    (await c.query(`select * from support_requests where refund_attestation_id = $1`, [att])).rows)

  beforeAll(async () => {
    const date = day()
    const made = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: new Date(`${date}T09:00:00+01:00`), endsAt: new Date(`${date}T22:00:00+01:00`),
      clientPhone: '+244923000091', acceptsLegal: true,
    })
    if (!made.ok) throw new Error(`request failed: ${made.reason}`)
    bookingId = made.bookingId
    expect(await transition(OWNER, bookingId, 'accepted')).toEqual({ ok: true })
    expect(await transition(OWNER, bookingId, 'confirmed')).toEqual({ ok: true })
    expect(await transition(OWNER, bookingId, 'cancelled_provider', undefined, 'Avaria no gerador.')).toEqual({ ok: true })
    expect(await attestRefund(OWNER, bookingId, { amountMinor: 45000000n, method: 'transferencia', reference: 'TRF-35B' })).toBe('ok')
    attestationId = (await refundsFor(JOAO, bookingId))[0]!.id
  })
  afterAll(() => setDisputeResponseHours(ADMIN, 48))

  it('lets only an administrator read and change the deadline setting', async () => {
    expect(await platformSettings(JOAO)).toBeNull()
    expect(await setDisputeResponseHours(JOAO, 1)).toBe(false)
    expect(await setDisputeResponseHours(ADMIN, 0)).toBe(false)
    expect(await setDisputeResponseHours(ADMIN, 721)).toBe(false)
    expect(await setDisputeResponseHours(ADMIN, 48)).toBe(true)
    expect(await platformSettings(ADMIN)).toEqual({ disputeResponseHours: 48 })
  })

  it('opens nothing before the client answers', async () => {
    expect(await requestsFor(attestationId)).toEqual([])
  })

  it('opens exactly one request when the client disputes, with the deadline from the setting', async () => {
    const before = Date.now()
    const answers = await Promise.all([
      answerRefund(JOAO, attestationId, 'disputed', 'Não chegou.'),
      answerRefund(JOAO, attestationId, 'disputed', 'Não chegou.'),
    ])
    expect(answers.sort()).toEqual(['not_allowed', 'ok'])
    const rows = await requestsFor(attestationId)
    expect(rows).toHaveLength(1)
    const due = new Date(rows[0].respond_by).getTime()
    expect(due).toBeGreaterThanOrEqual(before + 48 * 3_600_000 - 5_000)
    expect(due).toBeLessThanOrEqual(Date.now() + 48 * 3_600_000 + 5_000)
    expect(rows[0]).toMatchObject({ profile_id: JOAO, topic: 'pagamento', status: 'open', booking_ref: bookingId.slice(0, 8).toUpperCase() })
    expect(rows[0].message).toContain('Não chegou.')
  })

  it('is in the support queue with its deadline and a link to the booking', async () => {
    const item = (await supportQueue(ADMIN)).find((r) => r.dispute?.attestationId === attestationId)
    expect(item?.dispute?.bookingId).toBe(bookingId)
    expect(item?.respondBy).not.toBeNull()
  })

  it('is on the booking\'s console timeline, with both statements and the deadline in Luanda time', async () => {
    const timeline = await bookingTimeline(ADMIN, bookingId)
    const help = timeline.find((e) => e.kind === 'help' && e.title.startsWith('Disputa de devolução'))
    expect(help?.title).toMatch(/responder até \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/)
    const refunds = timeline.filter((e) => e.kind === 'refund').map((e) => e.title)
    expect(refunds).toContain('Devolução registada pelo parceiro: 450\u00a0000,00\u00a0Kz, por transferência bancária')
    expect(timeline.find((e) => e.kind === 'refund' && e.detail === 'Referência: TRF-35B')).toBeDefined()
    expect(refunds).toContain('Cliente diz que não recebeu a devolução')
  })

  it('shows the client when the team will answer, and the supplier nothing of the request', async () => {
    expect((await refundsFor(JOAO, bookingId))[0]!.helpRespondBy).not.toBeNull()
    expect((await refundsFor(OWNER, bookingId))[0]!.helpRespondBy).toBeNull()
    expect(await asUser(ANA, async (c) =>
      (await c.query(`select 1 from support_requests where refund_attestation_id = $1`, [attestationId])).rowCount)).toBe(0)
  })

  it('uses a changed deadline for the next dispute only', async () => {
    const date = day()
    const made = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: new Date(`${date}T09:00:00+01:00`), endsAt: new Date(`${date}T22:00:00+01:00`),
      clientPhone: '+244923000091', acceptsLegal: true,
    })
    if (!made.ok) throw new Error(`request failed: ${made.reason}`)
    await transition(OWNER, made.bookingId, 'accepted')
    await transition(OWNER, made.bookingId, 'cancelled_provider', undefined, 'Obras no salão.')
    await attestRefund(OWNER, made.bookingId, { amountMinor: 1000n, method: 'numerario' })
    const second = (await refundsFor(JOAO, made.bookingId))[0]!.id

    expect(await setDisputeResponseHours(ADMIN, 24)).toBe(true)
    expect(await answerRefund(JOAO, second, 'disputed')).toBe('ok')
    const [row] = await requestsFor(second)
    const hours = (new Date(row.respond_by).getTime() - new Date(row.created_at).getTime()) / 3_600_000
    expect(hours).toBeCloseTo(24, 2)
    const [first] = await requestsFor(attestationId)
    expect((new Date(first.respond_by).getTime() - new Date(first.created_at).getTime()) / 3_600_000).toBeCloseTo(48, 2)
  })

  it('opens nothing when the client confirms they received it', async () => {
    const date = day()
    const made = await requestBooking(JOAO, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: new Date(`${date}T09:00:00+01:00`), endsAt: new Date(`${date}T22:00:00+01:00`),
      clientPhone: '+244923000091', acceptsLegal: true,
    })
    if (!made.ok) throw new Error(`request failed: ${made.reason}`)
    await transition(OWNER, made.bookingId, 'accepted')
    await transition(OWNER, made.bookingId, 'cancelled_provider', undefined, 'Obras no salão.')
    await attestRefund(OWNER, made.bookingId, { amountMinor: 1000n, method: 'numerario' })
    const id = (await refundsFor(JOAO, made.bookingId))[0]!.id
    expect(await answerRefund(JOAO, id, 'received')).toBe('ok')
    expect(await requestsFor(id)).toEqual([])
  })
})
