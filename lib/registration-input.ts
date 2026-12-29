// Pure: no database, no secret. «O que oferece?» at registration (slice
// 59d, D10): what each answer decides about a new business. Shared by the
// registration page, lib/onboarding.ts and the unit tests.

import type { Interval } from '@/lib/schedule-input'

/**
 * The four answers. Several may be ticked. Closed mechanics of the form,
 * not a taxonomy: they decide supplier_type, the morada rule, who sees the
 * street, the service areas and the pre-filled hours, and are never stored.
 */
export const OFFERS = ['venue', 'premises', 'home', 'remote'] as const
export type Offer = (typeof OFFERS)[number]

export const OFFER_LABEL: Record<Offer, string> = {
  venue: 'Um espaço para eventos, reservado por dia',
  premises: 'Marcações no meu espaço',
  home: 'Vou a casa do cliente',
  remote: 'À distância (online)',
}

export const OFFER_HINT: Record<Offer, string> = {
  venue: 'Salões, casas de festas, salas: cada reserva ocupa a data inteira.',
  premises: 'Os clientes vêm ter consigo: barbearia, oficina, consultório.',
  home: 'Limpezas, reparações, beleza ao domicílio. Diga abaixo onde atende.',
  remote: 'Aulas, consultas ou trabalhos feitos à distância.',
}

/** The category's rule (categories.default_supplier_type, 0047). */
export type CategoryMode = 'venue' | 'service' | 'either'

export type Visibility = 'public' | 'after_booking' | 'area_only'

export interface RegistrationPlan {
  supplierType: 'venue' | 'service'
  /** The morada must be given: clients come to the business. */
  addressRequired: boolean
  addressVisibility: Visibility
  /** «Onde atende» is kept as the business's service areas. */
  takesAreas: boolean
  /** Monday–Saturday 08:00–18:00 is stored as the business's hours. */
  prefillHours: boolean
}

/**
 * Why a combination is refused, as the field error key the page shows:
 * - 'oferta': nothing ticked;
 * - 'oferta_espaco': a category only for spaces, without «Um espaço…»;
 * - 'oferta_sem_espaco': «Um espaço…» in a category that is not for spaces;
 * - 'addressLine': the answers need a morada and none was given.
 */
export type RegistrationRefusal = 'oferta' | 'oferta_espaco' | 'oferta_sem_espaco' | 'addressLine'

/** The ticked boxes of a posted form: known answers only, each once. */
export function parseOffers(values: readonly unknown[]): Offer[] {
  const seen = new Set(values.map(String))
  return OFFERS.filter((o) => seen.has(o))
}

/**
 * What the answers decide for a category (D10). The category is the rule:
 * `venue` requires «Um espaço…», `service` forbids it, `either` follows it.
 * providers_guard_behaviour (0047) still decides in the database; this
 * names the field before the database has to refuse.
 */
export function planRegistration(
  offers: readonly Offer[], mode: CategoryMode, hasAddress: boolean,
): { ok: true; plan: RegistrationPlan } | { ok: false; error: RegistrationRefusal } {
  if (offers.length === 0) return { ok: false, error: 'oferta' }
  const venue = offers.includes('venue')
  if (mode === 'venue' && !venue) return { ok: false, error: 'oferta_espaco' }
  if (mode === 'service' && venue) return { ok: false, error: 'oferta_sem_espaco' }

  const premises = offers.includes('premises')
  const addressRequired = venue || premises
  if (addressRequired && !hasAddress) return { ok: false, error: 'addressLine' }

  return {
    ok: true,
    plan: {
      supplierType: venue ? 'venue' : 'service',
      addressRequired,
      // A space for events is open to the public; a place clients come to
      // by appointment shows its street after a booking (slice 55's
      // default); a business with no place of its own shows its area only.
      addressVisibility: venue ? 'public' : premises ? 'after_booking' : 'area_only',
      takesAreas: offers.includes('home'),
      prefillHours: !(offers.length === 1 && venue),
    },
  }
}

/** Monday–Saturday 08:00–18:00 (owner decision 5), which the parceiro confirms. */
export const PREFILLED_WEEK: readonly Interval[] = [1, 2, 3, 4, 5, 6].map((weekday) => ({
  weekday, opens: '08:00', closes: '18:00',
}))
