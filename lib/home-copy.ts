/**
 * The home hero's subtitle (slice 80), built from rows the page already
 * reads: the categories rail (categories with supply, in the
 * administrators' order) and the footer's zones (municipalities with
 * supply, the most supplied first). No category or place is named in code,
 * so a new vertical or zone shows up here the day it has parceiros.
 *
 * Pure and browser-safe: no database, no secret.
 */

/** How many categories and zones the sentence names: two of each keeps it
 *  to about three lines at 390 px, so the H1 stays the larger paint (the
 *  mobile LCP element). */
export const HERO_NAMES = 2

/** The sentence when either list is empty. */
export const HERO_FALLBACK = 'Preços reais, disponibilidade verdadeira, parceiros verificados.'

/** «a», «a e b», «a, b e c»: a list as pt-PT writes it. */
export function listPt(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`
}

/** A category name inside a sentence: «Salões de festas» → «salões de
 *  festas», but «DJs» stays «DJs» (only a capital followed by a lowercase
 *  letter is a sentence capital). */
export function inSentence(name: string): string {
  const [first, second] = [...name]
  if (!first || !second || second !== second.toLowerCase() || second === second.toUpperCase()) return name
  return first.toLowerCase() + name.slice(first.length)
}

export function heroSubtitle(categories: readonly string[], zones: readonly string[]): string {
  const kinds = categories.filter(Boolean).slice(0, HERO_NAMES)
  const places = zones.filter(Boolean).slice(0, HERO_NAMES)
  if (!kinds.length || !places.length) return HERO_FALLBACK
  const list = listPt(kinds.map(inSentence))
  const lead = list.charAt(0).toUpperCase() + list.slice(1)
  const where = zones.filter(Boolean).length > places.length ? [...places, 'outras zonas de Luanda'] : places
  return `${lead} em ${listPt(where)}, com o preço e as datas livres antes de sair de casa.`
}
