/**
 * Finds the questions on /ajuda that answer what someone typed (slice 90).
 * Pure: the page runs it on the server for ?q= (no JavaScript needed), and
 * app/ajuda/HelpSearch.tsx runs it as the person types.
 */
export interface HelpEntry {
  /** The element the answer is in: /ajuda#<id>. */
  id: string
  q: string
  /** Other words people use for it; never shown. */
  k: string
}

export const HELP_HITS = 4

const plain = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Words that say nothing about the subject. */
const NOISE = new Set(('a o as os e de da do das dos em no na nos nas um uma que se eu me meu minha meus minhas '
  + 'para por com como quando onde nao sim ja esta este isto ser ter tenho foi ao preciso quero posso').split(' '))

/** Up to HELP_HITS questions, best first; [] for an empty or wordless query. */
export function matchHelp(entries: readonly HelpEntry[], query: string): HelpEntry[] {
  const words = plain(query).split(' ').filter((w) => w.length > 1 && !NOISE.has(w))
  if (!words.length) return []
  // «pagamento» should find «pagar»: five letters are enough of a stem.
  const stems = words.map((w) => (w.length > 5 ? w.slice(0, 5) : w))
  return entries
    .map((entry, order) => {
      const q = ` ${plain(entry.q)}`
      const k = ` ${plain(entry.k)}`
      const score = stems.reduce((n, s) => n + (q.includes(` ${s}`) ? 2 : k.includes(` ${s}`) ? 1.5 : 0), 0)
      return { entry, order, score }
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, HELP_HITS)
    .map((m) => m.entry)
}
