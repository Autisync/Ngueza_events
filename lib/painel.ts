// Server-only. Reads through the database pool as the signed-in supplier.
import 'server-only'

import { assignableCategories, type CategoryOption } from '@/lib/categories'
import type { AddressVisibility } from '@/lib/onboarding'

import { cache } from 'react'
import { asUser, asVisitor } from '@/lib/db'
import type { Price } from '@/lib/money'
import type { ServicePlace } from '@/lib/schedule-input'

export interface OwnedProvider {
  id: string
  slug: string
  name: string
  supplierType: 'venue' | 'service'
  /** Clients at once, set by an administrator (0047, slice 56). */
  concurrencyLimit: number
  verificationStatus: 'unverified' | 'pending' | 'verified' | 'rejected' | 'suspended'
  isPublished: boolean
  /** Every required document accepted and unexpired; derived by the database (0068). */
  documentsComplete: boolean
  /** Verified before 0068 without every paper: keeps «Verificado» for now. */
  documentsGrace: boolean
  rejectionReason: string | null
  categoryId: string
  locationId: string
  description: string | null
  addressLine: string | null
  /** Who sees the street (0051). */
  addressVisibility: AddressVisibility
  /** Areas served besides locationId (0051). */
  serviceAreaIds: string[]
  phone: string | null
  whatsapp: string | null
  website: string | null
  yearsActiveDeclared: number | null
  serviceCount: number
  /** Active time-slot (capacity_slot) offerings: those opening hours shape (slice 59a). */
  timeSlotServiceCount: number
  resourceCount: number
  documentCount: number
}

export async function ownedProviders(ownerId: string): Promise<OwnedProvider[]> {
  return asUser(ownerId, async (c) => {
    // "Mine" is owned_provider_ids() (0057): a signed-in user cannot read
    // providers.owner_id (0058), and providers_public_read alone would
    // return every published supplier too. Not `where owns_provider(p.id)`,
    // which calls a function for every published supplier.
    const { rows } = await c.query<any>(
      // Named columns: the street is read through provider_address() (0051),
      // the rejection reason through provider_private() (0057) and the
      // document flags through provider_document_flags() (0068); none is
      // readable as a column.
      `select p.id, p.slug, p.name, p.supplier_type, p.concurrency_limit, p.verification_status, p.is_published,
              df.documents_complete, df.documents_grace,
              (select pv.rejection_reason from provider_private(p.id) pv) as rejection_reason,
              p.category_id, p.location_id, p.description,
              p.phone, p.whatsapp, p.website, p.years_active_declared, p.address_visibility,
              (select a.address_line from provider_address(p.id) a) as address_line,
              (select coalesce(array_agg(sa.location_id), '{}') from provider_service_areas sa
                where sa.provider_id = p.id) as service_area_ids,
              (select count(*) from services s where s.provider_id = p.id and s.is_active)::int  as service_count,
              (select count(*) from services s where s.provider_id = p.id and s.is_active
                  and s.fulfilment_model = 'capacity_slot')::int as time_slot_service_count,
              (select count(*) from resources r where r.provider_id = p.id and r.is_active)::int as resource_count,
              (select count(*) from provider_documents d where d.provider_id = p.id)::int        as document_count
         from providers p
         left join lateral provider_document_flags(p.id) df on true
        where p.id in (select owned_provider_ids())
        order by p.created_at`,
    )
    return rows.map(toOwned)
  })
}

/**
 * Whether this person owns this supplier. Upload routes ask before signing
 * a URL: RLS would refuse the write anyway; this turns that into a clean
 * 403. owns_provider() rather than providers.owner_id, which a signed-in
 * user cannot read (0058).
 */
export async function ownsProvider(userId: string, providerId: string): Promise<boolean> {
  return asUser(userId, async (c) => {
    const { rows } = await c.query<{ owns: boolean }>(`select owns_provider($1) as owns`, [providerId])
    return rows[0]?.owns === true
  })
}

// Memoised per request: the supplier layout (slice 50) and the page both ask.
export const ownedProvider = cache(async function ownedProvider(ownerId: string, providerId: string): Promise<OwnedProvider | null> {
  const all = await ownedProviders(ownerId)
  return all.find((p) => p.id === providerId) ?? null
})

