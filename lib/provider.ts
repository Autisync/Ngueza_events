// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Reads through the database pool.
import 'server-only'

import { asSystem, asVisitor } from '@/lib/db'
import type { Price } from '@/lib/money'
import { photoColour } from '@/lib/photo-colour'
import { isUuid } from '@/lib/safe'

/** Public supplier profile (§7, §50). Its own URL, indexable, and showing
 *  credibility that exists on day one — verification, responsiveness and
 *  completeness — because reviews are necessarily empty at launch. */

export interface PublicService {
  id: string
  name: string
  description: string | null
  price: Price
  priceUnit: string
  /** Its label from price_units (0050): "evento", "m²". */
  priceUnitLabel: string
  /** A price per person (price_units.counts_people): its minimum is
   *  minCapacity, said as «mín. 50» beside the price (slice 75). */
  priceCountsPeople: boolean
  /** price_units.sort_order: which unit the headline price leads with
   *  (lib/profile-labels.ts headlinePrice). */
  priceUnitOrder: number
  minCapacity: number | null
  maxCapacity: number | null
  /** Its own category — independent of the provider's, and of every
   *  other service this provider lists (slice 22: a provider is
   *  discoverable through any of them, not only its own category_id). */
  categoryName: string
  /** How it is booked (0053). */
  fulfilmentModel: 'exclusive_slot' | 'capacity_slot' | 'on_request'
  /** Minutes one appointment lasts (0077); null for a free window. */
  durationMinutes: number | null
  /** Where the work happens (0077); null when not stated. */
  servicePlace: 'at_provider' | 'at_client' | 'remote' | null
  /** An appointment offering (0078): capacity_slot with a duration. The
   *  client picks a free start; the database sets the end. */
  appointment: boolean
}

export interface PublicResource {
  id: string
  name: string
  capacity: number | null
  /** Amenity names for this space, in the admin's order (0043). */
  amenities: string[]
}

export interface PublicProvider {
  id: string
  slug: string
  name: string
  description: string | null
  supplierType: 'venue' | 'service'
  /** Its own registered category — still what SEO titles and the
   *  breadcrumb lead with. */
  categoryName: string
  /** For the hero illustration when there are no photos (slice 43). */
  categorySlug: string
  /** Its icon key, or its nearest ancestor's (slice 52). */
  categoryIcon: string | null
  /** Ids, for the quote request a service profile offers (slice 75). */
  categoryId: string
  locationId: string
  /** Every category this provider is actually discoverable under:
   *  categoryName plus each active service's own category, deduplicated,
   *  categoryName first (slice 22). What search and quote-request
   *  matching both key on now — see lib/search.ts and migration 0028. */
  categoryNames: string[]
  locationPath: string[]
  /** Null unless address_visibility lets a visitor see it (0051). */
  addressLine: string | null
  lat: number | null
  lng: number | null
  addressVisibility: 'public' | 'after_booking' | 'area_only'
  /** Areas served besides its own location (0051), by name. */
  serviceAreas: string[]
  phone: string | null
  whatsapp: string | null
  website: string | null
  yearsActiveDeclared: number | null
  verifiedAt: string | null
  /** An example profile (0041): labelled, never bookable, never "verificado". */
  isDemo: boolean
  /** Cover first, then sort_order — lib/media.ts's coverImageUrl() turns
   *  an externalId into a real, resized photo URL when media is
   *  configured, null otherwise (never throws). dominantColour is painted
   *  behind each one while it loads (slice 79, 0076). */
  photos: { externalId: string; altText: string | null; dominantColour: string | null }[]
  resources: PublicResource[]
  services: PublicService[]
  reviewCount: number
  ratingAverage: number | null
}

