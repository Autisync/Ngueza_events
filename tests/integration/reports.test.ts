import { readFile, rm } from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asVisitor } from '@/lib/db'
import { reportQueue } from '@/lib/admin'
import {
  confirmVisitorReport, fileAccountReport, purgeReportData, reportSubject, requestVisitorReport,
} from '@/lib/reports'
import { REPORT_RULES, type ReportForm } from '@/lib/report-labels'

/**
 * Slice 58: the two ways into reports, against a seeded database and the
 * test outbox. The per-role refusals are in tests/sql/21_reports.sql.
 */

const OUTBOX = '.outbox/test-reports.jsonl'
const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const PALMEIRAS = '50000000-0000-0000-0000-000000000002'
const ANA = '40000000-0000-0000-0000-000000000090'      // the seeded booking's client
const JOAO = '40000000-0000-0000-0000-000000000091'
const ADMIN = '40000000-0000-0000-0000-000000000099'
const UNVERIFIED = '45800000-0000-0000-0000-000000000001'
const BOOKING = '80000000-0000-0000-0000-000000000001' // Ana's, at Horizonte (seed)

async function outbox(): Promise<Array<{ to: string; text: string; kind: string; subject: string }>> {
  try {
    return (await readFile(OUTBOX, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}

function tokenFrom(text: string): string {
  const match = text.match(/\/denunciar\/confirmar\?token=([0-9a-f]{64})/)
  if (!match?.[1]) throw new Error(`no confirmation link in: ${text}`)
  return match[1]
}

const form = (over: Partial<ReportForm> = {}): ReportForm => ({
  target: 'provider', targetId: HORIZONTE, reason: 'fake_listing', detail: 'Não existe.', email: null, ...over,
})
const visitor = (email: string, over: Partial<ReportForm> = {}) => ({ ...form(over), email })

const reportsBy = (where: string, params: unknown[]) =>
  asSystem(async (c) => (await c.query(`select * from reports where ${where} order by created_at`, params)).rows)

async function clean() {
  await rm(OUTBOX, { force: true })
  await asSystem(async (c) => {
    await c.query(`delete from reports where reporter_email like '%@teste.ao'
                      or reporter_id in ($1, $2, $3) or target_id in ($4, $5, $6)`,
                  [ANA, JOAO, UNVERIFIED, HORIZONTE, PALMEIRAS, BOOKING])
    await c.query(`delete from report_confirmations where email like '%@teste.ao'`)
    await c.query(`delete from rate_limit_hits where bucket like 'report:%'`)
  })
}

beforeAll(async () => {
  process.env.MAIL_OUTBOX = OUTBOX
  // An account whose email is not confirmed: provisioned the one way
  // (auth.users), without email_confirmed_at.
  await asSystem(async (c) => {
    await c.query(`delete from profiles where id = $1`, [UNVERIFIED])
    await c.query(`delete from auth.users where id = $1`, [UNVERIFIED])
    await c.query(`insert into auth.users (id, email) values ($1, 'por-confirmar-58@teste.ao')`, [UNVERIFIED])
  })
})
beforeEach(clean)
afterAll(async () => {
  await clean()
  await asSystem(async (c) => {
    await c.query(`delete from profiles where id = $1`, [UNVERIFIED])
    await c.query(`delete from auth.users where id = $1`, [UNVERIFIED])
  })
})

describe('a visitor reports (confirmed by email)', () => {
  it('holds the report, mails a link, and files it only when the link is used — twice is harmless', async () => {
    expect(await requestVisitorReport(visitor('visita@teste.ao'), { ip: '41.63.0.1' })).toBe('pending')

    // Held, not in the queue.
    expect(await reportsBy(`reporter_email = $1`, ['visita@teste.ao'])).toHaveLength(0)
    const pending = await asSystem(async (c) =>
      (await c.query(`select token_hash, email, extract(epoch from expires_at - created_at)::int / 3600 as ttl_hours from report_confirmations where email = $1`,
                     ['visita@teste.ao'])).rows)
    expect(pending).toHaveLength(1)
    expect(pending[0].ttl_hours).toBe(REPORT_RULES.confirmHours)

    // One transactional mail, with the link, the validity and the purpose.
    const mail = await outbox()
    expect(mail).toHaveLength(1)
    expect(mail[0]!.to).toBe('visita@teste.ao')
    expect(mail[0]!.kind).toBe('transactional')
    expect(mail[0]!.subject).toContain('Confirme a sua denúncia')
    expect(mail[0]!.text).toContain('Salão Horizonte')
    expect(mail[0]!.text).toContain(`${REPORT_RULES.confirmHours} horas`)
    expect(mail[0]!.text).toContain('apenas para confirmar e acompanhar')
    const token = tokenFrom(mail[0]!.text)
    // The token itself is never stored, only its hash.
    expect(pending[0].token_hash).not.toBe(token)

    expect(await confirmVisitorReport(token)).toBe('confirmed')
    const filed = await reportsBy(`reporter_email = $1`, ['visita@teste.ao'])
    expect(filed).toHaveLength(1)
    expect(filed[0].reporter_id).toBeNull()
    expect(filed[0].reason).toBe('fake_listing')
    expect(filed[0].detail).toBe('Não existe.')

    expect(await confirmVisitorReport(token)).toBe('confirmed')
    expect(await reportsBy(`reporter_email = $1`, ['visita@teste.ao'])).toHaveLength(1)

    // The admin queue shows who: the confirmed email, as a visitor's.
    const queued = (await reportQueue(ADMIN)).find((r) => r.id === filed[0].id)
    expect(queued?.reporter).toEqual({ kind: 'email', email: 'visita@teste.ao' })
    expect(queued?.providerSlug).toBeTruthy()
  })

  it('tells a visitor who already has an open report of it, and sends nothing', async () => {
    await requestVisitorReport(visitor('repete@teste.ao'))
    await confirmVisitorReport(tokenFrom((await outbox())[0]!.text))
    await rm(OUTBOX, { force: true })

    expect(await requestVisitorReport(visitor('REPETE@teste.ao', { reason: 'wrong_info' }))).toBe('duplicate')
    expect(await outbox()).toHaveLength(0)
  })

  it('refuses an expired, unknown or malformed link with a clear outcome, filing nothing', async () => {
    await requestVisitorReport(visitor('tarde@teste.ao'))
    const token = tokenFrom((await outbox())[0]!.text)
    await asSystem((c) => c.query(
      `update report_confirmations set created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'
        where email = 'tarde@teste.ao'`))

    expect(await confirmVisitorReport(token)).toBe('expired')
    expect(await confirmVisitorReport('f'.repeat(64))).toBe('unknown')
    expect(await confirmVisitorReport('not-a-token')).toBe('unknown')
    expect(await reportsBy(`reporter_email = $1`, ['tarde@teste.ao'])).toHaveLength(0)

    // The sweep deletes the expired one.
    const purged = await purgeReportData()
    expect(purged.pendingDeleted).toBeGreaterThanOrEqual(1)
    expect(await confirmVisitorReport(token)).toBe('unknown')
  })

  it('refuses a booking or something that does not exist (the database decides, not the form)', async () => {
    expect(await requestVisitorReport(visitor('alvo@teste.ao', { target: 'booking', targetId: BOOKING }))).toBe('invalid_target')
    expect(await requestVisitorReport(visitor('alvo@teste.ao', { targetId: '5fffffff-0000-0000-0000-000000000000' }))).toBe('invalid_target')
    expect(await outbox()).toHaveLength(0)
  })

  it('rate limits per email (3 an hour) and per IP (10 an hour)', async () => {
    for (let i = 0; i < 3; i++) {
      expect(await requestVisitorReport(visitor('muito@teste.ao'))).toBe('pending')
    }
    expect(await requestVisitorReport(visitor('muito@teste.ao'))).toBe('limit')
    expect(await outbox()).toHaveLength(3)

    const ip = '41.63.0.99'
    for (let i = 0; i < 10; i++) {
      expect(await requestVisitorReport(visitor(`ip${i}@teste.ao`), { ip })).toBe('pending')
    }
    expect(await requestVisitorReport(visitor('ip-mais-um@teste.ao'), { ip })).toBe('limit')
  })

  it('clears a visitor email 90 days after the report is resolved', async () => {
    await requestVisitorReport(visitor('antiga@teste.ao'))
    await confirmVisitorReport(tokenFrom((await outbox())[0]!.text))
    await asSystem((c) => c.query(
      `update reports set status = 'dismissed', resolved_at = now() - interval '91 days'
        where reporter_email = 'antiga@teste.ao'`))

    const purged = await purgeReportData()
    expect(purged.emailsCleared).toBeGreaterThanOrEqual(1)
    expect(await reportsBy(`reporter_email = $1`, ['antiga@teste.ao'])).toHaveLength(0)
  })
})

describe('a signed-in account reports', () => {
  it('files straight away as itself; a second open report of the same thing is a duplicate', async () => {
    expect(await fileAccountReport(ANA, form())).toBe('filed')
    expect(await fileAccountReport(ANA, form({ reason: 'wrong_info' }))).toBe('duplicate')
    const filed = await reportsBy(`reporter_id = $1`, [ANA])
    expect(filed).toHaveLength(1)
    expect(filed[0].reporter_email).toBeNull()

    const queued = (await reportQueue(ADMIN)).find((r) => r.id === filed[0].id)
    expect(queued?.reporter).toEqual({ kind: 'account', email: 'ana.cliente@exemplo.ao' })
  })

  it('tells an account whose email is not confirmed to confirm it', async () => {
    expect(await fileAccountReport(UNVERIFIED, form())).toBe('unverified')
    expect(await reportsBy(`reporter_id = $1`, [UNVERIFIED])).toHaveLength(0)
  })

  it('lets only the parties report a booking', async () => {
    expect(await fileAccountReport(JOAO, form({ target: 'booking', targetId: BOOKING, reason: 'no_show' }))).toBe('invalid_target')
    expect(await fileAccountReport(ANA, form({ target: 'booking', targetId: BOOKING, reason: 'no_show' }))).toBe('filed')
    expect(await reportSubject('booking', BOOKING, JOAO)).toBeNull()
    expect(await reportSubject('booking', BOOKING, null)).toBeNull()
    expect((await reportSubject('booking', BOOKING, ANA))?.about).toContain('uma reserva com')
  })

  it('rate limits per account (5 an hour)', async () => {
    for (let i = 0; i < 5; i++) await fileAccountReport(ANA, form())
    expect(await fileAccountReport(ANA, form({ targetId: PALMEIRAS }))).toBe('limit')
    expect(await reportsBy(`reporter_id = $1 and target_id = $2`, [ANA, PALMEIRAS])).toHaveLength(0)
  })

  it('cannot reach the table any other way', async () => {
    await expect(asVisitor((c) => c.query(
      `insert into reports (reporter_id, target_type, target_id, reason) values ($1, 'provider', $2, 'other')`,
      [ANA, HORIZONTE]))).rejects.toMatchObject({ code: '42501' })
  })
})

describe('what the form shows', () => {
  it('names a public supplier to a visitor, and nothing hidden', async () => {
    expect((await reportSubject('provider', HORIZONTE, null))?.about).toBe('o fornecedor Salão Horizonte')
    expect(await reportSubject('provider', '5fffffff-0000-0000-0000-000000000000', null)).toBeNull()
  })
})
