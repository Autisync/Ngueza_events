/**
 * Reports (denúncias, slice 58): labels, the form's rules and the
 * confirmation email. Pure — no database, no secrets — so the copy and
 * the validation are unit-tested, and the admin queue and the public form
 * name things the same way.
 *
 * The numbers that govern reports live here and nowhere else: the server
 * passes them to the database functions (0063) that use them.
 */

export const REPORT_RULES = {
  /** A visitor's confirmation link is valid this long, then the pending
   *  report is deleted. */
  confirmHours: 24,
  /** A visitor's email stays on a report this long after it is resolved. */
  emailRetentionDays: 90,
  /** The database refuses more (reports_detail_length). */
  detailMax: 1000,
} as const

/** The database's target types, and how the public URL names them. */
export type ReportTarget = 'provider' | 'review' | 'media' | 'booking'
export const TARGET_PARAM: Record<ReportTarget, string> = {
  provider: 'fornecedor',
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
  provider: 'este fornecedor',
  review: 'esta avaliação',
  media: 'esta fotografia',
  booking: 'esta reserva',
}

/** For the admin queue. */
export const TARGET_KIND: Record<ReportTarget, string> = {
  provider: 'Fornecedor',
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
// Deliberately loose: the confirmation email is what proves the address.
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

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

  const detail = typeof raw.detalhe === 'string' ? raw.detalhe.trim() : ''
  if (detail.length > REPORT_RULES.detailMax) return { ok: false, error: 'detalhe' }

  let email: string | null = null
  if (needsEmail) {
    email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : ''
    if (email.length > 254 || !EMAIL.test(email)) return { ok: false, error: 'email' }
  }

  return {
    ok: true,
    form: { target, targetId, reason: reason as ReportReason, detail: detail || null, email },
  }
}

/** A visitor's address, for ten minutes after the form is sent, so the
 *  page can say where the link went without putting it in a URL. */
export const SENT_TO_COOKIE = 'ngz_denuncia_email'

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
