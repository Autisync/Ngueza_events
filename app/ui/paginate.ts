/**
 * Pages for a list the server already holds (slice 87). Lists here are
 * bounded by their own queries, so a page is a slice of the array and the
 * page number is a plain `?pagina=` in the URL: no JavaScript, and the
 * browser's back button returns to the page the person was on.
 */
export const PAGE_SIZE = 10

export type Page<T> = {
  items: T[]
  page: number    // 1-based, always inside 1..pages
  pages: number   // at least 1
  total: number
  from: number    // 1-based position of the first item shown, 0 when empty
  to: number
}

/** `raw` is whatever arrived in the URL: anything not a whole number in range falls back to the nearest page. */
export function paginate<T>(all: readonly T[], raw: unknown, size: number = PAGE_SIZE): Page<T> {
  const total = all.length
  const pages = Math.max(1, Math.ceil(total / size))
  const asked = typeof raw === 'string' && /^\d{1,6}$/.test(raw) ? Number.parseInt(raw, 10) : 1
  const page = Math.min(Math.max(asked, 1), pages)
  const start = (page - 1) * size
  const items = all.slice(start, start + size)
  return { items, page, pages, total, from: total === 0 ? 0 : start + 1, to: start + items.length }
}

/** The numbers to print: first, last, the current page and its neighbours; 0 marks a gap. */
export function pageNumbers(page: number, pages: number): number[] {
  const keep = new Set([1, pages, page - 1, page, page + 1])
  const out: number[] = []
  for (let n = 1; n <= pages; n++) {
    if (!keep.has(n)) continue
    const last = out[out.length - 1]
    if (last !== undefined && n - last > 1) out.push(0)
    out.push(n)
  }
  return out
}

/** The same URL on another page. Page 1 carries no parameter, so it stays the list's own address. */
export function pageHref(
  path: string, params: Record<string, string | undefined>, page: number, key = 'pagina', anchor?: string,
): string {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v && k !== key) p.set(k, v)
  if (page > 1) p.set(key, String(page))
  const s = p.toString()
  return `${path}${s ? `?${s}` : ''}${anchor ? `#${anchor}` : ''}`
}
