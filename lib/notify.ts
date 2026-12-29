import { siteUrl, supportEmail } from '@/lib/env'
import { formatMinor } from '@/lib/money'
import { todayInLuanda } from '@/lib/safe'
import {
  durationLabel, luandaClock, PLACE_LABEL, PROVIDER_PLACE_LABEL, replacementKeepsDay, replacementSearchHref,
} from '@/lib/booking-labels'
import { APPEAL_PATH, hidePath, renderHideMail, type HideNotificationContext } from '@/lib/moderation-labels'

/**
 * Rendering for the notification outbox (§17).
 *
 * Pure and side-effect free on purpose: no database, no mailer, no
 * secrets. `lib/notifications.ts` is what fetches a pending row and
 * calls this to turn it into something sendable. Kept separate so the
 * copy can be unit-tested without a database, and so a future preview
 * screen could reuse it directly.
 */

export type NotificationKind =
  | 'booking_requested' | 'booking_accepted' | 'booking_awaiting_payment'
  | 'booking_confirmed' | 'booking_confirmed_provider' | 'booking_rejected'
  | 'booking_expired' | 'booking_cancelled_client' | 'booking_cancelled_provider'
  | 'booking_completed' | 'booking_no_show'
  | 'provider_verified' | 'provider_rejected' | 'provider_suspended' | 'provider_reinstated'
  | 'quote_request_new' | 'quote_offer_received' | 'quote_offer_accepted'
  | 'booking_payment_submitted' | 'booking_released_provider'
  | 'booking_unavailable'
  | 'support_request_new'
  | 'booking_requested_client'
  | 'refund_sent' | 'refund_disputed'
  | 'content_hidden' | 'content_restored'
  | 'account_suspended' | 'account_reinstated'

export interface RenderedMail {
  subject: string
  text: string
  /** Set when a reply should reach the team, not the sender. */
  replyTo?: string
}

interface BookingContext {
  booking_id?: string
  provider_id: string
  provider_name: string
  provider_slug: string
  starts_at: string
  ends_at: string
  from_status?: string | null
  category_id?: string | null
  location_id?: string | null
  /** Added at send time for booking_cancelled_provider (lib/notifications.ts):
   *  the booked service's own category and the party size, so the email's
   *  search is the booking page's. */
  service_category_id?: string | null
  party_size?: number | null
  /** Set by the supplier when asking for payment (0035). jsonb carries
   *  bigint as a number or string; both are read through BigInt(). */
  total_minor?: number | string | null
  deposit_minor?: number | string | null
  payment_instructions?: string | null
  /** Added at send time (lib/notifications.ts, slice 59b): a booking of an
   *  appointment offering reads «marcação», with its time, duration and
   *  the parceiro's município. Never a street (spec D9). */
  appointment?: boolean | null
  service_name?: string | null
  location_name?: string | null
  /** Where the offering's work happens (0077). The município is named
   *  only for at_provider (or no place): a remote or home appointment
   *  happens nowhere near it, as the booking page says (slice 59b review). */
  service_place?: 'at_provider' | 'at_client' | 'remote' | null
  /** Added at send time for a home service (slice 59c): the município of
   *  the client's address. Never the street, the reference point or the
   *  access notes (spec D9), which no context carries. */
  client_location_name?: string | null
}

interface ProviderContext {
  provider_id: string
  provider_name: string
  provider_slug: string
  reason?: string | null
}

interface QuoteRequestContext {
  quote_request_id: string
  category_name: string
  location_name: string
  event_date?: string | null
  capacity?: number | null
  description: string
}

interface QuoteAcceptedContext {
  quote_request_id: string
  offer_id: string
  provider_id: string
  provider_name: string
  price_minor: number | string
  event_date?: string | null
  category_name?: string | null
  location_name?: string | null
}

interface QuoteOfferContext {
  quote_request_id: string
  offer_id: string
  provider_name: string
  provider_slug: string
  price_minor: number | string
  message?: string | null
}

/** A timestamp as people in Angola read it: "19 de dezembro de 2026, 14:00". */
export function formatLuanda(iso: string): string {
  return new Date(iso).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda', dateStyle: 'long', timeStyle: 'short' })
}

