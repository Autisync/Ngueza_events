import type { OfferingDefaults } from '@/lib/painel'
import type { PriceUnit } from '@/lib/price-units'

/**
 * Supplier-facing labels for a listing's verification state. One map,
 * used by the painel list and each business page — the business page
 * used to hand-roll a ternary that showed a suspended listing as
 * "Por submeter".
 */
export const VERIFICATION_STATUS: Record<string, { label: string; cls: 'pillOff' | 'pillWait' | 'pillOk' | 'pillBad' }> = {
  unverified: { label: 'Por submeter', cls: 'pillOff' },
  pending: { label: 'Em análise', cls: 'pillWait' },
  verified: { label: 'Verificado', cls: 'pillOk' },
  rejected: { label: 'Rejeitado — pode corrigir e voltar a submeter', cls: 'pillBad' },
  suspended: { label: 'Suspenso', cls: 'pillBad' },
}

/** `documents`: how many the listing has sent. A pending listing with
 *  none is not «Em análise» — there is nothing to analyse (slice 43c, S0). */
export const verificationLabel = (status: string, documents?: number) =>
  status === 'pending' && documents === 0
    ? { label: 'Faltam documentos', cls: 'pillWait' as const }
    : VERIFICATION_STATUS[status] ?? VERIFICATION_STATUS.unverified!

/** The kind of an offering, as the overview names it (slice 59d). */
export type OfferingKind = 'space' | 'appointment' | 'window' | 'request'

/** One sentence per kind, in this order. */
const KIND_SENTENCE: Record<OfferingKind, string> = {
  space: 'Espaço: cada reserva confirmada ocupa a data inteira.',
  appointment: 'Marcações: o cliente escolhe uma hora livre dentro do seu horário.',
  window: 'Por horário: o cliente indica o período de que precisa.',
  request: 'Por pedido: cada trabalho é combinado consigo antes.',
}
const KIND_ORDER: readonly OfferingKind[] = ['space', 'appointment', 'window', 'request']

/**
 * What an offering is, for the overview: a whole-date space, an
 * appointment (a time slot with a duration, slice 59a), a free window (a
 * time slot without one), or arranged per request (0053).
 */
export function offeringKind(o: {
  fulfilmentModel: 'exclusive_slot' | 'capacity_slot' | 'on_request'
  durationMinutes: number | null
}): OfferingKind {
  if (o.fulfilmentModel === 'exclusive_slot') return 'space'
  if (o.fulfilmentModel === 'on_request') return 'request'
  return o.durationMinutes ? 'appointment' : 'window'
}

/**
 * The painel overview's line under the business's name: one sentence per
 * kind of offering it has (D10), replacing the old venue-or-service
 * sentence. With no offering yet, the sentence of what a new one will be:
 * a space for a venue, an appointment once it has a duration otherwise.
 */
export function offeringKindLines(
  offerings: readonly Parameters<typeof offeringKind>[0][], supplierType: 'venue' | 'service',
): string[] {
  if (offerings.length === 0) {
    return [supplierType === 'venue' ? KIND_SENTENCE.space : 'Ainda sem serviços: adicione o primeiro em «Serviços e preços».']
  }
  const present = new Set(offerings.map(offeringKind))
  return KIND_ORDER.filter((k) => present.has(k)).map((k) => KIND_SENTENCE[k])
}

/**
 * How many clients the business takes at once (providers.concurrency_limit,
 * administrator-only since slice 56). Capacity is not asked at
 * registration (D10); the painel says so and who changes it.
 *
 * A time-slot offering with its own limit (services.concurrency_limit,
 * slice 56) is a pool of its own, and its row says its number
 * (`ownPoolLabel`); the business-wide sentence then says it holds only for
 * the others, so the two never contradict each other.
 */
export function capacityLine(limit: number, someOwnPool = false): string {
  const who = limit === 1 ? 'Atende 1 cliente de cada vez' : `Atende até ${limit} clientes ao mesmo tempo`
  const scope = someOwnPool ? ' nos serviços sem limite próprio; os outros indicam o seu' : ''
  return `${who}${scope}. Para mudar, fale com a equipa NGUEZA.`
}

/**
 * The row of a time-slot offering with a pool of its own: its number,
 * 1 included (a null limit shares the business's, and says nothing).
 */
export function ownPoolLabel(limit: number | null): string {
  if (limit === null) return ''
  return limit === 1 ? ' (1 cliente de cada vez)' : ` (até ${limit} ao mesmo tempo)`
}

/**
 * The unit a new offering starts in: its category's default (slice 59d,
 * 0080) when that unit is offered, otherwise «evento», as before. An edit
 * keeps the offering's own unit.
 */
export function startingUnit(
  units: readonly Pick<PriceUnit, 'slug' | 'isActive'>[], defaults: Pick<OfferingDefaults, 'priceUnit'> | undefined,
): string {
  const wanted = defaults?.priceUnit
  return wanted && units.some((u) => u.slug === wanted && u.isActive) ? wanted : 'event'
}
