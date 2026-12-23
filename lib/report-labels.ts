/**
 * Reports (denúncias, slice 58): labels, the form's rules and the
 * confirmation email. Pure — no database, no secrets — so the copy and
 * the validation are unit-tested, and the admin queue and the public form
 * name things the same way.
 *
 * The numbers that govern reports live here: the server passes them to
 * the database functions (0063) that use them. The one exception is the
 * per-account limit, which file_report() must hold itself (a signed-in
 * user can call it directly, so it cannot take the numbers as arguments);
 * it repeats them, and tests/sql/21_reports.sql and the integration tests
 * check the two agree.
 */

export const REPORT_RULES = {
  /** A visitor's confirmation link is valid this long, then the pending
   *  report is deleted. */
  confirmHours: 24,
  /** A visitor's email stays on a report this long after it is resolved. */
  emailRetentionDays: 90,
  /** file_report() and request_report_confirmation() refuse more. A
   *  line break counts as one character, however the browser sends it. */
  detailMax: 1000,
  /** Reports one account may file, enforced inside file_report() (0063).
   *  Nobody honest reports more. */
  accountPerHour: 5,
  accountPerDay: 20,
  /** Confirmation mails one visitor mailbox may receive, however it is
   *  spelt (+tags, Gmail dots: report_email_key), enforced inside
   *  request_report_confirmation() (0063). Past them the form answers as
   *  ever and nothing is mailed. */
  mailboxPerHour: 3,
  mailboxPerDay: 10,
  /** Confirmation mails SENT from one IP, enforced inside
   *  request_report_confirmation() (0064, slice 58b; buckets
   *  LIMITS.reportMailIpHour / Day). Only a mail that goes counts; past
   *  them the form answers as ever and nothing is mailed. A request with
   *  no IP shares one allowance, keyed 'unknown'. */
  mailPerIpHour: 3,
  mailPerIpDay: 10,
} as const

/** The database's target types, and how the public URL names them. */
export type ReportTarget = 'provider' | 'review' | 'media' | 'booking'
export const TARGET_PARAM: Record<ReportTarget, string> = {
  provider: 'fornecedor', // copy-allow: the report URL's ?tipo= value, not copy
  review: 'avaliacao',
  media: 'foto',
  booking: 'reserva',
}

export function targetFromParam(param: string | undefined | null): ReportTarget | null {
  const hit = (Object.entries(TARGET_PARAM) as Array<[ReportTarget, string]>).find(([, p]) => p === param)
  return hit ? hit[0] : null
}

/** Only an account that is a party to the booking may report it. */
export const VISITOR_TARGETS: readonly ReportTarget[] = ['provider', 'review', 'media']

/** "o fornecedor", "a avaliação" — what the form says it is about. */
export const TARGET_LABEL: Record<ReportTarget, string> = {
  provider: 'este parceiro',
  review: 'esta avaliação',
  media: 'esta fotografia',
  booking: 'esta reserva',
}

/** For the admin queue. */
export const TARGET_KIND: Record<ReportTarget, string> = {
  provider: 'Parceiro',
  review: 'Avaliação',
  media: 'Fotografia',
  booking: 'Reserva',
}

export type ReportReason =
  | 'fake_listing' | 'misleading_photos' | 'fake_review'
  | 'no_show' | 'offensive' | 'wrong_info' | 'other'

export const REASON_LABEL: Record<ReportReason, string> = {
  fake_listing: 'Anúncio falso',
  misleading_photos: 'Fotografias enganosas',
  fake_review: 'Avaliação falsa',
  no_show: 'Não compareceu',
  offensive: 'Conteúdo ofensivo',
  wrong_info: 'Informação incorrecta',
  other: 'Outro',
}

/** The reasons the form offers for each kind of target, most likely
 *  first. The database accepts any reason on any target (0007); this only
 *  keeps the list short and relevant. */
export const REASONS_FOR: Record<ReportTarget, readonly ReportReason[]> = {
  provider: ['fake_listing', 'misleading_photos', 'wrong_info', 'offensive', 'other'],
  review: ['fake_review', 'offensive', 'other'],
  media: ['misleading_photos', 'offensive', 'other'],
  booking: ['no_show', 'wrong_info', 'offensive', 'other'],
}

export const reasonLabel = (reason: string): string =>
  (REASON_LABEL as Record<string, string>)[reason] ?? reason

export type ReportFieldError = 'motivo' | 'detalhe' | 'email'