function when(context: BookingContext): string {
  // §"Timestamps are timestamptz, always. Display in Africa/Luanda."
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString('pt-PT', {
      timeZone: 'Africa/Luanda', dateStyle: 'long', timeStyle: 'short',
    })
  if (context.appointment) {
    // One day, a start and an end: «15 de dezembro de 2026, 10:30–11:00».
    const day = new Date(context.starts_at).toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda', dateStyle: 'long' })
    return `${day}, ${luandaClock(context.starts_at)}–${luandaClock(context.ends_at)}`
  }
  return `${fmt(context.starts_at)} até ${fmt(context.ends_at)}`
}

/** «reserva» or «marcação» (owner decision 10; slice 59b, D11). */
const noun = (c: BookingContext) => (c.appointment ? 'marcação' : 'reserva')
const Noun = (c: BookingContext) => (c.appointment ? 'Marcação' : 'Reserva')

/** The lines that say what was booked and when. An appointment names its
 *  service, its time and duration, and the município, never a street. */
function whenLines(c: BookingContext, reader: 'client' | 'provider'): string[] {
  if (!c.appointment) return [`Data: ${when(c)}`]
  const minutes = Math.round((Date.parse(c.ends_at) - Date.parse(c.starts_at)) / 60_000)
  const place = c.service_place === 'remote' || c.service_place === 'at_client'
    ? (reader === 'client' ? PLACE_LABEL : PROVIDER_PLACE_LABEL)[c.service_place]
      + (c.service_place === 'at_client' && c.client_location_name ? ` (${c.client_location_name})` : '')
    : c.location_name
  return [
    ...(c.service_name ? [`Serviço: ${c.service_name}`] : []),
    `Quando: ${when(c)} (${durationLabel(minutes)})`,
    ...(place ? [`Local: ${place}`] : []),
  ]
}

const dashboard = (providerId: string) => `${siteUrl()}/painel/${providerId}`

/**
 * How to contest a suspension (owner decision, 17 Dec 2026): answer the
 * email, write to the team, or use the help form. The same lines on a
 * suspended account and a suspended listing.
 */
function appealLines(topic: 'conta' | 'fornecedor'): string[] {
  return [
    'Se acha que isto é um engano, ou quer contestar a decisão:',
    `- responda a este email, ou escreva para ${supportEmail()};`,
    `- ou use o formulário de ajuda: ${siteUrl()}/ajuda?assunto=${topic}#contacto`,
    '',
    'Diga-nos porque discorda. Uma pessoa da equipa NGUEZA lê e responde.',
  ]
}
const publicPage = (slug: string) => `${siteUrl()}/fornecedor/${slug}`
/** The absolute link for an email: the same place the inbox opens. */
const link = (kind: string, c: object) => {
  const path = notificationPath(kind, c as Record<string, unknown>)
  return path ? `${siteUrl()}${path}` : null
}

