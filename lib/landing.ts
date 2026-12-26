// Server-only. Reads through the database pool, always as a visitor.
import 'server-only'

import type { PoolClient } from 'pg'
import { asVisitor } from '@/lib/db'
import { openCategories, type CategoryOption } from '@/lib/categories'
import { decodeCursor, search, type SearchResult } from '@/lib/search'
import {
  categoryAncestry, categoryPath, isIndexable, PRICE_MIN_SAMPLE, zoneByKey, zoneKeys, zonePath, type ZoneRow,
} from '@/lib/landing-rules'

/**
 * Category and zone landing pages (slice 77, plan spec/ux/visitors.md §4.4
 * and V6): `/categorias/<categoria>` and `/categorias/<categoria>/<zona>`,
 * generated from the category and location rows, so a category or a
 * município an administrator opens gets its page with no code.
 *
 * Every fact here is read as a visitor (`asVisitor`): the counts and the
 * price floor are counts of rows RLS lets anyone read (published, verified
 * and not hidden listings, provider_is_public, and their active services),
 * so the page can only ever say what a visitor could have counted by hand.
 * No booking row is read; the landing pages say nothing about dates and
 * send the visitor to /procurar for that, where resource_is_free answers.
 */

export interface Zone extends ZoneRow {
  /** The URL segment (lib/landing-rules.ts zoneKeys). */
  key: string
}

/** How many parceiros a category (and a município) has. `shown` is what
 *  the listing shows, examples included (they are labelled there); `real`
 *  leaves examples out and is the number the page states, and the one that
 *  decides indexing and the sitemap. */
export interface Supply {
  shown: number
  real: number
}

export interface SupplyRow extends Supply {
  categoryId: string
  /** null: the category anywhere. */
  zoneId: string | null
}

/**
 * Supply per category and per (category, município), in one pass. The rule
 * is search's (lib/search.ts), written as a set:
 *
 * - a parceiro is under a category when its own category, or the category
 *   of one of its active services, is in category_scope (the subtree plus
 *   what is cross-listed under it, 0049);
 * - it is in a município when it is located under it, or one of its service
 *   areas (0051) is under it or above it (an area «Luanda» serves Talatona).
 *
 * `categoryIds` narrows it to some categories (a page and its
 * sub-categories); without it, every open category (the sitemap). Only categories and municípios with at least one
 * parceiro come back.
 */
export async function supplyCounts(c: PoolClient, categoryIds?: string[]): Promise<SupplyRow[]> {
  const { rows } = await c.query<{ category_id: string; zone_id: string | null; shown: number; real: number }>(
    `
    with cats as (
      select cp.id as category_id, sc.id as scope_id
        from category_paths cp
        cross join lateral category_scope(cp.id) sc
       where $1::uuid[] is null or cp.id = any($1::uuid[])
    ),
    pub as (
      -- RLS already limits a visitor to public listings; the explicit
      -- filter keeps the rule the same as search's for any caller. Search
      -- inner-joins the listing's own category and location, and a
      -- visitor reads only active ones, so a listing whose own município
      -- (or bairro) was closed, or whose own category was retired, is not
      -- listed there; it is not counted here either.
      select p.id, p.category_id, p.location_id, p.is_demo
        from providers p
        join categories own_cat on own_cat.id = p.category_id and own_cat.is_active
        join locations  own_loc on own_loc.id = p.location_id and own_loc.is_active
       where p.is_published and p.verification_status = 'verified'
    ),
    own as (
      select pub.id as provider_id, pub.category_id from pub
      union
      select s.provider_id, s.category_id
        from services s join pub on pub.id = s.provider_id
       where s.is_active
    ),
    pcat as (
      select distinct cats.category_id, own.provider_id
        from own join cats on cats.scope_id = own.category_id
    ),
    listed as (
      select pub.* from pub where pub.id in (select provider_id from pcat)
    ),
    pzone as (
      select distinct x.provider_id, l.id as zone_id
        from (
          select listed.id, a.id
            from listed cross join lateral location_ancestors(listed.location_id) a
          union
          select sa.provider_id, a.id
            from provider_service_areas sa join listed on listed.id = sa.provider_id
            cross join lateral location_ancestors(sa.location_id) a
          union
          select sa.provider_id, d.id
            from provider_service_areas sa join listed on listed.id = sa.provider_id
            cross join lateral location_descendants(sa.location_id) d
        ) as x(provider_id, zone_id)
        join locations l on l.id = x.zone_id and l.is_active and l.level = 'municipality'
    )
    select pcat.category_id, null::uuid as zone_id,
           count(*)::int as shown, (count(*) filter (where not listed.is_demo))::int as real
      from pcat join listed on listed.id = pcat.provider_id
     group by pcat.category_id
    union all
    select pcat.category_id, pzone.zone_id,
           count(*)::int, (count(*) filter (where not listed.is_demo))::int
      from pcat
      join listed on listed.id = pcat.provider_id
      join pzone on pzone.provider_id = pcat.provider_id
     group by pcat.category_id, pzone.zone_id
    `,
    [categoryIds ?? null],
  )
  return rows.map((r) => ({
    categoryId: r.category_id, zoneId: r.zone_id, shown: Number(r.shown), real: Number(r.real),
  }))
}