function toPrice(row: {
  price_mode: Price['mode']
  price_minor: string | null
  price_max_minor: string | null
}): Price {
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

export async function getProvider(slug: string): Promise<PublicProvider | null> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<Record<string, never> & any>(
      // Display columns only: anon has column-level SELECT on exactly
      // these (0031), so `p.*` would be refused — and should be, since it
      // included the owner's email and the rejection reason.
      `select p.id, p.slug, p.name, p.description, p.supplier_type, p.category_id,
              p.location_id, a.address_line, a.lat, a.lng, p.phone, p.whatsapp,
              p.address_visibility,
              p.website, p.years_active_declared, p.verified_at, p.is_demo, p.verified_badge,
              cat.name as category_name, cat.slug as category_slug,
              category_icon(cat.id) as category_icon,
              (select array_agg(l.name order by depth desc)
                 from (
                   with recursive up as (
                     select id, parent_id, name, 0 as depth from locations where id = p.location_id
                     union all
                     select l.id, l.parent_id, l.name, up.depth + 1
                       from locations l join up on l.id = up.parent_id
                   )
                   select name, depth from up
                 ) l) as location_path,
              -- Only reviews tied to a completed booking count towards the
              -- public score. Unverified ones are still listed, but cannot
              -- move the number anyone compares suppliers by.
              (select count(*) from reviews rv
                where rv.provider_id = p.id and rv.status = 'published' and rv.is_verified)::int as review_count,
              (select round(avg(rv.rating_overall), 1) from reviews rv
                where rv.provider_id = p.id and rv.status = 'published' and rv.is_verified) as rating_average,
              coalesce((select array_agg(l.name order by l.name)
                          from provider_service_areas sa join locations l on l.id = sa.location_id
                         where sa.provider_id = p.id), '{}') as service_areas
         from providers p
         join categories cat on cat.id = p.category_id
         -- The street, only when its address_visibility lets a visitor see
         -- it (0051); null columns otherwise.
         left join lateral provider_address(p.id) a on true
        where p.slug = $1`,
      [slug],
    )
    const p = rows[0]
    // RLS already hides unpublished and unverified suppliers from visitors,
    // so an empty result here is a genuine 404 and not an authorisation leak.
    if (!p) return null

    const resources = await c.query<PublicResource>(
      `select r.id, r.name, r.capacity,
              coalesce((select array_agg(a.name order by a.sort_order, a.name)
                          from resource_amenities ra join amenities a on a.id = ra.amenity_id
                         where ra.resource_id = r.id and a.is_active), '{}') as amenities
         from resources r
        where r.provider_id = $1 and r.is_active order by r.sort_order, r.name`,
      [p.id],
    )
    const services = await c.query<any>(
      `select sv.id, sv.name, sv.description, sv.price_mode, sv.price_minor, sv.price_max_minor,
              sv.price_unit, pu.label as price_unit_label, pu.counts_people as price_counts_people,
              pu.sort_order as unit_sort_order,
              sv.min_capacity, sv.max_capacity, cat.name as category_name,
              sv.fulfilment_model, sv.duration_minutes, sv.service_place
         from services sv join categories cat on cat.id = sv.category_id
         join price_units pu on pu.slug = sv.price_unit
        where sv.provider_id = $1 and sv.is_active
        order by (sv.price_mode <> 'on_request') desc, sv.price_minor asc nulls last`,
      [p.id],
    )
    const categoryNames = [
      p.category_name as string,
      ...services.rows.map((s) => s.category_name as string),
    ].filter((name, i, all) => all.indexOf(name) === i)
    const photos = await c.query<{ external_id: string; alt_text: string | null; dominant_colour: string | null }>(
      `select external_id, alt_text, dominant_colour from media
        where provider_id = $1 and kind = 'image'
        order by is_cover desc, sort_order, created_at`,
      [p.id],
    )

    return {
      id: p.id,
      slug: p.slug,
      name: p.name,
      description: p.description,
      supplierType: p.supplier_type,
      categoryName: p.category_name,
      categorySlug: p.category_slug,
      categoryIcon: p.category_icon,
      categoryId: p.category_id,
      locationId: p.location_id,
      categoryNames,
      locationPath: (p.location_path ?? []) as string[],
      addressLine: p.address_line,
      addressVisibility: p.address_visibility,
      serviceAreas: p.service_areas,
      lat: p.lat === null ? null : Number(p.lat),
      lng: p.lng === null ? null : Number(p.lng),
      phone: p.phone,
      whatsapp: p.whatsapp,
      website: p.website,
      yearsActiveDeclared: p.years_active_declared,
      // Nobody verified a fictional business: an example never shows the
      // seal. Nor does a parceiro missing a required paper (0068).
      verifiedAt: p.verified_at && p.verified_badge && !p.is_demo ? new Date(p.verified_at).toISOString() : null,
      isDemo: Boolean(p.is_demo),
      photos: photos.rows.map((m) => ({
        externalId: m.external_id, altText: m.alt_text, dominantColour: photoColour(m.dominant_colour),
      })),
      resources: resources.rows,
      services: services.rows.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        price: toPrice(s),
        priceUnit: s.price_unit,
        priceUnitLabel: s.price_unit_label,
        priceCountsPeople: Boolean(s.price_counts_people),
        priceUnitOrder: s.unit_sort_order as number,  // int4: pg returns a number
        minCapacity: s.min_capacity,
        maxCapacity: s.max_capacity,
        categoryName: s.category_name,
        fulfilmentModel: s.fulfilment_model,
        durationMinutes: s.duration_minutes,
        servicePlace: s.service_place,
        appointment: s.fulfilment_model === 'capacity_slot' && s.duration_minutes !== null,
      })),
      reviewCount: p.review_count,
      ratingAverage: p.rating_average === null ? null : Number(p.rating_average),
    }
  })
}

export interface PlanningContext {
  categorySlug: string
  supplierType: 'venue' | 'service'
}

/** What lib/event-tips.ts needs to pick the right tips — nothing this
 *  provider's own public page doesn't already show, by id rather than
 *  slug since a booking or a quote offer carries the id, not the slug. */
export async function planningContext(providerId: string): Promise<PlanningContext | null> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ category_slug: string; supplier_type: 'venue' | 'service' }>(
      `select cat.slug as category_slug, p.supplier_type
         from providers p join categories cat on cat.id = p.category_id
        where p.id = $1`,
      [providerId],
    )
    return rows[0] ? { categorySlug: rows[0].category_slug, supplierType: rows[0].supplier_type } : null
  })
}