function toOwned(p: any): OwnedProvider {
  return {
    id: p.id, slug: p.slug, name: p.name, supplierType: p.supplier_type,
    concurrencyLimit: p.concurrency_limit,
    verificationStatus: p.verification_status, isPublished: p.is_published,
    documentsComplete: p.documents_complete, documentsGrace: p.documents_grace,
    rejectionReason: p.rejection_reason, categoryId: p.category_id,
    locationId: p.location_id, description: p.description,
    addressLine: p.address_line, addressVisibility: p.address_visibility,
    serviceAreaIds: p.service_area_ids, phone: p.phone, whatsapp: p.whatsapp,
    website: p.website, yearsActiveDeclared: p.years_active_declared,
    serviceCount: p.service_count, timeSlotServiceCount: p.time_slot_service_count,
    resourceCount: p.resource_count,
    documentCount: p.document_count,
  }
}

export interface OwnedService {
  id: string; name: string; price: Price; priceUnit: string
  /** Its label from price_units (0050). */
  priceUnitLabel: string
  /** How a booking of it behaves (0053); set by an administrator. */
  fulfilmentModel: 'exclusive_slot' | 'capacity_slot' | 'on_request'
  /** capacity_slot: bookings at once, or null for the business's own limit. */
  concurrencyLimit: number | null
  minCapacity: number | null; maxCapacity: number | null
  description: string | null
  categoryId: string
  /** Appointment terms (slice 59a, 0077); read for capacity_slot offerings. */
  durationMinutes: number | null
  bufferMinutes: number
  noticeMinutes: number
  slotStepMinutes: number
  servicePlace: ServicePlace | null
}

export async function ownedServices(ownerId: string, providerId: string): Promise<OwnedService[]> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<any>(
      `select s.id, s.name, s.description, s.category_id, s.price_mode, s.price_minor, s.price_max_minor,
              s.price_unit, pu.label as price_unit_label, s.min_capacity, s.max_capacity,
              s.fulfilment_model, s.concurrency_limit,
              s.duration_minutes, s.buffer_minutes, s.notice_minutes, s.slot_step_minutes, s.service_place
         from services s join price_units pu on pu.slug = s.price_unit
        where s.provider_id = $1 and s.is_active
        order by (s.price_mode <> 'on_request') desc, s.price_minor asc nulls last`,
      [providerId],
    )
    return rows.map((s) => ({
      id: s.id, name: s.name, priceUnit: s.price_unit, priceUnitLabel: s.price_unit_label,
      fulfilmentModel: s.fulfilment_model, concurrencyLimit: s.concurrency_limit,
      minCapacity: s.min_capacity, maxCapacity: s.max_capacity,
      description: s.description, categoryId: s.category_id,
      durationMinutes: s.duration_minutes, bufferMinutes: s.buffer_minutes,
      noticeMinutes: s.notice_minutes, slotStepMinutes: s.slot_step_minutes, servicePlace: s.service_place,
      price:
        s.price_mode === 'on_request'
          ? { mode: 'on_request' as const }
          : s.price_mode === 'range'
            ? { mode: 'range' as const, minor: BigInt(s.price_minor), maxMinor: BigInt(s.price_max_minor) }
            : { mode: s.price_mode as 'exact' | 'from', minor: BigInt(s.price_minor) },
    }))
  })
}

export async function ownedResources(ownerId: string, providerId: string) {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<{ id: string; name: string; capacity: number | null; amenity_ids: string[] }>(
      `select r.id, r.name, r.capacity,
              coalesce((select array_agg(ra.amenity_id) from resource_amenities ra
                         where ra.resource_id = r.id), '{}') as amenity_ids
         from resources r
        where r.provider_id = $1 and r.is_active order by r.sort_order, r.name`,
      [providerId],
    )
    return rows
  })
}

export async function ownedDocuments(ownerId: string, providerId: string) {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<{
      id: string; kind: string; status: string
      original_filename: string | null; review_note: string | null; created_at: Date
      valid_until: string | null
    }>(
      `select id, kind, status, original_filename, review_note, created_at, valid_until::text as valid_until
         from provider_documents where provider_id = $1 order by created_at`,
      [providerId],
    )
    return rows
  })
}

/** What a new offering starts with (slice 59d, 0080). Nulls: no default. */
export interface OfferingDefaults {
  servicePlace: ServicePlace | null
  durationMinutes: number | null
  priceUnit: string | null
}