function bookingMail(kind: NotificationKind, c: BookingContext): RenderedMail {
  switch (kind) {
    case 'booking_requested':
      return {
        subject: `Novo pedido de ${noun(c)} — ${c.provider_name}`,
        text: [
          `Tem um novo pedido de ${noun(c)} para ${c.provider_name}.`,
          '',
          ...whenLines(c, 'provider'),
          '',
          'Aceite ou rejeite aqui:',
          link(kind, c) ?? dashboard(c.provider_id),
        ].join('\n'),
      }
    case 'booking_accepted':
      return {
        subject: `${Noun(c)} aceite — ${c.provider_name}`,
        text: [
          `${c.provider_name} aceitou o seu pedido.`,
          '',
          ...whenLines(c, 'client'),
          '',
          'Veja o próximo passo na página da reserva:',
          link(kind, c) ?? publicPage(c.provider_slug),
        ].join('\n'),
      }
    case 'booking_awaiting_payment': {
      // How much and how (slice 31). Older bookings asked for payment
      // without terms; for those, fall back to "contact the supplier".
      const total = c.total_minor == null ? null : BigInt(c.total_minor)
      const deposit = c.deposit_minor == null ? null : BigInt(c.deposit_minor)
      const booking = c.booking_id ? `${siteUrl()}/reservas/${c.booking_id}` : `${siteUrl()}/reservas`
      return {
        subject: `Aguarda o seu pagamento — ${c.provider_name}`,
        text: [
          `${c.provider_name} confirmou disponibilidade para a sua ${c.appointment ? 'hora' : 'data'} e aguarda o pagamento.`,
          '',
          ...whenLines(c, 'client'),
          ...(total === null ? [] : [
            `Total acordado: ${formatMinor(total)}`,
            ...(deposit === null ? [] : [`Sinal a pagar agora: ${formatMinor(deposit)}`]),
          ]),
          ...(c.payment_instructions ? ['', 'Como pagar:', c.payment_instructions] : []),
          '',
          total === null
            ? 'Contacte o parceiro para combinar o pagamento e depois envie o comprovativo:'
            : 'Paga directamente ao parceiro. Depois envie o comprovativo na página da reserva:',
          booking,
          '',
          'A NGUEZA nunca lhe pede para pagar para outra conta além da indicada pelo parceiro.',
        ].join('\n'),
      }
    }
    case 'booking_confirmed':
      return {
        subject: `${Noun(c)} confirmada — ${c.provider_name}`,
        text: [
          `A sua ${noun(c)} com ${c.provider_name} está confirmada.`,
          '',
          ...whenLines(c, 'client'),
          '',
          'A página da reserva tem o local, os contactos e a referência:',
          link(kind, c) ?? publicPage(c.provider_slug),
        ].join('\n'),
      }
    case 'booking_confirmed_provider':
      return {
        subject: `${Noun(c)} confirmada — ${c.provider_name}`,
        text: [
          `Uma ${noun(c)} para ${c.provider_name} ficou confirmada.`,
          '',
          ...whenLines(c, 'provider'),
          '',
          dashboard(c.provider_id),
        ].join('\n'),
      }
    case 'booking_rejected':
      return {
        subject: `Pedido não aceite — ${c.provider_name}`,
        text: [
          `${c.provider_name} não pôde aceitar o seu pedido para ${when(c)}.`,
          '',
          'Pode procurar outras datas ou outros parceiros:',
          `${siteUrl()}/procurar`,
        ].join('\n'),
      }
    case 'booking_expired': {
      // from_status says whose deadline passed. Blaming the supplier for a
      // client who never paid was wrong half the time.
      const supplierSilent = !c.from_status || c.from_status === 'requested'
      return {
        subject: `O seu pedido expirou — ${c.provider_name}`,
        text: [
          supplierSilent
            ? `O seu pedido para ${c.provider_name}, em ${when(c)}, expirou sem resposta do parceiro a tempo.`
            : `A sua ${noun(c)} com ${c.provider_name}, em ${when(c)}, expirou porque o prazo para avançar com o pagamento terminou.`,
          '',
          `${c.appointment ? 'A hora voltou' : 'A data voltou'} a ficar disponível para outros clientes. Pode pedir novamente:`,
          publicPage(c.provider_slug),
        ].join('\n'),
      }
    }
    case 'booking_cancelled_client':
      return {
        subject: `${Noun(c)} cancelada pelo cliente — ${c.provider_name}`,
        text: [
          `Uma ${noun(c)} para ${c.provider_name}, em ${when(c)}, foi cancelada pelo cliente.`,
          '',
          `${c.appointment ? 'A hora voltou' : 'A data voltou'} a ficar disponível.`,
          dashboard(c.provider_id),
        ].join('\n'),
      }
    case 'booking_cancelled_provider':
      // The client is told at once, and handed the search they need next:
      // the same category and zone on the same day, as the booking page
      // offers it (the service's category, else the parceiro's; slice 47b). The
      // booking page has the reason and the refund record.
      return {
        subject: `${Noun(c)} cancelada — ${c.provider_name}`,
        text: [
          `${c.provider_name} cancelou a sua ${noun(c)} para ${when(c)}.`,
          '',
          replacementKeepsDay(c.starts_at)
            ? 'Pedimos desculpa pelo transtorno. Para encontrar outra opção para o mesmo dia:'
            : 'Pedimos desculpa pelo transtorno. Para encontrar outra opção:',
          `${siteUrl()}${replacementSearchHref({
            startsAt: c.starts_at, categoryId: c.service_category_id ?? c.category_id,
            locationId: c.location_id, partySize: c.party_size,
          })}`,
          '',
          'O motivo, e o que pagou, estão na página da reserva:',
          link(kind, c) ?? `${siteUrl()}/reservas`,
          '',
          'Se precisar de ajuda para encontrar alternativa, responda a este email.',
        ].join('\n'),
        replyTo: supportEmail(),
      }
    case 'booking_completed':
      return {
        subject: `Esperamos que tenha corrido bem — ${c.provider_name}`,
        text: [
          `A data da sua reserva com ${c.provider_name} já passou.`,
          '',
          'Esperamos que tenha corrido tudo bem.',
        ].join('\n'),
      }
    case 'booking_requested_client':
      // The client's acknowledgement (0042): what they asked for, that it
      // is not yet a reservation, and where to follow it.
      return {
        subject: `Pedido enviado — ${c.provider_name}`,
        text: [
          `Recebemos o seu pedido de ${noun(c)} para ${c.provider_name}.`,
          '',
          ...whenLines(c, 'client'),
          '',
          ...(c.appointment
            ? ['Ainda não é uma marcação: o parceiro responde antes da hora pedida (no máximo em 48 horas),',
               'e a hora só fica guardada para si depois de aceite e confirmada. Avisamos por email em cada passo.']
            : ['Ainda não é uma reserva: o parceiro tem até 48 horas para responder, e a data só fica',
               'guardada para si depois de aceite e paga. Avisamos por email em cada passo.']),
          '',
          'Acompanhe o pedido aqui:',
          link(kind, c) ?? `${siteUrl()}/reservas`,
        ].join('\n'),
      }
    case 'booking_unavailable': {
      // Another booking took the date (0033). Say so plainly — not
      // "expired", not "rejected" — and hand them the same search on the
      // same day, which is what they actually need next.
      const search = new URLSearchParams({ data: todayInLuanda(new Date(c.starts_at)) })
      if (c.location_id) search.set('zona', c.location_id)
      if (c.category_id) search.set('categoria', c.category_id)
      return {
        subject: `Data indisponível — ${c.provider_name}`,
        text: [
          `A data que pediu a ${c.provider_name}, em ${when(c)}, foi reservada por outro cliente.`,
          '',
          'O seu pedido foi encerrado e não tem nada a pagar. Veja quem ainda está livre nesse dia:',
          `${siteUrl()}/procurar?${search.toString()}`,
          '',
          'Se a data voltar a ficar livre, pode fazer um novo pedido:',
          publicPage(c.provider_slug),
        ].join('\n'),
      }
    }
    case 'booking_no_show':
      // Sent to the CLIENT (0031): the supplier set the status themselves
      // and does not need telling; the client does, and needs a way to say
      // it is wrong.
      return {
        subject: `Reserva marcada como não comparecida — ${c.provider_name}`,
        text: [
          `${c.provider_name} marcou a sua reserva de ${when(c)} como não comparecida.`,
          '',
          'Se esteve presente ou se isto não está certo, responda a este email ou contacte a NGUEZA.',
        ].join('\n'),
      }
    case 'booking_payment_submitted':
      return {
        subject: `Comprovativo de pagamento recebido — ${c.provider_name}`,
        text: [
          `O cliente enviou o comprovativo de pagamento da reserva de ${when(c)}.`,
          '',
          'Confirme no seu painel depois de verificar que o valor entrou na sua conta.',
          'Enquanto o comprovativo estiver em análise, a data continua reservada para este cliente.',
          link(kind, c) ?? `${dashboard(c.provider_id)}/reservas`,
        ].join('\n'),
      }
    case 'booking_released_provider':
      return {
        subject: `Data libertada — ${c.provider_name}`,
        text: [
          `A reserva de ${when(c)} expirou porque o cliente não avançou com o pagamento a tempo.`,
          '',
          'A data voltou a ficar disponível no seu calendário.',
          link(kind, c) ?? `${dashboard(c.provider_id)}/reservas`,
        ].join('\n'),
      }
    default:
      throw new Error(`bookingMail: unhandled kind ${String(kind)}`)
  }
}

