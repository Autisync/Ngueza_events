// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Reads through the database pool.
import 'server-only'

import { asSystem, asVisitor } from '@/lib/db'
import type { Price } from '@/lib/money'
import { photoColour } from '@/lib/photo-colour'
import { isUuid } from '@/lib/safe'

/**
 * The wedge: "Salão de festas em Talatona disponível para dia 15 de Dezembro."
 *
 * A place, a date, a capacity, a price — and a truthful answer about
 * availability. A result only appears for a date if no booking holds that
 * slot, so the list never promises something the calendar cannot keep.
 */

/** relevancia: priced first, then by name. preco: cheapest first (price on
 *  request last). avaliacao: best verified rating first. (slice 42) */
export type SearchSort = 'relevancia' | 'preco' | 'avaliacao'

export interface SearchQuery {
  categoryId?: string
  locationId?: string
  capacity?: number
  date?: string           // YYYY-MM-DD, Africa/Luanda
  maxPriceMinor?: bigint
  /** Amenity slugs (0043). A space matches only with every one of them. */
  amenities?: string[]
  sort?: SearchSort
  /** Only venues (date-exclusive spaces) or only services (slice 76: the
   *  home page's Saturday rail asks for venues). A venue then needs at
   *  least one active space, so a dated answer is never about nothing. */
  supplierType?: 'venue' | 'service'
  /** Only listings with a cover photo (slice 76: no card without a photo
   *  in the home page's rails). */
  withPhoto?: boolean
  /** Leave the example profiles (0041) out: they are never bookable, so a
   *  «Livre» on one would promise nothing (slice 76). */
  realOnly?: boolean
  cursor?: Cursor
  limit?: number
}

/** Keyset, never OFFSET — this is built to hold 100k+ suppliers. */
export interface Cursor {
  /** Examples (0041) sort after every real supplier; the cursor carries it. */
  isDemo?: boolean
  hasPrice: boolean
  name: string
  id: string
  /** The sort this cursor was made for, and its numeric key (slice 42).
   *  A cursor from another sort is ignored, never misapplied. */
  sort?: SearchSort
  sortNum?: string
}

const SORT_KEYS: readonly string[] = ['relevancia', 'preco', 'avaliacao'] satisfies SearchSort[]

/** A cursor as a URL value (`?depois=`). Shared by /procurar and the
 *  landing pages (slice 77), so a "Ver mais" link reads the same on both. */
export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url')
}

/** A `?depois=` value back to a cursor; anything malformed or oversized is
 *  a first page, never an error page. */
export function decodeCursor(raw?: string): Cursor | undefined {
  if (!raw || raw.length > 1000) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (isUuid(parsed?.id) && typeof parsed?.name === 'string' && parsed.name.length <= 200) {
      const sortNum = typeof parsed.sortNum === 'string' && /^-?\d+(\.\d+)?$/.test(parsed.sortNum) ? parsed.sortNum : undefined
      const sort = SORT_KEYS.includes(parsed.sort) ? (parsed.sort as SearchSort) : undefined
      return { isDemo: Boolean(parsed.isDemo), hasPrice: Boolean(parsed.hasPrice), name: parsed.name, id: parsed.id, sort, sortNum }
    }
  } catch {
    // A malformed cursor is a first page, not an error page.
  }
  return undefined
}

export interface SearchHit {
  id: string
  slug: string
  name: string
  description: string | null
  supplierType: 'venue' | 'service'
  categoryName: string
  /** For the card's illustration when there is no photo yet (slice 43). */
  categorySlug: string
  /** Its icon key, or its nearest ancestor's (slice 52). */
  categoryIcon: string | null
  /** categoryName plus every active service's own category, deduplicated
   *  (slice 22) — what this provider actually matched the search through,
   *  not only what it registered as. */
  categoryNames: string[]
  locationName: string
  capacity: number | null
  coverImageId: string | null
  /** The cover's dominant colour, #rrggbb (slice 79, 0076), painted behind
   *  the photo while it loads; null without one (older photos). Optional
   *  so a hit built elsewhere (tests, fixtures) needs no colour. */
  coverColour?: string | null
  price: Price | null
  hasPrice: boolean
  ratingAverage: number | null
  reviewCount: number
  /** An example profile (0041): labelled, never bookable. */
  isDemo: boolean
  /** Shows «Verificado»: verified and every required paper accepted (0068). */
  verifiedBadge: boolean
  /** What the price is per: event, day, hour, person (slice 42). */
  priceUnit: string | null
  /** Its label, singular ("evento", "m²"), from price_units (0050). */
  priceUnitLabel: string | null
  /** The active spaces that matched the filters (capacity, amenities);
   *  empty for a service. For the nearest free days (slice 43c). */
  resourceIds: string[]
}