export interface ReportForm {
  target: ReportTarget
  targetId: string
  reason: ReportReason
  detail: string | null
  email: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/**
 * A bare address and nothing else, checked after lower-casing. Loose on
 * what is a real mailbox (the confirmation email proves that), strict on
 * syntax: no display name, comment, list or quoting ("x<a@b.c>",
 * "(c)a@b.c", "a,b@c.d"), which a mailer parses into a different mailbox
 * than the string every limit counted. The same pattern is a CHECK on
 * reports.reporter_email and report_confirmations.email (0063).
 */
export const REPORT_EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/

/** A browser sends a textarea's line breaks as CRLF; count each as one,
 *  as maxLength does and as the database does. */
const normaliseLines = (text: string) => text.replace(/\r\n/g, '\n')

/**
 * Reads the form. `needsEmail` is true for a visitor. Returns the first
 * field at fault, or the cleaned values. A target that does not parse is
 * 'alvo': the page says the link is broken.
 */
export function parseReportForm(
  raw: { tipo?: unknown; id?: unknown; motivo?: unknown; detalhe?: unknown; email?: unknown },
  needsEmail: boolean,
): { ok: true; form: ReportForm } | { ok: false; error: ReportFieldError | 'alvo' } {
  const target = targetFromParam(typeof raw.tipo === 'string' ? raw.tipo : null)
  const targetId = typeof raw.id === 'string' ? raw.id.trim().toLowerCase() : ''
  if (!target || !UUID.test(targetId)) return { ok: false, error: 'alvo' }
  if (needsEmail && !VISITOR_TARGETS.includes(target)) return { ok: false, error: 'alvo' }

  const reason = typeof raw.motivo === 'string' ? raw.motivo : ''
  if (!(REASONS_FOR[target] as readonly string[]).includes(reason)) return { ok: false, error: 'motivo' }

  const detail = typeof raw.detalhe === 'string' ? normaliseLines(raw.detalhe).trim() : ''
  if (detail.length > REPORT_RULES.detailMax) return { ok: false, error: 'detalhe' }

  let email: string | null = null
  if (needsEmail) {
    email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : ''
    if (email.length > 254 || !REPORT_EMAIL.test(email)) return { ok: false, error: 'email' }
  }

  return {
    ok: true,
    form: { target, targetId, reason: reason as ReportReason, detail: detail || null, email },
  }
}

/** A visitor's address, for ten minutes after the form is sent, so the
 *  page can say where the link went without putting it in a URL. */
export const SENT_TO_COOKIE = 'ngz_denuncia_email'

/**
 * What the person typed, kept for ten minutes when the form comes back
 * with an error (a missing reason, an over-long detail, a bad email, the
 * rate limit), so the page can fill it in again instead of losing up to
 * 1000 characters. httpOnly, scoped to /denunciar, and tied to the one
 * target it was typed for. Never in a URL.
 */
export const DRAFT_COOKIE = 'ngz_denuncia_rascunho'

export interface ReportDraft {
  tipo: string
  id: string
  motivo: string
  detalhe: string
  email: string
}

/** A browser drops a cookie over 4096 bytes; stay well under. */
const DRAFT_BUDGET = 3500

// base64url of the UTF-8 JSON: nothing in it is percent-encoded, so an
// accented letter costs under 3 bytes of cookie instead of 6.
const toBase64Url = (text: string): string => {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const fromBase64Url = (value: string): string => {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'))
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
}

/** The cookie value for a draft. A detail too long for the budget is cut
 *  at the end (whole characters), never refused. */
export function encodeReportDraft(draft: ReportDraft): string {
  const take = (s: unknown, n: number) => (typeof s === 'string' ? Array.from(s).slice(0, n).join('') : '')
  const base = {
    tipo: take(draft.tipo, 20), id: take(draft.id, 40),
    motivo: take(draft.motivo, 40), email: take(draft.email, 254),
  }
  let chars = Array.from(normaliseLines(typeof draft.detalhe === 'string' ? draft.detalhe : ''))
  for (;;) {
    const value = toBase64Url(JSON.stringify({ ...base, detalhe: chars.join('') }))
    if (value.length <= DRAFT_BUDGET || chars.length === 0) return value
    chars = chars.slice(0, Math.floor(chars.length * 0.9))
  }
}

/** The draft for this target, or null: missing, malformed, or typed for
 *  another target. */
export function decodeReportDraft(raw: string | undefined, tipo: string, id: string): ReportDraft | null {
  if (!raw) return null
  try {
    const d = JSON.parse(fromBase64Url(raw)) as Partial<Record<keyof ReportDraft, unknown>>
    const str = (v: unknown) => (typeof v === 'string' ? v : '')
    if (str(d.tipo) !== tipo || str(d.id).toLowerCase() !== id.toLowerCase()) return null
    return { tipo, id, motivo: str(d.motivo), detalhe: str(d.detalhe), email: str(d.email) }
  } catch {
    return null
  }
}

/** The link to the form, as the provider page and the reviews use it. */
export const reportHref = (target: ReportTarget, id: string): string =>
  `/denunciar?tipo=${TARGET_PARAM[target]}&id=${encodeURIComponent(id)}`

/** The confirmation email a visitor receives. Plain text, like every
 *  other mail NGUEZA sends. */
export function renderReportConfirmation(link: string, about: string): { subject: string; text: string } {
  return {
    subject: 'Confirme a sua denúncia — NGUEZA',
    text: [
      `Recebemos uma denúncia sobre ${about} feita com este endereço de email.`,
      '',
      'A denúncia só chega à equipa da NGUEZA depois de a confirmar. Para isso, abra esta ligação:',
      link,
      '',
      `A ligação é válida durante ${REPORT_RULES.confirmHours} horas.`,
      '',
      'Usamos este email apenas para confirmar e acompanhar a denúncia.',
      'Se não foi você, ignore esta mensagem: sem confirmação, a denúncia é apagada.',
    ].join('\n'),
  }
}