function providerMail(kind: NotificationKind, c: ProviderContext): RenderedMail {
  switch (kind) {
    case 'provider_verified':
      return {
        subject: `${c.provider_name} está verificado`,
        text: [
          `Boas notícias — ${c.provider_name} foi verificado e já está visível para clientes.`,
          '',
          publicPage(c.provider_slug),
        ].join('\n'),
      }
    case 'provider_reinstated':
      return {
        subject: `${c.provider_name} foi reactivado`,
        text: [
          `${c.provider_name} foi reactivado e está de novo visível para clientes.`,
          '',
          publicPage(c.provider_slug),
        ].join('\n'),
      }
    case 'provider_rejected':
      return {
        subject: `${c.provider_name} precisa de alguns ajustes`,
        text: [
          `Não foi possível verificar ${c.provider_name} desta vez.`,
          '',
          c.reason ? `Motivo: ${c.reason}` : null,
          '',
          'Corrija o que for necessário e submeta novamente a partir do seu painel:',
          dashboard(c.provider_id),
        ].filter((line): line is string => line !== null).join('\n'),
      }
    case 'provider_suspended':
      return {
        subject: `${c.provider_name} foi suspenso`,
        text: [
          `${c.provider_name} foi suspenso e deixou de estar visível para clientes.`,
          '',
          c.reason ? `Motivo: ${c.reason}` : null,
          c.reason ? '' : null,
          ...appealLines('fornecedor'),
        ].filter((line): line is string => line !== null).join('\n'),
        replyTo: supportEmail(),
      }
    default:
      throw new Error(`providerMail: unhandled kind ${String(kind)}`)
  }
}