export interface PriceFloor {
  minor: bigint
  unitLabel: string
  /** Real parceiros with a price in that unit. */
  sample: number
}

/**
 * «a partir de 950 000 Kz / evento»: the lowest stated price among the
 * active services of real parceiros in the category's scope (and the
 * município), in the unit most of them price by. Prices in different
 * units are never compared. Null below PRICE_MIN_SAMPLE parceiros, when
 * nobody states a price, or when the unit has no label.
 */
export async function priceFloor(c: PoolClient, categoryId: string, zoneId: string | null): Promise<PriceFloor | null> {
  const { rows } = await c.query<{ minor: string; label: string; sample: number }>(
    `
    select min(s.price_minor)::text as minor, pu.label, count(distinct s.provider_id)::int as sample
      from services s
      join providers p on p.id = s.provider_id
      -- Only listings search can list (supplyCounts' «pub»).
      join categories own_cat on own_cat.id = p.category_id and own_cat.is_active
      join locations  own_loc on own_loc.id = p.location_id and own_loc.is_active
      join price_units pu on pu.slug = s.price_unit
     where s.is_active
       and s.price_mode in ('exact', 'from', 'range')
       and s.price_minor is not null
       and p.is_published and p.verification_status = 'verified'
       and not p.is_demo
       and s.category_id in (select id from category_scope($1::uuid))
       and ($2::uuid is null
            or p.location_id in (select id from location_descendants($2::uuid))
            or p.id in (select a.provider_id from provider_service_areas a
                         where a.location_id in (select id from location_descendants($2::uuid))
                            or a.location_id in (select id from location_ancestors($2::uuid))))
     group by pu.slug, pu.label
     order by count(distinct s.provider_id) desc, min(s.price_minor) asc, pu.slug
     limit 1
    `,
    [categoryId, zoneId],
  )
  const row = rows[0]
  if (!row || Number(row.sample) < PRICE_MIN_SAMPLE) return null
  return { minor: BigInt(row.minor), unitLabel: row.label, sample: Number(row.sample) }
}

/** Active municípios, each with its URL key. One without a key (an
 *  ambiguous slug that cannot be told apart) is left out. */
export async function landingZones(c: PoolClient): Promise<Zone[]> {
  const { rows } = await c.query<{ id: string; slug: string; name: string; parent_slug: string | null; created_at: Date }>(
    `select l.id, l.slug, l.name, p.slug as parent_slug, l.created_at
       from locations l left join locations p on p.id = l.parent_id
      where l.is_active and l.level = 'municipality'
      order by l.name, l.id`,
  )
  const zones: ZoneRow[] = rows.map((r) => ({
    id: r.id, slug: r.slug, name: r.name, parentSlug: r.parent_slug, createdAt: new Date(r.created_at).toISOString(),
  }))
  const keys = zoneKeys(zones)
  return zones.flatMap((z) => (keys.has(z.id) ? [{ ...z, key: keys.get(z.id)! }] : []))
}

// ---------------------------------------------------------------------------
// One page
// ---------------------------------------------------------------------------

export interface LandingLink {
  label: string
  href: string
}

export interface LandingPage {
  category: CategoryOption
  /** The category row's own description, if an administrator wrote one. */
  description: string | null
  zone: Zone | null
  /** Root first, the category last (the zone is added by the page). */
  ancestry: CategoryOption[]
  supply: Supply
  price: PriceFloor | null
  indexable: boolean
  /** Sub-categories with parceiros (here, when a zone is set). */
  children: LandingLink[]
  /** Municípios with parceiros in this category. */
  zones: (LandingLink & { current: boolean })[]
  results: SearchResult
  /** A cursor was given: a "Ver mais" page, never indexed on its own. */
  paged: boolean
}

export type LandingOutcome =
  | { kind: 'page'; page: LandingPage }
  /** An open category or município with nobody to show: the search's
   *  truthful empty state (quote request, wider zone, waitlist). */
  | { kind: 'empty'; searchHref: string }
  | { kind: 'not-found' }

