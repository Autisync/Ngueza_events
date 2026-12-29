// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Reads through the database pool.
import 'server-only'

import { asSystem, asVisitor } from '@/lib/db'
import type { Price } from '@/lib/money'
import { photoColour } from '@/lib/photo-colour'
import { isUuid } from '@/lib/safe'
import { takenNames } from '@/lib/search-copy'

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
  /** Only listings that show «Verificado» (every required paper accepted,
   *  0068): the «Verificados» chip on /procurar (slice 78). Every result
   *  is verification_status = 'verified' already; this is the badge. */
  verifiedOnly?: boolean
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
  /** The same spaces with their names and capacities, in the venue's own
   *  order, and each one's answer for the date asked (slice 78). */
  spaces: SearchSpace[]
  /** With a date, for a venue: whether any of its matching spaces is free
   *  that day, resource_is_free's answer (0014). A dated search lists only
   *  venues for which this is true. Null without a date, and for a service
   *  (whose availability is confirmed by request). */
  freeOnDate: boolean | null
}

/** One space of a venue, as a search result shows it (slice 78). */
export interface SearchSpace {
  id: string
  name: string
  capacity: number | null
  /** resource_is_free for the whole day asked (0014, SECURITY DEFINER: a
   *  visitor sees no bookings, so nothing else can answer). Null without a
   *  date. */
  free: boolean | null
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
  spaces: { id: string; name: string; capacity: number | null; free: boolean | null }[] | null
  free_on_date: boolean | null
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

/**
 * The search as one SQL statement and its values, so takenThatDay can wrap
 * the same statement instead of running it as a second query (slice 78:
 * at most one extra query per search).
 */
function searchStatement(query: SearchQuery): { text: string; values: unknown[]; limit: number; sort: SearchSort } {
  const limit = Math.min(query.limit ?? 12, 48)

  // A whole day in Africa/Luanda (UTC+1). A venue booked for an evening
  // wedding is unavailable for that date, not merely for those hours.
  const dayStart = query.date ? `${query.date}T00:00:00+01:00` : null
  const dayEnd = query.date ? `${query.date}T23:59:59+01:00` : null

  const sort: SearchSort = query.sort ?? 'relevancia'
  // A cursor made for a different sort would land mid-list in the wrong
  // order; start from the top instead.
  const cursor = query.cursor && (query.cursor.sort ?? 'relevancia') === sort ? query.cursor : undefined

  const text = `
      with base as (
        select
          p.id, p.slug, p.name, p.description, p.supplier_type, p.is_demo, p.verified_badge,
          p.category_id,
          cat.name  as category_name,
          cat.slug  as category_slug,
          loc.name  as location_name,
          r.id      as resource_id,
          r.name    as resource_name,
          r.sort_order as resource_sort,
          r.capacity,
          -- The cover, the other categories and the rating are read for
          -- the page's rows only, in the last select (slice 78): reading
          -- them here cost a subquery per space of every candidate,
          -- including the ones the date then leaves out.
          s.price_mode, s.price_minor, s.price_max_minor, s.price_unit,
          -- Availability, via resource_is_free (0014), one answer per
          -- space for the whole day asked (slice 78: the card lists each
          -- space as «Livre» or «Ocupado»).
          --
          -- This MUST NOT be an inline subquery over bookings: RLS hides
          -- every booking from an anonymous visitor, so the check would
          -- silently pass for occupied dates and the search would promise
          -- venues that are already taken. The function is SECURITY
          -- DEFINER and returns only a boolean.
          --
          -- Null without a date and for a service; false for a venue with
          -- no space, which has no day to be free on.
          case
            when $5::timestamptz is null or p.supplier_type <> 'venue' then null
            when r.id is null then false
            else resource_is_free(r.id, $5::timestamptz, $6::timestamptz)
          end as space_free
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
          -- Slice 78: the «Verificados» chip, the badge itself (0068).
          and (not $18::boolean or p.verified_badge)
      ),
      candidate as (
        -- Every space of a provider that passed the filters, after WHERE:
        -- the ids for the nearest free days (slice 43c), the spaces with
        -- their answers for the card (slice 78), and whether any of them
        -- is free that day.
        select base.*,
          array_remove(array_agg(resource_id) over w, null) as resource_ids,
          array_agg(jsonb_build_object('id', resource_id, 'name', resource_name,
                                       'capacity', capacity, 'free', space_free))
            filter (where resource_id is not null) over w as spaces,
          bool_or(space_free) over w as free_on_date
        from base
        window w as (partition by id order by resource_sort, resource_name, resource_id
                     rows between unbounded preceding and unbounded following)
      ),
      ranked as (
        -- The capacity a card shows is its largest matching space that is
        -- free on the date, or its largest one without a date.
        select distinct on (id)
          id, slug, name, description, supplier_type, category_id, category_name, category_slug,
          location_name, capacity, is_demo, verified_badge, price_mode, price_minor, price_max_minor,
          price_unit, resource_ids, spaces, free_on_date,
          (price_mode is not null and price_mode <> 'on_request') as has_price
        from candidate
        -- With a date, a venue is listed only when one of its matching
        -- spaces is free that whole day; a service is listed, its
        -- availability being confirmed by request.
        where $5::timestamptz is null or supplier_type <> 'venue' or free_on_date
        order by id, space_free desc nulls last, capacity desc nulls last
      ),
      keyed as (
        -- One key shape for every sort, all ascending (slice 42):
        -- (is_demo, grp, sort_num, name, id). A tuple comparison against a
        -- mixed ASC/DESC order silently repeats and skips rows, so "desc"
        -- sorts are negated rather than reversed.
        --
        -- The rating is read here only when it is the sort (a CASE branch
        -- not taken runs no subquery); the page's rows read it again for
        -- the card, below. Same expression, so the cursor's key holds.
        select *,
          case when $12 = 'avaliacao' then false else not has_price end as grp,
          case $12
            when 'preco'     then coalesce(price_minor, 0)::numeric
            when 'avaliacao' then -(coalesce((select round(avg(rv.rating_overall), 1) from reviews rv
                                               where rv.provider_id = ranked.id and rv.status = 'published'
                                                 and rv.is_verified), 0) * 100000
                                    + (select count(*) from reviews rv
                                        where rv.provider_id = ranked.id and rv.status = 'published'
                                          and rv.is_verified))
            else 0
          end as sort_num
        from ranked
      )
      -- The icon, the cover and its colour (slice 79), the other categories
      -- and the rating are resolved for the page only, never per candidate:
      -- with a LIMIT, Postgres evaluates these subqueries after the sort.
      select keyed.id, keyed.slug, keyed.name, keyed.description, keyed.supplier_type, keyed.category_name,
             keyed.category_slug, keyed.location_name, keyed.capacity,
             keyed.is_demo, keyed.verified_badge, keyed.price_mode, keyed.price_minor,
             keyed.price_max_minor, keyed.price_unit,
             (select m.external_id from media m
               where m.provider_id = keyed.id and m.is_cover limit 1) as cover_image_id,
             (select m.dominant_colour from media m
               where m.provider_id = keyed.id and m.is_cover limit 1) as cover_colour,
             (select array_agg(cat2.name) from services sv2
                join categories cat2 on cat2.id = sv2.category_id
               where sv2.provider_id = keyed.id and sv2.is_active) as extra_category_names,
             (select round(avg(rv.rating_overall), 1) from reviews rv
               where rv.provider_id = keyed.id and rv.status = 'published' and rv.is_verified) as rating_average,
             (select count(*) from reviews rv
               where rv.provider_id = keyed.id and rv.status = 'published' and rv.is_verified)::int as review_count,
             keyed.resource_ids, to_jsonb(coalesce(keyed.spaces, '{}'::jsonb[])) as spaces, keyed.free_on_date,
             keyed.has_price, keyed.grp, keyed.sort_num,
             category_icon(keyed.category_id) as category_icon,
             (select pu.label from price_units pu where pu.slug = keyed.price_unit) as price_unit_label
        from keyed
       -- Real suppliers always before examples (0041): is_demo leads.
       where ($7::boolean is null
              or (is_demo, grp, sort_num, name, id) > ($11::boolean, $7::boolean, $13::numeric, $8::text, $9::uuid))
       order by is_demo asc, grp asc, sort_num asc, name asc, id asc
       limit $10
      `

  const values = [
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
    query.verifiedOnly ?? false,
  ]
  return { text, values, limit, sort }
}

function toHit(row: Row): SearchHit {
  return {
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
    spaces: (row.spaces ?? []).map((sp) => ({
      id: sp.id, name: sp.name, capacity: sp.capacity ?? null, free: sp.free ?? null,
    })),
    freeOnDate: row.free_on_date ?? null,
  }
}

export async function search(query: SearchQuery): Promise<SearchResult> {
  const { text, values, limit, sort } = searchStatement(query)
  const rows = await asVisitor(async (c) => (await c.query<Row>(text, values)).rows)

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]

