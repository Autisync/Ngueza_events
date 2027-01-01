// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Reads through the database pool.
import 'server-only'

import type { PoolClient } from 'pg'
import { asVisitor } from '@/lib/db'
import {
  categoriesWithSupply, footerCategories, railCategories, searchPicker, suppliedVerticals,
  type CategoryOption, type Vertical,
} from '@/lib/categories'
import { search, type SearchHit } from '@/lib/search'
import { photoColour } from '@/lib/photo-colour'
import { CROWD, type CrowdCategory } from '@/lib/home-crowd'

/**
 * What the home page and the site footer show (slice 76, plan
 * spec/ux/visitors.md §4.1, §4.2). Everything here is read as the visitor
 * role, so RLS decides what counts: a listing a visitor cannot open never
 * makes a category, a zone or a rail appear.
 *
 * Nothing names a vertical, a category or a zone: they are rows, and they
 * appear here only once something can be found under them.
 */

/** A category tile in the home page's rail: the picker's own rows. */
export interface RailCategory extends CategoryOption {
  /** A real verified parceiro's cover photo for this category, if any. */
  coverImageId: string | null
  /** That cover's dominant colour, painted while it loads (slice 79). */
  coverColour: string | null
}

export interface Zone { id: string; name: string }

export interface HomeCatalogue {
  /** The search card's «O quê»: exactly what /procurar offers (slice 43c). */
  picker: ReturnType<typeof searchPicker>
  /** The vertical pills above the search card; empty with only one vertical. */
  verticals: Vertical[]
  /** The categories rail: the picker's categories, at most RAIL_CATEGORIES. */
  rail: RailCategory[]
  /** The open categories the hero's crowd stands for (slice 85). */
  crowd: CrowdCategory[]
  /** The search card's «Onde». */
  municipalities: Zone[]
  /** How many hours a parceiro has to answer a request: the database's own
   *  booking_hold_window('requested') (0006), which the expiry uses, so the
   *  promise on the page moves with it. Null if not a whole number of hours. */
  answerHours: number | null
}

async function requestHours(c: PoolClient): Promise<number | null> {
  const hold = await c.query<{ hours: string | null }>(
    `select (extract(epoch from booking_hold_window('requested')) / 3600)::text as hours`,
  )
  const hours = Number(hold.rows[0]?.hours ?? NaN)
  return Number.isInteger(hours) && hours > 0 ? hours : null
}

/** The same hours alone, for /ajuda. */
export async function answerHours(): Promise<number | null> {
  return asVisitor((c) => requestHours(c))
}

export const RAIL_CATEGORIES = 12

/** How many cards a parceiro rail holds. Which rail shows, and how few
 *  cards hide the Saturday one, is lib/home-rail.ts. */
export const RAIL_CARDS = 8

/** Below this, no count is shown at all (plan §2.2: no weak numbers). */
export const VERIFIED_COUNT_FLOOR = 50

export async function homeCatalogue(): Promise<HomeCatalogue> {
  return asVisitor(async (c) => {
    const withSupply = await categoriesWithSupply(c)
    const picker = searchPicker(withSupply)
    const verticals = suppliedVerticals(withSupply)
    const tiles = railCategories(picker.options, RAIL_CATEGORIES)

    // One photo per tile, straight from a real verified parceiro's own
    // cover (slice 24), never a file in the repository: a category shows a
    // photo only once real supply backs it. RLS (media_public_read) scopes
    // this to listings a visitor may open.
    const ids = tiles.map((t) => t.id)
    const photos = ids.length
      ? await c.query<{ category_id: string; cover_image_id: string; cover_colour: string | null }>(
          `select distinct on (p.category_id) p.category_id, m.external_id as cover_image_id,
                  m.dominant_colour as cover_colour
             from providers p
             join media m on m.provider_id = p.id and m.is_cover
            where p.is_published and p.verification_status = 'verified'
              and p.category_id = any($1::uuid[])
            order by p.category_id, p.created_at desc`,
          [ids],
        )
      : { rows: [] as { category_id: string; cover_image_id: string; cover_colour: string | null }[] }
    const photo = new Map(photos.rows.map((r) => [r.category_id, r]))

    // Who the crowd in the hero stands for (slice 85): open categories only.
    const crowd = await c.query<CrowdCategory>(
      `select id, slug, name from categories where is_active and slug = any($1::text[])`,
      [CROWD.map((p) => p.slug)],
    )

    const municipalities = await c.query<Zone>(
      `select id, name from locations where is_active and level = 'municipality' order by name`,
    )
    const hours = await requestHours(c)
    return {
      picker,
      verticals: verticals.length >= 2 ? verticals : [],
      rail: tiles.map((t) => ({
        ...t,
        coverImageId: photo.get(t.id)?.cover_image_id ?? null,
        coverColour: photoColour(photo.get(t.id)?.cover_colour),
      })),
      crowd: crowd.rows,
      municipalities: municipalities.rows,
      answerHours: hours,
    }
  })
}