function quoteMail(kind: NotificationKind, context: unknown): RenderedMail {
  const requestsPage = `${siteUrl()}/conta/pedidos`
  switch (kind) {
    case 'quote_request_new': {
      const c = context as QuoteRequestContext
      const when = c.event_date
        ? new Date(c.event_date).toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda', dateStyle: 'long' })
        : null
      return {
        subject: `Novo pedido de orçamento — ${c.category_name}`,
        text: [
          `Há um novo pedido de orçamento em ${c.location_name} que corresponde ao seu perfil.`,
          '',
          `Categoria: ${c.category_name}`,
          when ? `Data pretendida: ${when}` : null,
          c.capacity ? `Capacidade: ${c.capacity} pessoas` : null,
          '',
          c.description,
          '',
          'Veja o pedido e envie a sua proposta a partir do seu painel.',
        ].filter((line): line is string => line !== null).join('\n'),
      }
    }
    case 'quote_offer_received': {
      const c = context as QuoteOfferContext
      return {
        subject: `Nova proposta — ${c.provider_name}`,
        text: [
          `${c.provider_name} respondeu ao seu pedido de orçamento com uma proposta.`,
          '',
          `Preço: ${formatMinor(BigInt(c.price_minor))}`,
          c.message ? '' : null,
          c.message ? c.message : null,
          '',
          `Veja todas as propostas: ${requestsPage}`,
        ].filter((line): line is string => line !== null).join('\n'),
      }
    }
    case 'quote_offer_accepted': {
      const c = context as QuoteAcceptedContext
      const when = c.event_date
        ? new Date(c.event_date).toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda', dateStyle: 'long' })
        : null
      return {
        subject: `Proposta aceite — ${c.provider_name}`,
        text: [
          `Um cliente aceitou a sua proposta de ${formatMinor(BigInt(c.price_minor))}.`,
          '',
          c.category_name && c.location_name ? `Pedido: ${c.category_name} em ${c.location_name}` : null,
          when ? `Data pretendida: ${when}` : null,
          '',
          'O cliente vai agora pedir a reserva na sua página. Acompanhe os pedidos no seu painel:',
          link(kind, c) ?? `${dashboard(c.provider_id)}/reservas`,
        ].filter((line): line is string => line !== null).join('\n'),
      }
    }
    default:
      throw new Error(`quoteMail: unhandled kind ${String(kind)}`)
  }
}

/**
 * The account itself, suspended or reinstated by an administrator
 * (0067). Addressed to the person, never naming who decided or anything
 * the team wrote for itself: the context holds the name and the reason
 * the administrator typed for the person to read, nothing more.
 */
