import 'server-only'

import type { PoolClient } from 'pg'

/**
 * The category lists people pick from (slice 52).
 *
 * Before this, "pickable" was `parent_id is not null`, copied into five
 * files. That offered nothing but leaves of the one vertical there was,
 * and once NGUEZA holds more than events it would have offered headings
 * and shown leaves of verticals that are not open yet. The database now
 * owns the definition (0049):
 *
 *   category_paths         every category whose whole ancestry is active
 *   assignable_categories  the subset a listing, service or request may use
 *
 * Both apply the caller's RLS, so a visitor never sees a vertical before
 * an administrator opens it. Callers pass their own connection, so the
 * read runs as whoever is asking (asVisitor for public pages).
 */

export interface CategoryOption {
  id: string
  slug: string
  name: string
  /** Its parent; null for a root (a vertical). For breadcrumbs (slice 77). */
  parentId: string | null
  /** The vertical this sits in: its root. Equal to `id` for a root. */
  rootId: string
  rootSlug: string
  rootName: string
  depth: number
  /** Own icon key, or the nearest ancestor's. Null if none on the path. */
  icon: string | null
  defaultSupplierType: 'venue' | 'service' | 'either'
  isAssignable: boolean
}

export interface CategoryGroup {
  rootId: string
  rootSlug: string
  rootName: string
  options: CategoryOption[]
}

const SELECT = `
  select id, parent_id, slug, name, root_id, root_slug, root_name, depth, resolved_icon,
         default_supplier_type, is_assignable
    from category_paths`
const ORDER = `order by root_sort, root_name, sort_path, name_path`

function toOption(r: any): CategoryOption {
  return {
    id: r.id, slug: r.slug, name: r.name, parentId: r.parent_id ?? null,
    rootId: r.root_id, rootSlug: r.root_slug, rootName: r.root_name,
    depth: r.depth, icon: r.resolved_icon,
    defaultSupplierType: r.default_supplier_type, isAssignable: r.is_assignable,
  }
}

/** What a supplier, a service or a request may name, in vertical order. */
export async function assignableCategories(c: PoolClient): Promise<CategoryOption[]> {
  const { rows } = await c.query(`${SELECT} where is_assignable ${ORDER}`)
  return rows.map(toOption)
}

/**
 * Every open category, headings included: what a search or a link may
 * name ("everything in Casa e Reparações").
 */
export async function openCategories(c: PoolClient): Promise<CategoryOption[]> {
  const { rows } = await c.query(`${SELECT} ${ORDER}`)
  return rows.map(toOption)
}

/**
 * Open categories that have something to show: a published listing, or an
 * active service of one, anywhere in their scope (subtree plus
 * cross-listed categories, category_scope). Headings are included when
 * their vertical has supply. RLS limits the listings counted to what a
 * visitor may see.
 */
export async function categoriesWithSupply(c: PoolClient): Promise<CategoryOption[]> {
  // One indexed probe per category in scope, stopping at the first
  // visible listing (providers_category_idx, services_category_idx). A
  // set of every supplied category would read every published listing
  // on each search page view.
  const { rows } = await c.query(
    `${SELECT} cp
      where exists (
        select 1 from category_scope(cp.id) sc
         where exists (select 1 from providers p where p.category_id = sc.id and p.is_published)
            or exists (select 1 from services s join providers p on p.id = s.provider_id
                        where s.category_id = sc.id and s.is_active and p.is_published))
     ${ORDER}`,
  )
  return rows.map(toOption)
}

/**
 * What a search picker offers (slice 43c, V1: the home page and /procurar
 * list the same categories). Given the categories with supply: every
 * pickable leaf, and a vertical itself as «Tudo em …» once there is a
 * second vertical to tell it from, or when it is the one being searched.
 */
export function searchPicker(withSupply: CategoryOption[], currentId?: string) {
  const verticals = new Set(withSupply.map((c) => c.rootId)).size
  const wholeVertical = (rootId: string) => verticals > 1 || rootId === currentId
  const options = withSupply.filter((c) => c.id !== c.rootId || c.isAssignable || wholeVertical(c.id))
  return { options, wholeVertical }
}

/** A vertical: a root category row (Eventos, Casa e Reparações…). */
export interface Vertical {
  id: string
  slug: string
  name: string
  icon: string | null
}

/**
 * The verticals that have supply, in vertical order (slice 76: the home
 * page's pills and the footer). Read off the categories with supply, so a
 * vertical appears once something can be found in it and never because
 * its name is in the code.
 */
export function suppliedVerticals(withSupply: CategoryOption[]): Vertical[] {
  const seen = new Map<string, Vertical>()
  for (const c of withSupply) {
    if (!seen.has(c.rootId)) seen.set(c.rootId, { id: c.rootId, slug: c.rootSlug, name: c.rootName, icon: null })
    // The root row's own icon key, when the root itself is in the list.
    if (c.id === c.rootId) seen.get(c.rootId)!.icon = c.icon
  }
  return [...seen.values()]
}

/**
 * The home page's categories rail (slice 76, plan §4.2 item 3): the same
 * categories as the search picker, without the «Tudo em …» headings the
 * vertical pills already link to, at most `limit`. A picker of headings
 * only keeps them, so the rail is never empty while the picker is not.
 */
export function railCategories(pickerOptions: CategoryOption[], limit: number): CategoryOption[] {
  const leaves = pickerOptions.filter((c) => c.id !== c.rootId)
  return (leaves.length ? leaves : pickerOptions).slice(0, Math.max(0, limit))
}

/**
 * The footer's «Categorias» (plan §4.1): the verticals with supply once
 * there are two; with one, its categories with supply instead (a lone
 * «Eventos» says less than its categories). At most `limit`, the first in
 * category order (root_sort, sort_path: the order administrators give
 * the tree), not by how much supply each has.
 */
export function footerCategories(withSupply: CategoryOption[], limit: number): Array<{ slug: string; name: string }> {
  const verticals = suppliedVerticals(withSupply)
  if (verticals.length >= 2) return verticals.slice(0, limit)
  return railCategories(withSupply, limit)
}

/** Consecutive options of one vertical, in the order given. */
export function groupByRoot(options: CategoryOption[]): CategoryGroup[] {
  const groups: CategoryGroup[] = []
  for (const option of options) {
    const last = groups[groups.length - 1]
    if (last && last.rootId === option.rootId) {
      last.options.push(option)
    } else {
      groups.push({ rootId: option.rootId, rootSlug: option.rootSlug, rootName: option.rootName, options: [option] })
    }
  }
  return groups
}

/**
 * Resolves `?categoria=` (an id or a slug) against a list. Unknown values
 * resolve to undefined, never to an error page: links in old emails and
 * bookmarks outlive categories.
 */
export function resolveCategory<T extends { id: string; slug: string }>(
  value: string | undefined, options: T[],
): T | undefined {
  if (!value) return undefined
  const v = value.trim().toLowerCase()
  return options.find((o) => o.id === v || o.slug === v)
}