/** The next N days for each bookable space, for the profile calendar (§9).
 *
 *  Days are Luanda days. Both the start date and each day's bounds used to
 *  come from the server's clock and the database session's time zone
 *  (UTC), so between 00:00 and 01:00 in Luanda the calendar showed
 *  yesterday, and each day's window was an hour off from /procurar's. */
export async function availability(
  providerId: string,
  fromDate: string,
  days: number,
): Promise<Array<{ resourceId: string; date: string; free: boolean }>> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ resource_id: string; date: string; free: boolean }>(
      `select r.id as resource_id,
              to_char(d.day, 'YYYY-MM-DD') as date,
              resource_is_free(
                r.id,
                (d.day::timestamp at time zone 'Africa/Luanda'),
                ((d.day + 1)::timestamp at time zone 'Africa/Luanda') - interval '1 second'
              ) as free
         from resources r
         cross join generate_series($2::date, $2::date + ($3::int - 1), interval '1 day') as g(day_ts)
         cross join lateral (select g.day_ts::date as day) d
        where r.provider_id = $1 and r.is_active
        order by r.sort_order, r.name, d.day`,
      [providerId, fromDate, days],
    )
    return rows.map((r) => ({ resourceId: r.resource_id, date: r.date, free: r.free }))
  })
}

/** The nearest free whole days after `afterDate` (YYYY-MM-DD) for these
 *  spaces, at most `limit` (slice 75: the profile offers them when the
 *  picked day is taken). From next_free_days (0071), because a visitor
 *  sees no bookings: days only, public venues only. */
export async function nextFreeDays(resourceIds: string[], afterDate: string, limit = 3): Promise<string[]> {
  if (resourceIds.length === 0) return []
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ day: string }>(
      `select to_char(d, 'YYYY-MM-DD') as day from next_free_days($1::uuid[], $2::date + 1, $3) as d`,
      [resourceIds, afterDate, limit],
    )
    return rows.map((r) => r.day)
  })
}

/** What the trust block may say about how a parceiro works (slice 75,
 *  0073). Each number is null below 3 cases: the database applies the
 *  sample rule, so no page can show a weak number. Null altogether for a
 *  parceiro a visitor cannot see. Through a SECURITY DEFINER function,
 *  because as anon RLS hides every booking and a count would read zero. */
export interface TrustFacts {
  completedBookings: number | null
  /** Median hours to answer a request, whole hours rounded up. */
  responseHours: number | null
}

export async function trustFacts(providerId: string): Promise<TrustFacts | null> {
  if (!isUuid(providerId)) return null
  try {
    return await asVisitor(async (c) => {
      const { rows } = await c.query<{ completed_bookings: number | null; response_hours: number | null }>(
        `select completed_bookings, response_hours from provider_trust_facts($1)`, [providerId])
      const r = rows[0]
      return r ? { completedBookings: r.completed_bookings, responseHours: r.response_hours } : null
    })
  } catch (error) {
    // A build that reaches a database without 0073 (42883,
    // undefined_function) shows no facts rather than failing the page.
    if ((error as { code?: string }).code === '42883') return null
    throw error
  }
}

/** Feeds the phase-two gate for comparison: "more than 25% of sessions
 *  view three or more suppliers in one category". Unanswerable without a
 *  session id, and impossible to backfill. */
export async function recordProviderView(
  providerId: string,
  sessionId?: string | null,
): Promise<void> {
  // As the server: since 0081 (slice e11) a visitor writes no event.
  await asSystem((c) =>
    c.query(`insert into events (name, session_id, provider_id) values ($1, $2, $3)`, [
      'provider_viewed',
      sessionId ?? null,
      providerId,
    ]),
  )
}

/** A published, verified supplier's contact numbers, or null when the
 *  supplier is not public. RLS (providers_public_read) does the "is it
 *  public" part, so an unpublished id reads as no row. */
export async function publicContact(
  providerId: string,
): Promise<{ phone: string | null; whatsapp: string | null } | null> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ phone: string | null; whatsapp: string | null }>(
      `select phone, whatsapp from providers where id = $1`,
      [providerId],
    )
    return rows[0] ?? null
  })
}

/** Contact reveals are the §32 leakage numerator. In v1 contacts stay
 *  visible — hiding them during the cold start kills adoption — but every
 *  reveal is counted, because that ratio decides whether the transaction
 *  layer is worth building at all. */
export async function recordContactReveal(
  providerId: string,
  channel: 'phone' | 'whatsapp',
  sessionId?: string | null,
): Promise<void> {
  // As the server, after the route checked origin and rate: since 0081
  // (slice e11) a visitor writes no event, so the numerator cannot be
  // inflated straight through the table.
  await asSystem((c) =>
    c.query(`insert into events (name, session_id, provider_id) values ($1, $2, $3)`, [
      channel === 'phone' ? 'phone_revealed' : 'whatsapp_clicked',
      sessionId ?? null,
      providerId,
    ]),
  )
}