export interface SearchResult {
  hits: SearchHit[]
  nextCursor: Cursor | null
}

interface Row {
  id: string
  slug: string
  name: string
  description: string | null
  supplier_type: 'venue' | 'service'
  category_name: string
  category_slug: string
  category_icon: string | null
  extra_category_names: string[] | null
  location_name: string
  capacity: number | null
  cover_image_id: string | null
  cover_colour: string | null
  is_demo: boolean
  verified_badge: boolean
  price_unit: string | null
  price_unit_label: string | null
  resource_ids: string[] | null
  grp: boolean
  sort_num: string
  price_mode: Price['mode'] | null
  price_minor: string | null
  price_max_minor: string | null
  has_price: boolean
  rating_average: string | null
  review_count: string
}

function toPrice(row: Row): Price | null {
  if (!row.price_mode) return null
  switch (row.price_mode) {
    case 'on_request':
      return { mode: 'on_request' }
    case 'range':
      return {
        mode: 'range',
        minor: BigInt(row.price_minor ?? '0'),
        maxMinor: BigInt(row.price_max_minor ?? '0'),
      }
    default:
      return { mode: row.price_mode, minor: BigInt(row.price_minor ?? '0') }
  }
}

export async function search(query: SearchQuery): Promise<SearchResult> {
  const limit = Math.min(query.limit ?? 12, 48)

  // A whole day in Africa/Luanda (UTC+1). A venue booked for an evening
  // wedding is unavailable for that date, not merely for those hours.
  const dayStart = query.date ? `${query.date}T00:00:00+01:00` : null
  const dayEnd = query.date ? `${query.date}T23:59:59+01:00` : null

  const sort: SearchSort = query.sort ?? 'relevancia'
  // A cursor made for a different sort would land mid-list in the wrong
  // order; start from the top instead.
  const cursor = query.cursor && (query.cursor.sort ?? 'relevancia') === sort ? query.cursor : undefined

  const rows = await asVisitor(async (c) => {
    const { rows } = await c.query<Row>(
      `
      with candidate as (
        select
          p.id, p.slug, p.name, p.description, p.supplier_type, p.is_demo, p.verified_badge,
          p.category_id,
          cat.name  as category_name,
          cat.slug  as category_slug,
          loc.name  as location_name,
          r.id      as resource_id,
          r.capacity,
          (select m.external_id from media m
            where m.provider_id = p.id and m.is_cover limit 1) as cover_image_id,
          (select array_agg(cat2.name) from services sv2
             join categories cat2 on cat2.id = sv2.category_id
            where sv2.provider_id = p.id and sv2.is_active) as extra_category_names,
          (select round(avg(rv.rating_overall), 1) from reviews rv
            where rv.provider_id = p.id and rv.status = 'published' and rv.is_verified) as rating_average,
          (select count(*) from reviews rv
            where rv.provider_id = p.id and rv.status = 'published' and rv.is_verified)::int as review_count,
          s.price_mode, s.price_minor, s.price_max_minor, s.price_unit,
          -- Every space of this provider that passed the filters (slice
          -- 43c): the window runs after WHERE.
          array_remove(array_agg(r.id) over (partition by p.id), null) as resource_ids
        from providers p
        join categories cat on cat.id = p.category_id
        join locations  loc on loc.id = p.location_id
        left join resources r
               on r.provider_id = p.id and r.is_active
        left join lateral (
          select price_mode, price_minor, price_max_minor, price_unit
            from services
           where provider_id = p.id and is_active
           order by (price_mode <> 'on_request') desc, price_minor asc nulls last
           limit 1
        ) s on true
        where p.is_published
          and p.verification_status = 'verified'
          -- A provider matches a category through its own category_id OR
          -- through any active service it lists under that category —
          -- a business registered as 'djs' that also lists a 'fotografia'
          -- service is discoverable under both, not just the one it
          -- registered as. services.category_id has always been settable
          -- independently per service (see the add-service form); this is
          -- the search side finally reading it.
          --
          -- category_scope (0049) is the category's active subtree plus
          -- whatever is cross-listed under it (category_links): a
          -- make-up artist registered under Eventos is found under Beleza.
          and ($1::uuid is null or
               p.category_id in (select id from category_scope($1))
               or exists (
                 select 1 from services sv
                  where sv.provider_id = p.id and sv.is_active
                    and sv.category_id in (select id from category_scope($1))
               ))
          -- Located in the zone, or working in it (provider_service_areas,
          -- 0051): provider_serves_zone's rule, the one quote matching
          -- uses, written as a set so it is one pass and not a call per row.
          and ($2::uuid is null
               or p.location_id in (select id from location_descendants($2))
               or p.id in (select a.provider_id from provider_service_areas a
                            where a.location_id in (select id from location_descendants($2))
                               or a.location_id in (select id from location_ancestors($2))))
          -- A venue space with no stated capacity no longer matches every
          -- party size; it matches only when nobody asked for a number.
          -- Service suppliers have no spaces (r.id is null) and still pass.
          and ($3::int  is null or r.id is null or r.capacity >= $3)
          and ($4::bigint is null or s.price_minor is null or s.price_minor <= $4)
          -- Amenities (0043): the same space must have every one asked
          -- for — a jardim with parking and a salão with a generator is
          -- not "gerador + estacionamento". Only spaces have amenities,
          -- so asking for one leaves service suppliers out.
          and (cardinality($14::text[]) = 0 or (
                r.id is not null and not exists (
                  select 1 from amenities a
                   where a.slug = any($14::text[]) and a.is_active
                     and not exists (select 1 from resource_amenities ra
                                      where ra.resource_id = r.id and ra.amenity_id = a.id))))
          -- Slice 76: the home page's rails. A venue asked for by type must
          -- have a space; a venue with none has no date to be free on.
          and ($15::text is null
               or (p.supplier_type = $15::text and ($15::text <> 'venue' or r.id is not null)))
          and (not $16::boolean or exists (select 1 from media m where m.provider_id = p.id and m.is_cover))
          and (not $17::boolean or not p.is_demo)
          -- Availability, via resource_is_free (0014).
          --
          -- This MUST NOT be an inline subquery over bookings: RLS hides
          -- every booking from an anonymous visitor, so the check would
          -- silently pass for occupied dates and the search would promise
          -- venues that are already taken. The function is SECURITY
          -- DEFINER and returns only a boolean.
          and (
            $5::timestamptz is null
            or p.supplier_type <> 'venue'
            or r.id is null
            or resource_is_free(r.id, $5::timestamptz, $6::timestamptz)
          )
      ),
      ranked as (
        select distinct on (id)
          id, slug, name, description, supplier_type, category_id, category_name, category_slug, extra_category_names,
          location_name, capacity, cover_image_id, is_demo, verified_badge, price_mode, price_minor, price_max_minor,
          price_unit, rating_average, review_count, resource_ids,
          (price_mode is not null and price_mode <> 'on_request') as has_price
        from candidate
        order by id, capacity desc nulls last
      ),
      keyed as (
        -- One key shape for every sort, all ascending (slice 42):
        -- (is_demo, grp, sort_num, name, id). A tuple comparison against a
        -- mixed ASC/DESC order silently repeats and skips rows, so "desc"
        -- sorts are negated rather than reversed.
        select *,
          case when $12 = 'avaliacao' then false else not has_price end as grp,
          case $12
            when 'preco'     then coalesce(price_minor, 0)::numeric
            when 'avaliacao' then -(coalesce(rating_average, 0) * 100000 + review_count)
            else 0
          end as sort_num
        from ranked
      )
      -- The icon is resolved for the page only, never per candidate; so is
      -- the cover's colour (slice 79), one index probe per card shown.
      select keyed.*, category_icon(keyed.category_id) as category_icon,
             (select pu.label from price_units pu where pu.slug = keyed.price_unit) as price_unit_label,
             (select m.dominant_colour from media m
               where m.provider_id = keyed.id and m.is_cover limit 1) as cover_colour
        from keyed
       -- Real suppliers always before examples (0041): is_demo leads.
       where ($7::boolean is null
              or (is_demo, grp, sort_num, name, id) > ($11::boolean, $7::boolean, $13::numeric, $8::text, $9::uuid))
       order by is_demo asc, grp asc, sort_num asc, name asc, id asc
       limit $10
      `,
      [
        query.categoryId ?? null,
        query.locationId ?? null,
        query.capacity ?? null,
        query.maxPriceMinor?.toString() ?? null,
        dayStart,
        dayEnd,
        cursor ? (sort === 'avaliacao' ? false : !cursor.hasPrice) : null,
        cursor?.name ?? null,
        cursor?.id ?? null,
        limit + 1,
        cursor?.isDemo ?? false,
        sort,
        cursor?.sortNum ?? '0',
        query.amenities ?? [],
        query.supplierType ?? null,
        query.withPhoto ?? false,
        query.realOnly ?? false,
      ],
    )
    return rows
  })

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]

  return {
    hits: page.map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      supplierType: row.supplier_type,
      categoryName: row.category_name,
      categorySlug: row.category_slug,
      categoryIcon: row.category_icon,
      categoryNames: [row.category_name, ...(row.extra_category_names ?? [])]
        .filter((name, i, all) => all.indexOf(name) === i),
      locationName: row.location_name,
      capacity: row.capacity,
      coverImageId: row.cover_image_id,
      coverColour: photoColour(row.cover_colour),
      price: toPrice(row),
      hasPrice: row.has_price,
      ratingAverage: row.rating_average === null ? null : Number(row.rating_average),
      reviewCount: Number(row.review_count),
      isDemo: Boolean(row.is_demo),
      verifiedBadge: Boolean(row.verified_badge),
      priceUnit: row.price_unit,
      priceUnitLabel: row.price_unit_label,
      resourceIds: row.resource_ids ?? [],
    })),
    nextCursor: hasMore && last
      ? { isDemo: last.is_demo, hasPrice: last.has_price, name: last.name, id: last.id, sort, sortNum: String(last.sort_num) }
      : null,
  }
}