function accountMail(kind: 'account_suspended' | 'account_reinstated', context: Record<string, unknown>): RenderedMail {
  const c = context as { full_name?: string | null; reason?: string | null }
  const hello = c.full_name ? `Olá, ${c.full_name}.` : 'Olá.'
  if (kind === 'account_suspended') {
    return {
      subject: 'A sua conta NGUEZA foi suspensa',
      text: [
        hello,
        '',
        'A sua conta NGUEZA foi suspensa. Enquanto estiver suspensa, não consegue entrar.',
        '',
        c.reason ? `Motivo: ${c.reason}` : 'A equipa não indicou um motivo. Pode pedi-lo respondendo a este email.',
        '',
        ...appealLines('conta'),
      ].join('\n'),
      replyTo: supportEmail(),
    }
  }
  return {
    subject: 'A sua conta NGUEZA foi reactivada',
    text: [
      hello,
      '',
      'A sua conta NGUEZA foi reactivada. Já pode entrar de novo:',
      `${siteUrl()}/entrar`,
      '',
      `Se tiver alguma dúvida, responda a este email ou escreva para ${supportEmail()}.`,
    ].join('\n'),
    replyTo: supportEmail(),
  }
}

const BOOKING_KINDS = new Set<NotificationKind>([
  'booking_requested', 'booking_accepted', 'booking_awaiting_payment',
  'booking_confirmed', 'booking_confirmed_provider', 'booking_rejected',
  'booking_expired', 'booking_cancelled_client', 'booking_cancelled_provider',
  'booking_completed', 'booking_no_show', 'booking_payment_submitted', 'booking_released_provider',
  'booking_unavailable', 'booking_requested_client',
])

const QUOTE_KINDS = new Set<NotificationKind>(['quote_request_new', 'quote_offer_received', 'quote_offer_accepted'])

/** Turns one outbox row's `kind` and `context` into a subject and body. */
export function render(kind: string, context: Record<string, unknown>): RenderedMail {
  const k = kind as NotificationKind
  if (k === 'support_request_new') {
    // To every administrator (0038). The person's own words, quoted, so
    // the team can triage from the email without opening the admin. A
    // request opened by a dispute (0067) says so, with its deadline.
    const c = context as {
      topic?: string; email?: string; booking_ref?: string | null; message?: string
      respond_by?: string | null; dispute?: boolean
    }
    const by = c.respond_by ? formatLuanda(c.respond_by) : null
    return {
      subject: `${c.dispute ? 'Disputa de devolução' : 'Pedido de ajuda'} — ${c.topic ?? 'outro'}`
        + `${c.booking_ref ? ` · ref. ${c.booking_ref}` : ''}`,
      text: [
        `De: ${c.email ?? '—'}`,
        `Assunto: ${c.topic ?? '—'}${c.booking_ref ? ` · reserva ${c.booking_ref}` : ''}`,
        ...(by ? [`Responder até: ${by} (hora de Luanda)`] : []),
        '',
        ...(c.message ?? '').split('\n').map((l) => `> ${l}`),
        '',
        'Responder e marcar como resolvido:',
        `${siteUrl()}/admin/apoio`,
      ].join('\n'),
    }
  }
  if (QUOTE_KINDS.has(k)) return quoteMail(k, context)
  if (k === 'refund_sent' || k === 'refund_disputed') return refundMail(k, context)
  if (k === 'content_hidden' || k === 'content_restored') {
    // Upheld reports (0066, slice 58c): the reason category, never the
    // reporter. To a review's author too, who is not a supplier.
    const url = notificationPath(k, context)
    return renderHideMail(k, context as HideNotificationContext, url ? `${siteUrl()}${url}` : null,
                          `${siteUrl()}${APPEAL_PATH}`)
  }
  if (k === 'account_suspended' || k === 'account_reinstated') return accountMail(k, context)

  // Every booking/provider template names the supplier, so this one
  // check catches a malformed row regardless of which kind it is —
  // defence against a future kind whose enqueue trigger forgot to
  // populate context, surfacing as a clear error on that one row
  // rather than a blank or half-rendered email going out.
  if (typeof context.provider_name !== 'string' || context.provider_name === '') {
    throw new Error(`notification context missing provider_name for kind "${kind}"`)
  }

  if (BOOKING_KINDS.has(k)) return bookingMail(k, context as unknown as BookingContext)
  return providerMail(k, context as unknown as ProviderContext)
}


