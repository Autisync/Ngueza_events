// Pure: no database, no secret. What /admin/categorias says about a
// category's offering defaults and a vertical's readiness (slice 59d).

import type { VerticalReadiness } from '@/lib/taxonomy'
import type { ServicePlace } from '@/lib/schedule-input'

/** The places an administrator picks for a category, as the painel says them. */
export const DEFAULT_PLACE_OPTIONS: readonly { value: ServicePlace; label: string }[] = [
  { value: 'at_provider', label: 'No espaço do parceiro' },
  { value: 'at_client', label: 'Em casa do cliente' },
  { value: 'remote', label: 'À distância' },
]

/** «Limpeza, Pintura e mais 3»: at most four names, so a card stays short. */
export function someNames(names: readonly string[], max = 4): string {
  if (names.length <= max) return names.join(', ')
  return `${names.slice(0, max).join(', ')} e mais ${names.length - max}`
}

/**
 * The warnings on a vertical's card (D10). A warning, never a block: the
 * toggle stays, and opening is an administrator's audited decision.
 * Empty: nothing to say.
 *
 * Two kinds. What is wrong now shows on any vertical: parceiros asked no
 * document at all, a default unit not offered. What opening needs first
 * (D10, and the owner's 17 Dec rule that a vertical opens once its own
 * document requirements are entered) shows only while the vertical is
 * closed: no requirement of its own, no offering defaults. An open
 * vertical such as Eventos, which keeps «evento» and the general
 * documents by design, does not carry them for ever.
 */
export function readinessWarnings(r: VerticalReadiness | undefined): string[] {
  if (!r || r.categories === 0) return ['Sem categorias que um parceiro possa escolher']
  const out: string[] = []
  out.push(...part(r.withoutDocuments, r.categories, 'Sem documentos pedidos (54a)'))
  if (!r.open) {
    out.push(...part(r.onlyGeneralDocuments, r.categories, 'Só se pedem os documentos gerais (54a)'))
    if (r.withoutDefaults.length === r.categories) out.push('Sem valores por omissão para novos serviços')
    else if (r.withoutDefaults.length > 0) out.push(`Sem valores por omissão: ${someNames(r.withoutDefaults)}`)
  }
  for (const unit of r.inactiveUnits) out.push(`Unidade "${unit}" inactiva`)
  return out
}

/** The whole vertical, or the categories named. */
function part(names: readonly string[], total: number, warning: string): string[] {
  if (names.length === 0) return []
  return [names.length === total ? warning : `${warning}: ${someNames(names)}`]
}