  return {
    hits: page.map(toHit),
    nextCursor: hasMore && last
      ? { isDemo: last.is_demo, hasPrice: last.has_price, name: last.name, id: last.id, sort, sortNum: String(last.sort_num) }
      : null,
  }
}

/** Why a dated search found nothing (slice 43c, V1): the same search
 *  without the date. The date excludes only venues whose every matching
 *  space is taken that day, so when the dated search is empty, whatever
 *  the undated one finds is exactly what is taken: name it, and offer the
 *  nearest days on which one of its spaces is free.
 *
 *  The days come from nearest_free_days (0083, slice 78): at most 3, after
 *  the date and within 60 days of it, because a visitor sees no bookings.
 *  The undated search and the days are one statement, so an empty dated
 *  search costs one extra query, not two. */
export interface TakenThatDay {
  /** Up to three of the venues taken that day, by name. */
  names: string[]
  /** More than `names` were taken. */
  more: boolean
  /** Up to 3 free days after the date asked, within 60 days, YYYY-MM-DD. */
  freeDays: string[]
}

/** How many undated hits the empty state looks at for names and spaces. */
const TAKEN_LOOKUP = 12

export async function takenThatDay(query: SearchQuery): Promise<TakenThatDay | null> {
  if (!query.date) return null
  const undated = searchStatement({ ...query, date: undefined, cursor: undefined, sort: 'relevancia', limit: TAKEN_LOOKUP })
  const day = undated.values.length + 1
  const rows = await asVisitor(async (c) => (await c.query<Row & { free_days: string[] }>(
    `with hits as (${undated.text})
     select hits.*,
            -- One answer for the whole page, not per row: the spaces of the
            -- real venues found, in search order (the function reads the
            -- first 50).
            (select coalesce(array_agg(to_char(d, 'YYYY-MM-DD') order by d), '{}')
               from nearest_free_days(
                      array(select u.rid
                              from hits h
                              cross join lateral unnest(h.resource_ids) with ordinality as u(rid, n)
                             where h.supplier_type = 'venue' and not h.is_demo
                             order by h.is_demo, h.grp, h.sort_num, h.name, h.id, u.n),
                      $${day}::date) as d) as free_days
       from hits
      order by hits.is_demo, hits.grp, hits.sort_num, hits.name, hits.id`,
    [...undated.values, query.date],
  )).rows)

  const named = takenNames(rows.map(toHit), TAKEN_LOOKUP)
  if (!named) return null
  return { ...named, freeDays: rows[0]?.free_days ?? [] }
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
          verified_only: params.query.verifiedOnly ?? false,
          result_count: params.resultCount,
        },
      ],
    ),
  )
}