/**
 * A category's offering defaults, each from the category or its nearest
 * ancestor (category_offering_defaults, INVOKER). Public facts, read as a
 * visitor: a retired category reads as no defaults.
 */
export async function categoryOfferingDefaults(categoryId: string): Promise<OfferingDefaults> {
  return asVisitor(async (c) => {
    const { rows } = await c.query<{ service_place: ServicePlace | null; duration_minutes: number | null; price_unit: string | null }>(
      `select service_place, duration_minutes, price_unit from category_offering_defaults($1)`,
      [categoryId],
    )
    const r = rows[0]
    return { servicePlace: r?.service_place ?? null, durationMinutes: r?.duration_minutes ?? null, priceUnit: r?.price_unit ?? null }
  })
}

/**
 * Categories and municípios for the forms that name a category: the
 * registration form, a request for quotes, a listing's profile and its
 * services. Categories are the assignable ones (0049), grouped by vertical
 * in the select (app/CategoryOptions.tsx).
 */
export async function formOptions(): Promise<{
  categories: CategoryOption[]
  /** Municípios, with their província for grouping. */
  locations: { id: string; name: string; province: string | null }[]
}> {
  return asVisitor(async (c) => {
    const categories = await assignableCategories(c)
    const locations = await c.query<{ id: string; name: string; province: string | null }>(
      `select l.id, l.name, p.name as province
         from locations l left join locations p on p.id = l.parent_id
        where l.is_active and l.level = 'municipality'
        order by p.name nulls last, l.name`,
    )
    return { categories, locations: locations.rows }
  })
}

/** Requests waiting for an answer, per business the owner has, with the
 *  nearest deadline (slice 43c, P1): the overview of several businesses
 *  says where to look first. RLS (bookings_party_read) scopes the rows. */
export interface PendingRequests { count: number; nextDeadline: string | null }

export async function pendingRequestsByProvider(ownerId: string): Promise<Map<string, PendingRequests>> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<{ provider_id: string; n: number; next_deadline: Date | null }>(
      `select b.provider_id, count(*)::int as n, min(b.expires_at) as next_deadline
         from bookings b
        where b.status = 'requested' and b.provider_id in (select owned_provider_ids())
        group by b.provider_id`,
    )
    return new Map(rows.map((r) => [r.provider_id, {
      count: r.n, nextDeadline: r.next_deadline ? new Date(r.next_deadline).toISOString() : null,
    }]))
  })
}

export interface DashboardCounts {
  /** Requests waiting for this supplier's answer. */
  pendingRequests: number
  /** Bookings waiting on the supplier to confirm a payment. */
  awaitingPayment: number
  upcoming: number
  reviews: number
  unansweredReviews: number
  openQuotes: number
  policyName: string | null
}

/** The numbers on the painel's tiles (slice 43): what is waiting, at a glance. */
export const dashboardCounts = cache(async function dashboardCounts(ownerId: string, providerId: string): Promise<DashboardCounts> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<any>(
      `select
         (select count(*) from bookings where provider_id = $1 and status = 'requested')::int as pending,
         (select count(*) from bookings where provider_id = $1 and status = 'awaiting_payment')::int as awaiting,
         (select count(*) from bookings where provider_id = $1 and status = 'confirmed' and starts_at > now())::int as upcoming,
         (select count(*) from reviews where provider_id = $1 and status = 'published')::int as reviews,
         (select count(*) from reviews r where r.provider_id = $1 and r.status = 'published'
            and r.provider_reply is null)::int as unanswered,
         (select count(*) from quote_requests qr
           where quote_request_open_and_matches(qr.id, $1)
             and not exists (select 1 from quote_offers o where o.quote_request_id = qr.id and o.provider_id = $1))::int as quotes,
         (select name from cancellation_policies where is_active and (provider_id = $1 or provider_id is null)
           order by provider_id nulls last limit 1) as policy`,
      [providerId],
    )
    const r = rows[0]
    return {
      pendingRequests: r.pending, awaitingPayment: r.awaiting, upcoming: r.upcoming,
      reviews: r.reviews, unansweredReviews: r.unanswered, openQuotes: r.quotes, policyName: r.policy,
    }
  })
})
