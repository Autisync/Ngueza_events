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
 * A signed-in account reports. Rate limited per account and per IP
 * (LIMITS.report*), counted before the database is asked.
 */
export async function fileAccountReport(
  who: string | JwtClaims, form: ReportForm, ctx: { ip?: string | null } = {},
): Promise<AccountReportOutcome> {
  const accountId = typeof who === 'string' ? who : who.sub
  const ok = await allowAll([
    [LIMITS.reportAccountHour, accountId], [LIMITS.reportAccountDay, accountId],
    [LIMITS.reportIpHour, ctx.ip], [LIMITS.reportIpDay, ctx.ip],
  ])
  if (!ok) return 'limit'
  try {
    return await asUser(who, async (c) => {
      const { rows } = await c.query<{ outcome: 'filed' | 'duplicate' }>(
        `select file_report($1, $2, $3, $4) as outcome`,
        [form.target, form.targetId, form.reason, form.detail],
      )
      return rows[0]!.outcome
    })
  } catch (error) {
    const name = errorName(error)
    if (name === 'report_needs_verified_email') return 'unverified'
    if (name === 'report_target_invalid') return 'invalid_target'
    throw error
  }
}

export type VisitorReportOutcome = 'pending' | 'duplicate' | 'invalid_target' | 'limit'

const sha256 = (token: string) => createHash('sha256').update(token).digest('hex')
/** 32 random bytes, hex: what the link carries. */
export const TOKEN_PATTERN = /^[0-9a-f]{64}$/

/**
 * A visitor reports: the report is held, and a link is mailed to the
 * address given. Rate limited per email and per IP — each attempt that
 * passes sends a real email, so this is also what stops the form being
 * used to mail strangers.
 */
export async function requestVisitorReport(
  form: ReportForm & { email: string }, ctx: { ip?: string | null } = {},
): Promise<VisitorReportOutcome> {
  const ok = await allowAll([
    [LIMITS.reportEmailHour, form.email], [LIMITS.reportEmailDay, form.email],
    [LIMITS.reportIpHour, ctx.ip], [LIMITS.reportIpDay, ctx.ip],
  ])
  if (!ok) return 'limit'

  const token = randomBytes(32).toString('hex')
  let outcome: 'pending' | 'duplicate'
  try {
    outcome = await asSystem(async (c) => {
      const { rows } = await c.query<{ outcome: 'pending' | 'duplicate' }>(
        `select request_report_confirmation($1, $2, $3, $4, $5, $6, $7) as outcome`,
        [form.email, form.target, form.targetId, form.reason, form.detail, sha256(token),
         REPORT_RULES.confirmHours],
      )
      return rows[0]!.outcome
    })
  } catch (error) {
    if (errorName(error) === 'report_target_invalid') return 'invalid_target'
    throw error
  }
  if (outcome === 'duplicate') return 'duplicate'

  const subject = await reportSubject(form.target, form.targetId, null)
  const mail = renderReportConfirmation(
    `${siteUrl()}/denunciar/confirmar?token=${token}`,
    subject?.about ?? 'um conteúdo da NGUEZA',
  )
  // Transactional, not marketing: a marketing unsubscribe must not stop
  // someone confirming a report.
  await mailer().send({ to: form.email, kind: 'transactional', ...mail })
  return 'pending'
}

export type ConfirmOutcome = 'confirmed' | 'duplicate' | 'expired' | 'gone' | 'unknown'

/** The link is used. Idempotent: a second confirmation reads
 *  'confirmed' and files nothing more. */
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
