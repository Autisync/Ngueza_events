/**
 * The six legal documents (slice 41b): their kind in the database, the
 * page each lives at, and the name a reader sees. Plain data, so pages,
 * the admin area and unit tests share one list. The kinds mirror the
 * CHECK on legal_documents.kind and legal_drafts.kind (0061); a seventh
 * document is a migration plus a row here.
 */
export const LEGAL_KINDS = [
  'terms', 'privacy', 'cancellation', 'supplier_terms', 'cookies', 'content_rules',
] as const

export type LegalKind = (typeof LEGAL_KINDS)[number]

export const LEGAL_DOC: Record<LegalKind, { href: string; label: string }> = {
  terms: { href: '/termos', label: 'Termos de Utilização' },
  privacy: { href: '/privacidade', label: 'Política de Privacidade' },
  cancellation: { href: '/cancelamento', label: 'Política de Cancelamento' },
  supplier_terms: { href: '/condicoes-fornecedores', label: 'Condições para Fornecedores' },
  cookies: { href: '/cookies', label: 'Política de Cookies' },
  content_rules: { href: '/regras-de-conteudo', label: 'Regras de Avaliações e Conteúdos' },
}

export const isLegalKind = (value: unknown): value is LegalKind =>
  typeof value === 'string' && (LEGAL_KINDS as readonly string[]).includes(value)

/** A version label as an administrator types it: "2027-01", "Versão 2". */
export const VERSION_LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u

/** "15 de dezembro de 2026", in Luanda. */
export function legalDate(at: Date): string {
  return at.toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda', day: 'numeric', month: 'long', year: 'numeric' })
}

/** Today's date in Luanda, as YYYY-MM-DD. */
export const luandaToday = (now = new Date()): string =>
  now.toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' })

/**
 * The latest date a version can be scheduled for, as YYYY-MM-DD in
 * Luanda: 365 days ahead, inside publish_legal_document()'s "within a
 * year" (0061) even across a leap day.
 */
export const luandaLatest = (now = new Date()): string =>
  luandaToday(new Date(now.getTime() + 365 * 86_400_000))

/**
 * When a version chosen for `date` (YYYY-MM-DD, from the publish form)
 * takes effect: null for today (immediately), the start of that day in
 * Luanda for a later date. Luanda is UTC+1 all year, with no summer time.
 */
export function effectiveFrom(date: string, now = new Date()): Date | null | 'invalid' | 'past' | 'too_far' {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim())
  if (!m) return 'invalid'
  const at = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00+01:00`)
  if (Number.isNaN(at.getTime()) || at.toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' }) !== date.trim()) {
    return 'invalid'
  }
  const today = luandaToday(now)
  if (date.trim() < today) return 'past'
  if (date.trim() === today) return null
  if (date.trim() > luandaLatest(now)) return 'too_far'
  return at
}
