import { readFile, rm } from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { asSystem, asUser, asVisitor } from '@/lib/db'
import { reportQueue, reportQueuePage } from '@/lib/admin'
import {
  confirmVisitorReport, fileAccountReport, purgeReportData, reportSubject, requestVisitorReport,
  type Defer,
} from '@/lib/reports'
import { REPORT_RULES, type ReportForm } from '@/lib/report-labels'
import { LIMITS, rateLimitKey } from '@/lib/rate-limit'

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

// What the server action does with after(): a deferred task runs once the
// answer is back. request() answers, then runs them, as a request would.
let deferred: Array<() => Promise<void>> = []
const defer: Defer = (task) => { deferred.push(task) }
async function runDeferred() {
  const tasks = deferred
  deferred = []
  for (const task of tasks) await task()
}
async function request(f: ReportForm & { email: string }, ctx: { ip?: string | null } = {}) {
  const outcome = await requestVisitorReport(f, { ...ctx, defer })
  await runDeferred()
  return outcome
}

const reportsBy = (where: string, params: unknown[]) =>
  asSystem(async (c) => (await c.query(`select * from reports where ${where} order by created_at`, params)).rows)

async function clean() {
  await rm(OUTBOX, { force: true })
  await asSystem(async (c) => {
    await c.query(`delete from reports where reporter_email like '%@teste.ao' or reporter_email like '%@gmail.com'
                      or reporter_id in ($1, $2, $3) or target_id in ($4, $5, $6)`,
                  [ANA, JOAO, UNVERIFIED, HORIZONTE, PALMEIRAS, BOOKING])
    await c.query(`delete from report_confirmations where email like '%@teste.ao' or email like '%@gmail.com'`)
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
beforeEach(async () => {
  deferred = []
  await clean()
})
afterAll(async () => {
  await clean()
  await asSystem(async (c) => {
    await c.query(`delete from profiles where id = $1`, [UNVERIFIED])
    await c.query(`delete from auth.users where id = $1`, [UNVERIFIED])
  })
})

describe('a visitor reports (confirmed by email)', () => {
  it('holds the report, mails a link, and files it only when the link is used — twice is harmless', async () => {
    expect(await request(visitor('visita@teste.ao'), { ip: '41.63.0.1' })).toBe('pending')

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
    expect(queued?.reporter).toEqual({ kind: 'email', email: 'visita@teste.ao', verified: true })
    expect(queued?.providerSlug).toBeTruthy()
  })

  it('answers the form the same whether or not the address already reported it; only the link tells', async () => {
    // A supplier who types a client's address on its own listing must not
    // learn from the answer whether that client reported it.
    await request(visitor('repete@teste.ao'))
    await confirmVisitorReport(tokenFrom((await outbox())[0]!.text))
    await rm(OUTBOX, { force: true })

    const already = await request(visitor('REPETE@teste.ao', { reason: 'wrong_info' }))
    const fresh = await request(visitor('nunca-denunciou@teste.ao', { reason: 'wrong_info' }))
    expect(already).toBe('pending')
    expect(fresh).toBe(already)
    const mail = await outbox()
    expect(mail.map((m) => m.to.toLowerCase())).toEqual(['repete@teste.ao', 'nunca-denunciou@teste.ao'])
    expect(mail[0]!.text).toBe(mail[1]!.text.replace(tokenFrom(mail[1]!.text), tokenFrom(mail[0]!.text)))

    // Whoever opens the link learns it, and a second press says the same.
    const token = tokenFrom(mail[0]!.text)
    expect(await confirmVisitorReport(token)).toBe('duplicate')
    expect(await confirmVisitorReport(token)).toBe('duplicate')
    expect(await reportsBy(`reporter_email = $1`, ['repete@teste.ao'])).toHaveLength(1)
  })

  it('treats +tags and Gmail dots as one mailbox: one allowance, one open report', async () => {
    await request(visitor('Ana.Maria@gmail.com'))
    expect(await request(visitor('anamaria+1@gmail.com'))).toBe('pending')
    expect(await request(visitor('a.n.a.maria+2@googlemail.com'))).toBe('pending')
    // The fourth spelling of the same inbox is over its 3 an hour: told
    // the same as ever, but nothing is mailed.
    expect(await request(visitor('anamaria+3@gmail.com'))).toBe('pending')

    const mail = await outbox()
    expect(mail).toHaveLength(3)
    expect(await confirmVisitorReport(tokenFrom(mail[0]!.text))).toBe('confirmed')
    expect(await confirmVisitorReport(tokenFrom(mail[1]!.text))).toBe('duplicate')
    expect(await confirmVisitorReport(tokenFrom(mail[2]!.text))).toBe('duplicate')
    expect(await reportsBy(`reporter_email like '%@g%mail.com'`, [])).toHaveLength(1)
  })

  it('refuses an expired, unknown or malformed link with a clear outcome, filing nothing', async () => {
    await request(visitor('tarde@teste.ao'))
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
    expect(await request(visitor('alvo@teste.ao', { target: 'booking', targetId: BOOKING }))).toBe('invalid_target')
    expect(await request(visitor('alvo@teste.ao', { targetId: '5fffffff-0000-0000-0000-000000000000' }))).toBe('invalid_target')
    expect(await outbox()).toHaveLength(0)
  })

  it(`rate limits per email (${REPORT_RULES.mailboxPerHour} an hour, silently) and per IP (10 an hour, visibly)`, async () => {
    for (let i = 0; i <= REPORT_RULES.mailboxPerHour; i++) {
      expect(await request(visitor('muito@teste.ao'))).toBe('pending')
    }
    // The fourth is told 'pending' too and gets no mail. Its report is held
    // like the others (the same work, so the same time), but its link was
    // never mailed: nobody can confirm it, and the sweep deletes it.
    expect(await outbox()).toHaveLength(REPORT_RULES.mailboxPerHour)
    expect(await asSystem(async (c) => (await c.query(
      `select count(*)::int as n from report_confirmations where email = 'muito@teste.ao'`)).rows[0].n))
      .toBe(REPORT_RULES.mailboxPerHour + 1)

    const ip = '41.63.0.99'
    for (let i = 0; i < 10; i++) {
      expect(await request(visitor(`ip${i}@teste.ao`), { ip })).toBe('pending')
    }
    expect(await request(visitor('ip-mais-um@teste.ao'), { ip })).toBe('limit')

    // A client past its IP limit does not use up someone else's mailbox
    // allowance: the address is not counted for an attempt the IP refused.
    for (let i = 0; i < 5; i++) {
      expect(await request(visitor('alvo-alheio@teste.ao'), { ip })).toBe('limit')
    }
    for (let i = 0; i < 3; i++) {
      expect(await request(visitor('alvo-alheio@teste.ao'), { ip: '41.63.0.100' })).toBe('pending')
    }
    expect((await outbox()).filter((m) => m.to === 'alvo-alheio@teste.ao')).toHaveLength(3)
  })

  it('does not tell a prober whether an address used the form: its mailbox allowance never shows', async () => {
    // A client reports Palmeiras as a visitor. A supplier then types that
    // client's address, and an address nobody used, on its own listing,
    // each from an IP of its own, until each IP's own limit.
    expect(await request(visitor('cliente.real@teste.ao', { targetId: PALMEIRAS }), { ip: '41.1.1.1' }))
      .toBe('pending')
    const probe = async (email: string, ip: string) => {
      const out: string[] = []
      // A target nobody can report first: it must not answer differently
      // for an address whose allowance is spent.
      out.push(await request(visitor(email, { targetId: '5fffffff-0000-0000-0000-000000000000' }), { ip }))
      for (let i = 0; i < 11; i++) out.push(await request(visitor(email), { ip }))
      return out
    }
    const victim = await probe('cliente.real@teste.ao', '41.2.2.2')
    const control = await probe('nunca-usado@teste.ao', '41.3.3.3')
    expect(victim).toEqual(control)
    expect(victim).toEqual(['invalid_target', ...Array(9).fill('pending'), 'limit', 'limit'])
    // The allowance still caps the mail each address receives: 3 an hour.
    const mail = await outbox()
    expect(mail.filter((m) => m.to === 'cliente.real@teste.ao')).toHaveLength(3)
    expect(mail.filter((m) => m.to === 'nunca-usado@teste.ao')).toHaveLength(3)
  })

  it('answers before any mail goes, the same way for a fresh and a spent mailbox', async () => {
    // A spent mailbox: its 3 an hour used up by others typing it, each
    // from an IP of their own.
    for (let i = 0; i < REPORT_RULES.mailboxPerHour; i++) {
      await request(visitor('gasta@teste.ao'), { ip: `41.64.0.${i}` })
    }
    await rm(OUTBOX, { force: true })

    const fresh = await requestVisitorReport(visitor('fresca@teste.ao'), { ip: '41.64.1.1', defer })
    const freshTasks = deferred.length
    // Nothing is mailed while the request is answered: the mail waits for after().
    expect(await outbox()).toHaveLength(0)
    await runDeferred()

    const spent = await requestVisitorReport(visitor('gasta@teste.ao'), { ip: '41.64.1.2', defer })
    const spentTasks = deferred.length
    await runDeferred()

    expect(fresh).toBe('pending')
    expect(spent).toBe(fresh)
    expect(freshTasks).toBe(1)
    expect(spentTasks).toBe(0)
    // The fresh one is mailed, after the answer; the spent one is not.
    const mail = await outbox()
    expect(mail.map((m) => m.to)).toEqual(['fresca@teste.ao'])
    // Both held a report (the same database work either way).
    expect(await asSystem(async (c) => (await c.query(
      `select email::text, count(*)::int as n from report_confirmations
        where email in ('fresca@teste.ao', 'gasta@teste.ao') group by email order by email`)).rows))
      .toEqual([{ email: 'fresca@teste.ao', n: 1 }, { email: 'gasta@teste.ao', n: REPORT_RULES.mailboxPerHour + 1 }])
  })

  describe('mails sent per IP (slice 58b, 0064)', () => {
    const hitsOf = async (limit: { bucket: string }, ip: string) =>
      asSystem(async (c) => (await c.query<{ hits: number }>(
        `select hits from rate_limit_hits where bucket = $1 and key = $2`,
        [limit.bucket, rateLimitKey(limit.bucket, ip)])).rows.map((r) => r.hits))

    it('the database and the server name the same numbers', () => {
      expect(LIMITS.reportMailIpHour.limit).toBe(REPORT_RULES.mailPerIpHour)
      expect(LIMITS.reportMailIpDay.limit).toBe(REPORT_RULES.mailPerIpDay)
      expect(LIMITS.reportMailIpHour.windowSeconds).toBe(3600)
      expect(LIMITS.reportMailIpDay.windowSeconds).toBe(86400)
    })

    it(`mails ${REPORT_RULES.mailPerIpHour} fresh addresses an hour from one IP, then none, and says pending throughout`, async () => {
      const ip = '41.64.2.1'
      const out: string[] = []
      for (let i = 0; i < REPORT_RULES.mailPerIpHour + 2; i++) out.push(await request(visitor(`canhao${i}@teste.ao`), { ip }))
      expect(out).toEqual(Array(REPORT_RULES.mailPerIpHour + 2).fill('pending'))
      expect((await outbox()).map((m) => m.to))
        .toEqual(Array.from({ length: REPORT_RULES.mailPerIpHour }, (_, i) => `canhao${i}@teste.ao`))
      // Every report held (the same work), and the IP's windows hold the
      // mails sent, under the key lib/rate-limit.ts would give that IP.
      expect(await asSystem(async (c) => (await c.query(
        `select count(*)::int as n from report_confirmations where email like 'canhao%@teste.ao'`)).rows[0].n))
        .toBe(REPORT_RULES.mailPerIpHour + 2)
      expect(await hitsOf(LIMITS.reportMailIpHour, ip)).toEqual([REPORT_RULES.mailPerIpHour])
      expect(await hitsOf(LIMITS.reportMailIpDay, ip)).toEqual([REPORT_RULES.mailPerIpHour])
      // Another IP is untouched.
      expect(await request(visitor('vizinho@teste.ao'), { ip: '41.64.2.2' })).toBe('pending')
      expect((await outbox()).filter((m) => m.to === 'vizinho@teste.ao')).toHaveLength(1)
    })

    it('counts only mails that go: an attempt on a spent mailbox costs its IP nothing', async () => {
      for (let i = 0; i < REPORT_RULES.mailboxPerHour; i++) {
        await request(visitor('cheia@teste.ao'), { ip: `41.64.3.${i}` })
      }
      const ip = '41.64.3.200'
      expect(await request(visitor('cheia@teste.ao'), { ip })).toBe('pending')
      expect(await hitsOf(LIMITS.reportMailIpHour, ip)).toEqual([0])
      await rm(OUTBOX, { force: true })
      for (let i = 0; i < REPORT_RULES.mailPerIpHour; i++) await request(visitor(`depois${i}@teste.ao`), { ip })
      expect(await outbox()).toHaveLength(REPORT_RULES.mailPerIpHour)
    })

    it(`mails the ${REPORT_RULES.mailPerIpDay}th of the day from one IP and no more, and a refused day does not charge the hour`, async () => {
      // The day's window set to one short of REPORT_RULES.mailPerIpDay, in
      // the row the function itself counts in: this pins the function's day
      // number to the server's, as the test above pins the hour's.
      const ip = '41.64.5.1'
      await asSystem((c) => c.query(
        `insert into rate_limit_hits (bucket, key, window_start, hits)
         values ($1, $2, to_timestamp(floor(extract(epoch from now()) / 86400) * 86400), $3)`,
        [LIMITS.reportMailIpDay.bucket, rateLimitKey(LIMITS.reportMailIpDay.bucket, ip), REPORT_RULES.mailPerIpDay - 1]))

      expect(await request(visitor('ultimo-do-dia@teste.ao'), { ip })).toBe('pending')
      expect(await request(visitor('depois-do-dia@teste.ao'), { ip })).toBe('pending')
      expect((await outbox()).map((m) => m.to)).toEqual(['ultimo-do-dia@teste.ao'])
      expect(await hitsOf(LIMITS.reportMailIpDay, ip)).toEqual([REPORT_RULES.mailPerIpDay])
      // The hour has room (1 of 3) but was charged only for the mail that went.
      expect(await hitsOf(LIMITS.reportMailIpHour, ip)).toEqual([1])
    })

    it('does not let a request without an IP skip the limit: all such share one allowance', async () => {
      for (let i = 0; i < REPORT_RULES.mailPerIpHour + 1; i++) {
        expect(await request(visitor(`semip${i}@teste.ao`), { ip: i % 2 ? null : undefined })).toBe('pending')
      }
      expect(await outbox()).toHaveLength(REPORT_RULES.mailPerIpHour)
      expect(await hitsOf(LIMITS.reportMailIpHour, 'unknown')).toEqual([REPORT_RULES.mailPerIpHour])
    })

    it('answers the same, before any mail goes, whether or not the IP has had its mails', async () => {
      const ip = '41.64.4.1'
      for (let i = 0; i < REPORT_RULES.mailPerIpHour; i++) await request(visitor(`gastou${i}@teste.ao`), { ip })
      await rm(OUTBOX, { force: true })

      const spent = await requestVisitorReport(visitor('a-seguir@teste.ao'), { ip, defer })
      const spentTasks = deferred.length
      await runDeferred()
      const fresh = await requestVisitorReport(visitor('a-seguir@teste.ao'), { ip: '41.64.4.2', defer })
      const freshTasks = deferred.length
      await runDeferred()

      expect(spent).toBe('pending')
      expect(fresh).toBe(spent)
      expect([spentTasks, freshTasks]).toEqual([0, 1])
      expect((await outbox()).map((m) => m.to)).toEqual(['a-seguir@teste.ao'])
    })
  })

  it('logs a mail that cannot be sent; the visitor is told pending as ever', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    // An outbox under a regular file: the mailer throws.
    process.env.MAIL_OUTBOX = 'package.json/report-mail.jsonl'
    try {
      expect(await request(visitor('sem-correio@teste.ao'))).toBe('pending')
      expect(logged).toHaveBeenCalledWith('report confirmation: the mail could not be sent', expect.anything())
    } finally {
      process.env.MAIL_OUTBOX = OUTBOX
      logged.mockRestore()
    }
  })

  it('clears a visitor email 90 days after the report is resolved', async () => {
    await request(visitor('antiga@teste.ao'))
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
    expect(queued?.reporter).toEqual({ kind: 'account', email: 'ana.cliente@exemplo.ao', verified: true })
  })

  it('cannot rewrite its own profile email to appear as someone else in the queue', async () => {
    await expect(asUser(JOAO, (c) => c.query(
      `update profiles set email = 'equipa.juridica@ngueza.com' where id = $1`, [JOAO])))
      .rejects.toMatchObject({ code: '42501' })
    expect(await fileAccountReport(JOAO, form())).toBe('filed')
    const [filed] = await reportsBy(`reporter_id = $1`, [JOAO])
    const queued = (await reportQueue(ADMIN)).find((r) => r.id === filed.id)
    expect(queued?.reporter).toEqual({ kind: 'account', email: 'joao.cliente@exemplo.ao', verified: true })
  })

  it('marks a report from before 0063 as an unverified reporter', async () => {
    // Written the way the old open insert allowed: any reporter_id.
    const [legacy] = await asSystem(async (c) => (await c.query(
      `insert into reports (reporter_id, target_type, target_id, reason) values ($1, 'provider', $2, 'other') returning id`,
      [JOAO, PALMEIRAS])).rows)
    const queued = (await reportQueue(ADMIN)).find((r) => r.id === legacy.id)
    expect(queued?.reporter).toEqual({ kind: 'account', email: expect.any(String), verified: false })
  })

  it('pages the queue by keyset, oldest first', async () => {
    expect(await fileAccountReport(ANA, form())).toBe('filed')
    expect(await fileAccountReport(ANA, form({ targetId: PALMEIRAS }))).toBe('filed')
    const all = await reportQueue(ADMIN, { limit: 500 })
    const [first, second] = [all.findIndex((r) => r.targetId === HORIZONTE && r.reporter?.kind === 'account'),
                             all.findIndex((r) => r.targetId === PALMEIRAS && r.reporter?.kind === 'account')]
    expect(first).toBeLessThan(second)
    const page = await reportQueue(ADMIN, { limit: 1, after: all[first]!.cursor })
    expect(page.map((r) => r.id)).toEqual([all[first + 1]!.id])
    // A malformed cursor starts from the oldest rather than failing.
    expect((await reportQueue(ADMIN, { limit: 1, after: 'nonsense' }))[0]?.id).toBe(all[0]!.id)

    // A page that ends exactly at the last report offers no next page;
    // one report short of it does.
    const before = all.length > 2 ? all[all.length - 3]!.cursor : null
    const rest = all.length > 2 ? 2 : all.length
    const exact = await reportQueuePage(ADMIN, { after: before, limit: rest })
    expect(exact.reports.map((r) => r.id)).toEqual(all.slice(-rest).map((r) => r.id))
    expect(exact.next).toBeNull()
    const short = await reportQueuePage(ADMIN, { after: before, limit: rest - 1 })
    expect(short.reports).toHaveLength(rest - 1)
    expect(short.next).toBe(short.reports.at(-1)!.cursor)
  })

  it('pages through reports made at the same instant, one by one, missing none', async () => {
    // Rows bulk-inserted in one statement (as before 0063) share created_at:
    // only the id tells them apart, so the cursor must carry both.
    const ids = await asSystem(async (c) => (await c.query<{ id: string }>(
      `insert into reports (target_type, target_id, reason, created_at)
       select 'provider', $1, 'other', timestamptz '2001-01-01 00:00:00.123456+00' from generate_series(1, 3)
       returning id`, [HORIZONTE])).rows.map((r) => r.id).sort())
    const seen: string[] = []
    let after: string | null = null
    for (let i = 0; i < 3; i++) {
      const page: Awaited<ReturnType<typeof reportQueuePage>> = await reportQueuePage(ADMIN, { after, limit: 1 })
      seen.push(page.reports[0]!.id)
      after = page.reports[0]!.cursor
    }
    expect(seen).toEqual(ids)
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

  it(`rate limits per account (${REPORT_RULES.accountPerHour} an hour), in the database`, async () => {
    for (let i = 0; i < REPORT_RULES.accountPerHour; i++) await fileAccountReport(ANA, form())
    expect(await fileAccountReport(ANA, form({ targetId: PALMEIRAS }))).toBe('limit')
    expect(await reportsBy(`reporter_id = $1 and target_id = $2`, [ANA, PALMEIRAS])).toHaveLength(0)
  })

  it('holds the account limit even when file_report() is called directly, as PostgREST would', async () => {
    const outcomes = await asUser(JOAO, async (c) => {
      const out: string[] = []
      for (let i = 0; i <= REPORT_RULES.accountPerHour; i++) {
        out.push((await c.query(`select file_report('provider', $1, 'fake_listing', null) as o`, [HORIZONTE])).rows[0].o)
      }
      return out
    })
    expect(outcomes).toEqual(['filed', ...Array(REPORT_RULES.accountPerHour - 1).fill('duplicate'), 'limited'])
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
