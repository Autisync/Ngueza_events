import 'server-only'

import type { NotificationKind } from '@/lib/notify'

/** Every email the outbox sends, as an administrator reads it in the log.
 *  A Record over the union: a new kind without a name is a type error. */
export const NOTIFICATION_LABEL: Record<NotificationKind, string> = {
  booking_requested: 'Pedido de reserva (parceiro)', booking_requested_client: 'Pedido de reserva enviado (cliente)',
  booking_accepted: 'Reserva aceite', booking_awaiting_payment: 'Aguarda pagamento',
  booking_confirmed: 'Reserva confirmada (cliente)', booking_confirmed_provider: 'Reserva confirmada (parceiro)',
  booking_rejected: 'Pedido recusado', booking_expired: 'Pedido expirado',
  booking_cancelled_client: 'Cancelada pelo cliente', booking_cancelled_provider: 'Cancelada pelo parceiro',
  booking_completed: 'Reserva concluída', booking_no_show: 'Não compareceu',
  booking_payment_submitted: 'Comprovativo enviado', booking_released_provider: 'Data libertada (parceiro)',
  booking_unavailable: 'Data indisponível',
  provider_verified: 'Parceiro verificado', provider_rejected: 'Parceiro recusado',
  provider_suspended: 'Parceiro suspenso', provider_reinstated: 'Parceiro reactivado',
  quote_request_new: 'Novo pedido de orçamento', quote_offer_received: 'Proposta recebida', quote_offer_accepted: 'Proposta aceite',
  support_request_new: 'Novo pedido de apoio',
  refund_sent: 'Devolução enviada', refund_disputed: 'Devolução contestada',
  content_hidden: 'Conteúdo escondido', content_restored: 'Conteúdo reposto',
  account_suspended: 'Conta suspensa', account_reinstated: 'Conta reactivada',
}
