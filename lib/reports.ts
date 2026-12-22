// Server-only. Holds the visitor path (service_role) and sends mail.
import 'server-only'

import { createHash, randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'
import { asSystem, asUser, asVisitor, type JwtClaims } from '@/lib/db'
import { siteUrl } from '@/lib/env'
import { mailer } from '@/lib/email'
import { LIMITS, allowAll } from '@/lib/rate-limit'
import {
  REPORT_RULES, renderReportConfirmation,
  type ReportForm, type ReportTarget,
} from '@/lib/report-labels'

/**
 * Reports (denúncias, slice 58, 0063).
 *
 * Two doors, nothing else. A signed-in account with a verified email files
 * through file_report(), which takes the reporter from the session. A
 * visitor gives an email; the report waits in report_confirmations until
 * the link mailed to that address is used, then confirm_report() files it
 * with that email. Who may report what is decided in the database
 * (report_target_ok), never by the form.
 */

/** What is being reported, as the form shows it. Null: nothing the
 *  person may report (unknown, unpublished, someone else's booking). */
export interface ReportSubject {
  target: ReportTarget
  id: string
  /** "o fornecedor Salão Horizonte", "uma avaliação de Salão Horizonte". */
  about: string
  providerName: string
  providerSlug: string | null
}

const describe = (target: ReportTarget, providerName: string): string => {
  switch (target) {
    case 'provider': return `o fornecedor ${providerName}`
    case 'review': return `uma avaliação de ${providerName}`
    case 'media': return `uma fotografia de ${providerName}`
    case 'booking': return `uma reserva com ${providerName}`
  }
}

/**
 * Read as the person asking (a visitor, or the signed-in account), so RLS
 * decides what they can see; file_report() and confirm_report() check
 * again in the database. A booking is visible only to its parties.
 */
export async function reportSubject(
  target: ReportTarget, id: string, who: string | JwtClaims | null,
): Promise<ReportSubject | null> {
  const run = <T>(fn: (c: PoolClient) => Promise<T>) => (who ? asUser(who, fn) : asVisitor(fn))
  const sql: Record<ReportTarget, string> = {
    provider: `select p.name, p.slug from providers p
                where p.id = $1 and p.is_published and p.verification_status = 'verified'`,
    review: `select p.name, p.slug from reviews r join providers p on p.id = r.provider_id
              where r.id = $1 and r.status = 'published'
                and p.is_published and p.verification_status = 'verified'`,
    media: `select p.name, p.slug from media m join providers p on p.id = m.provider_id
             where m.id = $1 and p.is_published and p.verification_status = 'verified'`,
    booking: `select p.name, null::text as slug from bookings b join providers p on p.id = b.provider_id
               where b.id = $1`,
  }
  if (target === 'booking' && !who) return null
  const row = await run(async (c) => {
    const { rows } = await c.query<{ name: string; slug: string | null }>(sql[target], [id])
    return rows[0] ?? null
  })
  if (!row) return null
  return {
    target, id,
    about: describe(target, row.name),
    providerName: row.name,
    providerSlug: target === 'booking' ? null : row.slug,
  }
}

const errorName = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'constraint' in error
    ? String((error as { constraint?: string }).constraint ?? '') : ''

export type AccountReportOutcome = 'filed' | 'duplicate' | 'unverified' | 'invalid_target' | 'limit'

/**
 * A signed-in account reports. The per-account limit is file_report()'s
 * own (it answers 'limited'), so calling it straight through PostgREST
 * gains nothing; the per-IP limit is counted here first.
 */
export async function fileAccountReport(
  who: string | JwtClaims, form: ReportForm, ctx: { ip?: string | null } = {},
): Promise<AccountReportOutcome> {
  const ok = await allowAll([[LIMITS.reportIpHour, ctx.ip], [LIMITS.reportIpDay, ctx.ip]])
  if (!ok) return 'limit'
  try {
    const outcome = await asUser(who, async (c) => {
      const { rows } = await c.query<{ outcome: 'filed' | 'duplicate' | 'limited' }>(
        `select file_report($1, $2, $3, $4) as outcome`,
        [form.target, form.targetId, form.reason, form.detail],
      )
      return rows[0]!.outcome
    })
    return outcome === 'limited' ? 'limit' : outcome
  } catch (error) {
    const name = errorName(error)
    if (name === 'report_needs_verified_email') return 'unverified'
    if (name === 'report_target_invalid') return 'invalid_target'
    throw error
  }
}

/** No 'duplicate': whoever types an address has not shown it is theirs,
 *  so they are told the same whether or not it already reported this. */
export type VisitorReportOutcome = 'pending' | 'invalid_target' | 'limit'

/** Runs a task after the response has gone: next/server's after() in the
 *  server action, a collecting function in the tests. */
export type Defer = (task: () => Promise<void>) => void

const sha256 = (token: string) => createHash('sha256').update(token).digest('hex')
/** 32 random bytes, hex: what the link carries. */
export const TOKEN_PATTERN = /^[0-9a-f]{64}$/

/**
 * A visitor reports: the report is held, and a link is mailed to the
 * address given — every time, even when that address already has an
 * open report of the target. Saying "duplicate" here would tell anyone
 * who types a client's address whether that client reported a supplier;
 * the duplicate is told only to whoever opens the link (confirm_report).
 *
 * Rate limited per IP, visibly ('limit'), on attempts; and invisibly on
 * mail: per mailbox (+tags and Gmail dots share one allowance) and per IP,
 * counting only mails that go (slice 58b). The mailbox allowance caps how
 * much mail the form sends to one address, the IP's how much one sender
 * can have it send to everyone. The real reporter and anyone typing their
 * address share the first, so its refusal must not show: a 'limit' that
 * came early would tell a prober that this address used the form this
 * hour. Nor may either show in how long the answer takes, so every case
 * takes the same path: one call to request_report_confirmation(), which
 * counts both, holds the report either way and says whether to mail; and
 * the mail itself goes through `defer`, after the response (spec: accepted
 * trade-offs). A mailer error is logged there, never turned into a failed
 * form.
 *
 * No IP (a local dev server; never on Vercel, whose edge sets it) is not a
 * free pass: the database keys it 'unknown', one allowance for all such.
 */
export async function requestVisitorReport(
  form: ReportForm & { email: string }, ctx: { ip?: string | null; defer: Defer },
): Promise<VisitorReportOutcome> {
  // The IP first, and the mailbox only for an attempt the IP allows: one
  // client past its own limit cannot go on using up other people's
  // allowances by typing their addresses (spec: accepted trade-offs).
  if (!(await allowAll([[LIMITS.reportIpHour, ctx.ip], [LIMITS.reportIpDay, ctx.ip]]))) return 'limit'
  // The target before the mailbox is counted: otherwise a target nobody
  // can report would answer 'invalid_target' for a fresh address and
  // 'pending' for one whose allowance is spent, which is the same oracle
  // again. request_report_confirmation() checks it first as well.
  const subject = await reportSubject(form.target, form.targetId, null)
  if (!subject) return 'invalid_target'

  const token = randomBytes(32).toString('hex')
  let sendMail: boolean
  try {
    sendMail = await asSystem(async (c) => {
      const { rows } = await c.query<{ outcome: 'pending'; send_mail: boolean }>(
        `select outcome, send_mail from request_report_confirmation($1, $2, $3, $4, $5, $6, $7, $8)`,
        [form.email, form.target, form.targetId, form.reason, form.detail, sha256(token),
         REPORT_RULES.confirmHours, ctx.ip ?? null],
      )
      return rows[0]!.send_mail
    })
  } catch (error) {
    if (errorName(error) === 'report_target_invalid') return 'invalid_target'
    throw error
  }

  // Past the mailbox's or the IP's allowance nothing is mailed, and the
  // report held above can never be confirmed; the sweep deletes it at expiry.
  if (sendMail) {
    const { email } = form
    const link = `${siteUrl()}/denunciar/confirmar?token=${token}`
    ctx.defer(async () => {
      try {
        // Transactional, not marketing: a marketing unsubscribe must not
        // stop someone confirming a report.
        await mailer().send({ to: email, kind: 'transactional', ...renderReportConfirmation(link, subject.about) })
      } catch (error) {
        console.error('report confirmation: the mail could not be sent', error)
      }
    })
  }
  return 'pending'
}

export type ConfirmOutcome = 'confirmed' | 'duplicate' | 'expired' | 'gone' | 'unknown'

/** The link is used. Idempotent while the link is valid: a second
 *  confirmation repeats the first answer and files nothing more. */
export async function confirmVisitorReport(token: string): Promise<ConfirmOutcome> {
  if (!TOKEN_PATTERN.test(token)) return 'unknown'
  return asSystem(async (c) => {
    const { rows } = await c.query<{ outcome: ConfirmOutcome }>(
      `select confirm_report($1) as outcome`, [sha256(token)])
    return rows[0]!.outcome
  })
}

/** For the scheduled job: expired pending reports, and visitor emails on
 *  reports resolved longer ago than the retention period. */
export async function purgeReportData(): Promise<{ pendingDeleted: number; emailsCleared: number }> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ pending_deleted: number; emails_cleared: number }>(
      `select * from purge_report_data($1)`, [REPORT_RULES.emailRetentionDays])
    return { pendingDeleted: rows[0]?.pending_deleted ?? 0, emailsCleared: rows[0]?.emails_cleared ?? 0 }
  })
}
