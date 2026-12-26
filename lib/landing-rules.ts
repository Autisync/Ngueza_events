/**
 * The rules of the category and zone landing pages (slice 77, plan
 * spec/ux/visitors.md §4.4 and V6), with no database and no secret, so
 * they are unit-tested on their own and safe to import anywhere.
 *
 * Everything a page says comes from rows read elsewhere (lib/landing.ts);
 * this file only decides what a number allows the page to say, and how
 * the URLs and the breadcrumb are spelled.
 */

/** A landing page is indexed, and listed in the sitemap, from this many
 *  real parceiros (examples never count). Fewer is a thin page: it still
 *  serves visitors who follow a link, but asks search engines not to index
 *  it (plan V6, "Risk"). */
export const INDEX_MIN_PARCEIROS = 3

/** «a partir de …» needs this many priced parceiros in one unit. One
 *  parceiro's price is that parceiro's price, not a floor for the
 *  category (plan §2, principle 2: below a minimum sample, say nothing). */
export const PRICE_MIN_SAMPLE = 3

export function isIndexable(realParceiros: number): boolean {
  return realParceiros >= INDEX_MIN_PARCEIROS
}

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

export function categoryPath(categorySlug: string): string {
  return `/categorias/${encodeURIComponent(categorySlug)}`
}

export function zonePath(categorySlug: string, zoneKey: string): string {
  return `${categoryPath(categorySlug)}/${encodeURIComponent(zoneKey)}`
}

export interface ZoneRow {
  id: string
  slug: string
  name: string
  /** The province's slug, to tell two municípios with one slug apart. */
  parentSlug: string | null
  /** When the row was created (ISO 8601): who had a slug first. */
  createdAt: string
}

/**
 * The URL segment of each município. Location slugs are unique only under
 * one parent (slice 55), so a second province may bring a second
 * «talatona». The município created first keeps the bare slug
 * («talatona»), so a URL already shared or indexed keeps answering for the
 * same place when another province opens; every later one is told apart
 * by its province («talatona-benguela»). Ties on the creation time go to
 * the lower id, so the answer never depends on the order rows are read.
 * A newcomer whose bare slug is taken and whose composite is taken too
 * (or that has no province) gets no key at all: no page, rather than a
 * page that answers for the wrong place. Earlier rows never lose a key.
 *
 * Known limit: only active municípios are passed in (a visitor cannot
 * read the others), so if the first «talatona» is closed, the next one
 * inherits the bare slug. The old page answered 404 from the moment it
 * closed; it then answers for the other place.
 */
export function zoneKeys(zones: ZoneRow[]): Map<string, string> {
  const ordered = [...zones].sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const keys = new Map<string, string>()
  const taken = new Set<string>()
  // One pass in creation order: whoever came first keeps what it had, bare
  // or composite, and a newcomer only ever takes what is still free.
  for (const z of ordered) {
    const key = !taken.has(z.slug) ? z.slug : z.parentSlug ? `${z.slug}-${z.parentSlug}` : null
    if (key === null || taken.has(key)) continue
    keys.set(z.id, key)
    taken.add(key)
  }
  return keys
}

/** The município a URL segment names, or undefined. */
export function zoneByKey<T extends ZoneRow>(zones: T[], key: string): T | undefined {
  const wanted = key.trim().toLowerCase()
  const keys = zoneKeys(zones)
  return zones.find((z) => keys.get(z.id) === wanted)
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export interface CategoryNode {
  id: string
  slug: string
  name: string
  parentId: string | null
}

/** The category's ancestors and itself, root first. Stops on a missing
 *  parent (a retired heading) or a loop, rather than walking forever. */
export function categoryAncestry<T extends CategoryNode>(nodes: T[], id: string): T[] {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const path: T[] = []
  const seen = new Set<string>()
  let at = byId.get(id)
  while (at && !seen.has(at.id)) {
    seen.add(at.id)
    path.unshift(at)
    at = at.parentId ? byId.get(at.parentId) : undefined
  }
  return path
}

// ---------------------------------------------------------------------------
// Copy (pt-PT, Angola) and structured data
// ---------------------------------------------------------------------------

const count = new Intl.NumberFormat('pt-AO')

/** «1 parceiro», «12 parceiros». */
export function parceirosLabel(n: number): string {
  return `${count.format(n)} ${n === 1 ? 'parceiro' : 'parceiros'}`
}

/**
 * The meta description. The count is of listed parceiros, and a listed
 * parceiro whose papers lapsed shows no «Verificado» badge (slice 54a,
 * verified_badge), so the description never calls them «verificados».
 */
export function landingDescription(heading: string, realParceiros: number): string {
  const lead = realParceiros > 0 ? `${heading}: ${parceirosLabel(realParceiros)} na NGUEZA.` : `${heading} na NGUEZA.`
  return `${lead} Veja preços e fotografias e escolha a data para ver quem está livre.`
}

/** The H1 and the title: the category's own name, «em» the município's. */
export function landingHeading(categoryName: string, zoneName?: string | null): string {
  return zoneName ? `${categoryName} em ${zoneName}` : categoryName
}

export interface CrumbLink {
  label: string
  /** A same-site path; the page itself has one too, for the JSON-LD. */
  path: string
}

/**
 * schema.org BreadcrumbList for the crumbs the page shows, with absolute
 * URLs. Placed in a <script> through jsonForScript (lib/safe.ts), because
 * the names are rows an administrator types.
 */
export function breadcrumbJsonLd(site: string, crumbs: CrumbLink[]) {
  const base = site.replace(/\/+$/, '')
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.label,
      item: `${base}${c.path}`,
    })),
  }
}