// ---------------------------------------------------------------------
// Where each notification takes its reader (slice 36). One answer for the
// email link and the in-app inbox, so they can never disagree: the screen
// where the person acts on it, not a generic dashboard or a public page.
// ---------------------------------------------------------------------
const TO_SUPPLIER = new Set<string>([
  'booking_requested', 'booking_confirmed_provider', 'booking_cancelled_client',
  'booking_payment_submitted', 'booking_released_provider',
])

/** A site-relative path, or null when there is nothing to open. */
export function notificationPath(kind: string, context: Record<string, unknown>): string | null {
  const c = context as {
    booking_id?: string; provider_id?: string; provider_slug?: string; support_request_id?: string
  }
  if (kind.startsWith('booking_') && c.booking_id) {
    if (TO_SUPPLIER.has(kind)) {
      return c.provider_id ? `/painel/${c.provider_id}/reservas/${c.booking_id}` : null
    }
    return `/reservas/${c.booking_id}`
  }
  switch (kind) {
    case 'provider_verified': case 'provider_rejected':
    case 'provider_suspended': case 'provider_reinstated':
      return c.provider_id ? `/painel/${c.provider_id}` : null
    case 'quote_request_new':
      return c.provider_id ? `/painel/${c.provider_id}/pedidos` : '/painel'
    case 'quote_offer_received':
      return '/conta/pedidos'
    case 'quote_offer_accepted':
      return c.provider_id ? `/painel/${c.provider_id}/reservas` : '/painel'
    case 'support_request_new':
      return '/admin/apoio'
    case 'refund_sent':
      return c.booking_id ? `/reservas/${c.booking_id}#devolucao` : null
    case 'refund_disputed':
      return c.booking_id && c.provider_id ? `/painel/${c.provider_id}/reservas/${c.booking_id}#devolucao` : null
    case 'content_hidden': case 'content_restored':
      return hidePath(context as HideNotificationContext)
    case 'account_reinstated':
      return '/conta'
    default:
      return null
  }
}


// ---------------------------------------------------------------------
// Refunds between supplier and client (0045, slice 47). Statements by the
// two parties: NGUEZA relays them and moves no money.
// ---------------------------------------------------------------------
const REFUND_METHOD_WORDS: Record<string, string> = {
  transferencia: 'transferência bancária', multicaixa_express: 'Multicaixa Express',
  numerario: 'numerário', outro: 'outro meio',
}

function refundMail(kind: 'refund_sent' | 'refund_disputed', context: Record<string, unknown>): RenderedMail {
  const c = context as {
    provider_name?: string; amount_minor?: number | string; method?: string; reference?: string | null
    client_note?: string | null; starts_at?: string
  }
  const amount = c.amount_minor === undefined ? '—' : formatMinor(BigInt(c.amount_minor))
  const how = `${REFUND_METHOD_WORDS[c.method ?? ''] ?? 'outro meio'}${c.reference ? ` (ref. ${c.reference})` : ''}`
  const url = notificationPath(kind, context)
  if (kind === 'refund_sent') {
    return {
      subject: `${c.provider_name ?? 'O parceiro'} registou uma devolução de ${amount}`,
      text: [
        `${c.provider_name ?? 'O parceiro'} diz que lhe devolveu ${amount} por ${how}.`,
        '',
        'Confirme se recebeu, ou diga-nos que não recebeu — o parceiro vê a sua resposta:',
        url ? `${siteUrl()}${url}` : `${siteUrl()}/reservas`,
        '',
        'A NGUEZA não guarda nem transfere dinheiro; regista o que cada parte diz.',
      ].join('\n'),
    }
  }
  return {
    subject: `O cliente diz que não recebeu a devolução de ${amount}`,
    text: [
      `Registou uma devolução de ${amount} por ${how}. O cliente respondeu que não a recebeu.`,
      ...(c.client_note ? ['', ...c.client_note.split('\n').map((l) => `> ${l}`)] : []),
      '',
      'Confirme a transferência com o cliente. A reserva:',
      url ? `${siteUrl()}${url}` : `${siteUrl()}/painel`,
    ].join('\n'),
  }
}