/**
 * «Com datas livres neste sábado» (plan §4.2 item 4): real venues with a
 * photo that the database says are free on `day`. The answer is
 * resource_is_free's (0014, SECURITY DEFINER, a boolean per space), read
 * inside search(); a visitor sees no booking rows, so nothing here could
 * compute it. Keyset-limited like every list: the first RAIL_CARDS in
 * search order, no OFFSET.
 */
export async function freeVenuesOn(day: string): Promise<SearchHit[]> {
  const { hits } = await search({
    date: day, supplierType: 'venue', withPhoto: true, realOnly: true, limit: RAIL_CARDS,
  })
  return hits
}

/** Parceiros with a photo, for the home rail when the Saturday one is hidden. */
export async function parceirosWithPhotos(): Promise<SearchHit[]> {
  const { hits } = await search({ withPhoto: true, limit: RAIL_CARDS })
  return hits
}

/**
 * How many listings a visitor can open that show «Verificado» (every
 * required paper accepted, 0068). Null below VERIFIED_COUNT_FLOOR, so the
 * page never shows a weak number.
 */
export async function verifiedCount(): Promise<number | null> {
  const n = await asVisitor(async (c) =>
    Number((await c.query<{ n: string }>(`select count(*)::text as n from providers where verified_badge`)).rows[0]?.n ?? 0))
  return n >= VERIFIED_COUNT_FLOOR ? n : null
}

export interface FooterLink { href: string; label: string }

export interface FooterLinks {
  categories: FooterLink[]
  zones: FooterLink[]
}

export const FOOTER_LINKS = 5

/**
 * The footer's «Categorias» and «Zonas» (plan §4.1): rows with supply.
 * Categories: the verticals once there are two, otherwise the one
 * vertical's categories, in category order (the picker's and the rail's
 * order, which administrators set; supply only decides whether a row
 * appears). Zones: municipalities where a listing a visitor can open is
 * located, the most supplied first, because zones have no order of their
 * own beyond the alphabet. They link to /procurar until the category and
 * zone pages exist (V6).
 */
export async function footerLinks(): Promise<FooterLinks> {
  return asVisitor(async (c) => {
    const withSupply = await categoriesWithSupply(c)
    const zones = await c.query<Zone & { n: number }>(
      `select l.id, l.name, z.n
         from locations l
         cross join lateral (
           select count(*)::int as n from providers p
            where p.is_published and p.location_id in (select id from location_descendants(l.id))
         ) z
        where l.is_active and l.level = 'municipality' and z.n > 0
        order by z.n desc, l.name, l.id
        limit $1`,
      [FOOTER_LINKS],
    )
    return {
      categories: footerCategories(withSupply, FOOTER_LINKS).map((cat) => ({
        href: `/procurar?categoria=${encodeURIComponent(cat.slug)}`, label: cat.name,
      })),
      zones: zones.rows.map((z) => ({ href: `/procurar?zona=${z.id}`, label: z.name })),
    }
  })
}
