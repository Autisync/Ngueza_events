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
}

/**
 * The URL segment of each município. Location slugs are unique only under
 * one parent (slice 55), so a second province may bring a second
 * «centro». A slug that names one município is its key («talatona»); a
 * shared one becomes «centro-benguela» for every município that shares
 * it, never whichever row came first. A bare slug always keeps its key, so
 * a page's URL does not change when another province opens; a composite
 * that would collide with a key already taken (or a município without a
 * parent) gets no key at all: no page, rather than a page that answers for
 * the wrong place.
 */
export function zoneKeys(zones: ZoneRow[]): Map<string, string> {
  const bySlug = new Map<string, number>()
  for (const z of zones) bySlug.set(z.slug, (bySlug.get(z.slug) ?? 0) + 1)
  const keys = new Map<string, string>()
  const taken = new Set<string>()
  for (const z of zones) {
    if (bySlug.get(z.slug) === 1) {
      keys.set(z.id, z.slug)
      taken.add(z.slug)
    }
  }
  const composites = new Map<string, string>()
  const uses = new Map<string, number>()
  for (const z of zones) {
    if (bySlug.get(z.slug) === 1 || !z.parentSlug) continue
    const key = `${z.slug}-${z.parentSlug}`
    composites.set(z.id, key)
    uses.set(key, (uses.get(key) ?? 0) + 1)
  }
  for (const [id, key] of composites) if (uses.get(key) === 1 && !taken.has(key)) keys.set(id, key)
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