/**
 * Everything `/categorias/<slug>[/<zona>]` shows, read as a visitor. An
 * unknown category or município is not found; a known one with nobody to
 * list goes to the search's empty state rather than a page with nothing on
 * it.
 */
export async function landingPage(params: { slug: string; zoneKey?: string; cursor?: string }): Promise<LandingOutcome> {
  const slug = params.slug.trim().toLowerCase()
  const loaded = await asVisitor(async (c) => {
    const open = await openCategories(c)
    const category = open.find((o) => o.slug === slug)
    if (!category) return null
    const zones = await landingZones(c)
    const zone = params.zoneKey !== undefined ? zoneByKey(zones, params.zoneKey) ?? null : null
    if (params.zoneKey !== undefined && !zone) return null
    const childIds = open.filter((o) => o.parentId === category.id).map((o) => o.id)
    // One connection, one query at a time (pg queues them anyway).
    const counts = await supplyCounts(c, [category.id, ...childIds])
    const price = await priceFloor(c, category.id, zone?.id ?? null)
    const description = await c.query<{ description: string | null }>(
      `select description from categories where id = $1`, [category.id])
    return { open, category, zones, zone, counts, price, description: description.rows[0]?.description ?? null }
  })
  if (!loaded) return { kind: 'not-found' }
  const { open, category, zones, zone, counts, price, description } = loaded

  const cursor = decodeCursor(params.cursor)
  const results = await search({ categoryId: category.id, locationId: zone?.id, cursor })
  if (results.hits.length === 0 && !cursor) {
    const q = new URLSearchParams({ categoria: category.id })
    if (zone) q.set('zona', zone.id)
    return { kind: 'empty', searchHref: `/procurar?${q.toString()}` }
  }

  const supplyOf = (categoryId: string, zoneId: string | null): Supply => {
    const row = counts.find((r) => r.categoryId === categoryId && r.zoneId === zoneId)
    return { shown: row?.shown ?? 0, real: row?.real ?? 0 }
  }
  const supply = supplyOf(category.id, zone?.id ?? null)

  const children = open
    .filter((o) => o.parentId === category.id && supplyOf(o.id, zone?.id ?? null).shown > 0)
    .map((o) => ({ label: o.name, href: zone ? zonePath(o.slug, zone.key) : categoryPath(o.slug) }))

  const zoneLinks = zones
    .filter((z) => supplyOf(category.id, z.id).shown > 0)
    .map((z) => ({ label: z.name, href: zonePath(category.slug, z.key), current: z.id === zone?.id }))

  return {
    kind: 'page',
    page: {
      category,
      description,
      zone,
      ancestry: categoryAncestry(open, category.id),
      supply,
      price,
      indexable: isIndexable(supply.real) && !cursor,
      children,
      zones: zoneLinks,
      results,
      paged: Boolean(cursor),
    },
  }
}

// ---------------------------------------------------------------------------
// The sitemap
// ---------------------------------------------------------------------------

/**
 * The landing pages worth a search engine's visit: every category and
 * (category, município) with at least INDEX_MIN_PARCEIROS real parceiros.
 * An empty combination is never listed; a thin one (one or two) answers
 * noindex, so listing it would only be a Search Console error.
 */
export async function landingSitemap(): Promise<string[]> {
  return asVisitor(async (c) => {
    const open = await openCategories(c)
    const zones = await landingZones(c)
    const counts = await supplyCounts(c)
    const slugOf = new Map(open.map((o) => [o.id, o.slug]))
    const keyOf = new Map(zones.map((z) => [z.id, z.key]))
    return counts
      .filter((r) => isIndexable(r.real) && slugOf.has(r.categoryId) && (r.zoneId === null || keyOf.has(r.zoneId)))
      .sort((a, b) => b.real - a.real || slugOf.get(a.categoryId)!.localeCompare(slugOf.get(b.categoryId)!)
                                       || (keyOf.get(a.zoneId ?? '') ?? '').localeCompare(keyOf.get(b.zoneId ?? '') ?? ''))
      .map((r) => r.zoneId === null
        ? categoryPath(slugOf.get(r.categoryId)!)
        : zonePath(slugOf.get(r.categoryId)!, keyOf.get(r.zoneId)!))
  })
}

/** The page a category has, for links in from the home page: only
 *  categories with supply have one. */
export function categoryHref(option: Pick<CategoryOption, 'id' | 'slug'>, supplied: Set<string>): string {
  return supplied.has(option.id) ? categoryPath(option.slug) : `/procurar?categoria=${option.id}`
}