/** Why a dated search found nothing (slice 43c, V1): the same search
 *  without the date. The date excludes only venues whose every matching
 *  space is taken that day, so when the dated search is empty, whatever
 *  the undated one finds is exactly what is taken: name it, and offer the
 *  nearest days on which one of its spaces is free. The days come from
 *  next_free_days (0071), because a visitor sees no bookings. */
export interface TakenThatDay {
  /** Up to three of the venues taken that day, by name. */
  names: string[]
  /** More than `names` were taken. */
  more: boolean
  /** The nearest free days after the date asked for, YYYY-MM-DD. */
  freeDays: string[]
}

export async function takenThatDay(query: SearchQuery): Promise<TakenThatDay | null> {
  if (!query.date) return null
  const undated = await search({ ...query, date: undefined, cursor: undefined, sort: 'relevancia', limit: 12 })
  const venues = undated.hits.filter((h) => h.supplierType === 'venue' && !h.isDemo && h.resourceIds.length > 0)
  if (venues.length === 0) return null
  const freeDays = await asVisitor(async (c) => {
    const { rows } = await c.query<{ day: string }>(
      `select to_char(d, 'YYYY-MM-DD') as day from next_free_days($1::uuid[], $2::date + 1, 3) as d`,
      [venues.flatMap((v) => v.resourceIds).slice(0, 50), query.date],
    )
    return rows.map((r) => r.day)
  })
  return { names: venues.slice(0, 3).map((v) => v.name), more: venues.length > 3 || undated.nextCursor !== null, freeDays }
}

/** Zero-result searches are the supplier recruitment list, written by
 *  clients (§48). Recorded so part 09's digest and the gates can read them. */
export async function recordSearch(params: {
  sessionId?: string | null
  query: SearchQuery
  resultCount: number
}): Promise<void> {
  // As the server: since 0081 (slice e11) a visitor writes no event, so
  // nobody can add searches straight to the table.
  await asSystem((c) =>
    c.query(
      `insert into events (name, session_id, props) values ($1, $2, $3)`,
      [
        params.resultCount === 0 ? 'zero_result' : 'search_performed',
        params.sessionId ?? null,
        {
          category_id: params.query.categoryId ?? null,
          location_id: params.query.locationId ?? null,
          capacity: params.query.capacity ?? null,
          date: params.query.date ?? null,
          // What people are willing to spend is recruitment and pricing
          // evidence (slice 42); text, because JSON has no bigint.
          max_price_minor: params.query.maxPriceMinor?.toString() ?? null,
          sort: params.query.sort ?? 'relevancia',
          amenities: params.query.amenities ?? [],
          result_count: params.resultCount,
        },
      ],
    ),
  )
}
