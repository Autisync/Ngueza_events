/**
 * Hiding reported content (slice 58c): the words for it. Pure, no
 * database, so the copy and the decision rules are unit-tested and the
 * admin queue, the owner's screens and the emails say the same thing.
 *
 * What the owner is told is the report's reason category and nothing
 * else: never who reported, never the administrator's note.
 */
import { reasonLabel } from '@/lib/report-labels'

export type HideTarget = 'provider' | 'review' | 'media'

/** What resolve_report() answers (0066). */
export type ResolveOutcome =
  | 'dismissed' | 'kept' | 'hidden' | 'already_hidden' | 'gone' | 'already_decided'

export const RESOLVE_OUTCOMES: readonly ResolveOutcome[] = [
  'dismissed', 'kept', 'hidden', 'already_hidden', 'gone', 'already_decided',
]

/** What restore_content() answers (0066). */
export type RestoreOutcome = 'restored' | 'not_hidden'

/** Which report targets can be hidden. A booking has nothing public. */
export const isHideable = (targetType: string): targetType is HideTarget =>
  targetType === 'provider' || targetType === 'review' || targetType === 'media'

/**
 * The admin form's choice, as the database takes it: true (hide), false
 * (keep), or null when nothing was chosen. Only an upheld report of a
 * hideable target carries a choice; anything else sends null, so a
 * tampered field on a booking or a dismissal cannot hide anything (the
 * database refuses that too).
 */
export function hideChoice(outcome: 'upheld' | 'dismissed', targetType: string, raw: unknown): boolean | null {
  if (outcome !== 'upheld' || !isHideable(targetType)) return null
  if (raw === 'esconder') return true
  if (raw === 'manter') return false
  return null
}

/** The admin queue's message after a decision, by outcome. */
export const RESOLVE_NOTICE: Record<ResolveOutcome, string> = {
  dismissed: 'Denúncia arquivada.',
  kept: 'Denúncia confirmada. O conteúdo continua visível.',
  hidden: 'Denúncia confirmada e conteúdo escondido. O dono foi avisado do motivo.',
  already_hidden: 'Denúncia confirmada. O conteúdo já estava escondido por outra decisão.',
  gone: 'Denúncia confirmada. O conteúdo já não existe.',
  already_decided: 'Esta denúncia já tinha sido decidida por outro administrador.',
}

export const isResolveOutcome = (v: unknown): v is ResolveOutcome =>
  typeof v === 'string' && (RESOLVE_OUTCOMES as readonly string[]).includes(v)

/** "a página", "a fotografia", "a avaliação": what was hidden. */
export const HIDDEN_WHAT: Record<HideTarget, string> = {
  provider: 'a página do parceiro',
  review: 'a avaliação',
  media: 'a fotografia',
}

/** The admin list of hidden content. */
export const HIDDEN_KIND: Record<HideTarget, string> = {
  provider: 'Página do parceiro',
  review: 'Avaliação',
  media: 'Fotografia',
}

/**
 * What the owner reads where the content is (the painel, the photo, the
 * booking with the review), and in the email. One sentence of fact, one
 * of reason, one of what to do.
 */
export function hiddenExplanation(target: HideTarget, reason: string): { title: string; body: string } {
  const why = `Motivo: ${reasonLabel(reason)}.`
  switch (target) {
    case 'provider':
      return {
        title: 'A sua página está escondida do público',
        body: `${why} Depois de analisar uma denúncia, a equipa da NGUEZA escondeu a página: não aparece na procura nem pode receber novos pedidos. As reservas já feitas continuam; as propostas que enviou ficam à espera e só podem ser aceites quando a página voltar a estar visível.`,
      }
    case 'media':
      return {
        title: 'Fotografia escondida do público',
        body: `${why} Depois de analisar uma denúncia, a equipa da NGUEZA escondeu esta fotografia. Só você a vê.`,
      }
    case 'review':
      return {
        title: 'A sua avaliação está escondida',
        body: `${why} Depois de analisar uma denúncia, a equipa da NGUEZA escondeu a avaliação: deixou de aparecer na página do parceiro e de contar para a classificação. Só você a vê.`,
      }
  }
}

/** Where to ask for a second look: a help request, which the team answers. */
export const APPEAL_PATH = '/ajuda?assunto=outro#contacto'

/** How to ask for a second look, with the link the reader can open. */
export const appealLine = (href: string): string =>
  `Se acha que é um engano, ou se já corrigiu o que estava em causa, peça-nos que voltemos a analisar: ${href}`

/** The two outbox kinds of 0066 and the context they carry. */
export interface HideNotificationContext {
  hide_id?: string
  target_type?: string
  reason?: string
  provider_id?: string
  provider_name?: string
  provider_slug?: string
  booking_id?: string | null
}

/** Where the owner acts on it: their painel, the photos, or their booking. */
export function hidePath(context: HideNotificationContext): string | null {
  switch (context.target_type) {
    case 'provider':
      return context.provider_id ? `/painel/${context.provider_id}#moderacao` : null
    case 'media':
      return context.provider_id ? `/painel/${context.provider_id}/fotos` : null
    case 'review':
      return context.booking_id ? `/reservas/${context.booking_id}#avaliacao` : null
    default:
      return null
  }
}

/** The email (and inbox line) for content_hidden and content_restored. */
export function renderHideMail(
  kind: 'content_hidden' | 'content_restored',
  context: HideNotificationContext,
  url: string | null,
  appealHref: string,
): { subject: string; text: string } {
  const target = isHideable(context.target_type ?? '') ? context.target_type as HideTarget : 'provider'
  const name = context.provider_name ?? 'NGUEZA'
  if (kind === 'content_restored') {
    const what = target === 'provider' ? `A página de ${name} está` : target === 'media'
      ? `A fotografia de ${name} está` : `A sua avaliação de ${name} está`
    return {
      subject: target === 'review' ? 'A sua avaliação voltou a estar visível'
        : target === 'media' ? `Fotografia de ${name} visível de novo` : `${name} está visível de novo`,
      text: [
        `${what} de novo visível para todos. A equipa da NGUEZA reviu a decisão anterior.`,
        ...(url ? ['', url] : []),
      ].join('\n'),
    }
  }
  const { title, body } = hiddenExplanation(target, context.reason ?? 'other')
  return {
    subject: target === 'review' ? `${title} — ${name}` : `${name}: ${title.charAt(0).toLowerCase()}${title.slice(1)}`,
    text: [
      body,
      '',
      'Não divulgamos quem fez a denúncia.',
      appealLine(appealHref),
      ...(url ? ['', url] : []),
    ].join('\n'),
  }
}
