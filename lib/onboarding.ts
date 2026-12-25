// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Writes as the signed-in supplier.
import 'server-only'

import { z } from 'zod'
import { asUser, isAlreadyExists, isConstraint } from '@/lib/db'
import { recordAcceptance } from '@/lib/legal'
import { parseMajor } from '@/lib/money'
import { normalizePhone } from '@/lib/safe'
import type { ServiceTerms } from '@/lib/schedule-input'
import {
  PREFILLED_WEEK, planRegistration, type CategoryMode, type Offer, type RegistrationRefusal,
} from '@/lib/registration-input'

/**
 * Supplier onboarding (§7, §13, §25).
 *
 * Everything here runs as `authenticated`, so RLS decides what the caller
 * may touch — `providers_owner_update`, `services_owner_write` and friends
 * from migration 0011. There is no ownership check in this file, on
 * purpose: a check written here could drift from the policy, and only one
 * of the two would be enforced on the other code paths.
 */

// ---------------------------------------------------------------------
// Validation. The price shape mirrors the `services_price_shape` CHECK
// constraint exactly — the database refuses a bad combination either way,
// but a form should say which field is wrong rather than surfacing 23514.
// ---------------------------------------------------------------------
// Stored as E.164 (+244…), so the WhatsApp button and tel: links work no
// matter how the supplier typed it. A local "923 456 789" used to become
// wa.me/923456789 — country code 92, Pakistan.
// .optional() wraps the transform, so the key stays optional in the
// output type (zod 4 makes a transformed key required otherwise).
const phoneField = z.string().trim().max(40).transform((v, ctx) => {
  if (!v) return undefined
  const e164 = normalizePhone(v)
  if (!e164) {
    ctx.addIssue({ code: 'custom', message: 'número de telefone inválido' })
    return z.NEVER
  }
  return e164
}).optional()

/**
 * Who sees a supplier's street (0051). A closed mechanic, like the price
 * modes, not a taxonomy: it decides what provider_address() returns.
 */
export const ADDRESS_VISIBILITY = ['public', 'after_booking', 'area_only'] as const
export type AddressVisibility = (typeof ADDRESS_VISIBILITY)[number]

export const providerInput = z.object({
  name: z.string().trim().min(3).max(120),
  description: z.string().trim().max(2000).optional(),
  categoryId: z.guid(),
  locationId: z.guid(),
  addressLine: z.string().trim().max(200).optional(),
  /** Absent on registration: a venue's street is public, anyone else's is
   *  shown only after a booking is accepted (the owner's default). */
  addressVisibility: z.enum(ADDRESS_VISIBILITY).optional(),
  phone: phoneField,
  whatsapp: phoneField,
  // http(s) only: url() accepts anything the URL parser does, javascript: included.
  website: z.string().trim().max(200).url().refine((v) => /^https?:\/\//i.test(v)).optional().or(z.literal('')),
  yearsActiveDeclared: z.coerce.number().int().min(0).max(120).optional(),
})
export type ProviderInput = z.infer<typeof providerInput>

export const resourceInput = z.object({
  name: z.string().trim().min(1).max(80),
  capacity: z.coerce.number().int().positive().max(100000).optional(),
})

const kwanza = z.string().trim().min(1).transform((v, ctx) => {
  try {
    const minor = parseMajor(v)
    if (minor < 0n) throw new Error('negative')
    return minor
  } catch {
    ctx.addIssue({ code: 'custom', message: 'valor inválido' })
    return z.NEVER
  }
})

export const serviceInput = z
  .object({
    name: z.string().trim().min(3).max(120),
    description: z.string().trim().max(1000).optional(),
    categoryId: z.guid(),
    priceMode: z.enum(['exact', 'from', 'range', 'on_request']),
    price: kwanza.optional(),
    priceMax: kwanza.optional(),
    // A slug of price_units (0050); the database decides whether it is
    // offered (services_guard_price_unit), so this only checks the shape.
    priceUnit: z.string().trim().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(40).default('event'),
    minCapacity: z.coerce.number().int().positive().max(100000).optional(),
    maxCapacity: z.coerce.number().int().positive().max(100000).optional(),
  })
  .superRefine((v, ctx) => {
    const needsPrice = v.priceMode !== 'on_request'
    if (needsPrice && v.price === undefined) {
      ctx.addIssue({ code: 'custom', path: ['price'], message: 'indique um preço' })
    }
    if (v.priceMode === 'range') {
      if (v.priceMax === undefined) {
        ctx.addIssue({ code: 'custom', path: ['priceMax'], message: 'indique o valor máximo' })
      } else if (v.price !== undefined && v.priceMax < v.price) {
        ctx.addIssue({ code: 'custom', path: ['priceMax'], message: 'o máximo não pode ser inferior ao mínimo' })
      }
    }
    if (v.priceMode === 'on_request' && v.price !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['price'], message: 'sob consulta não leva preço' })
    }
    if (v.minCapacity && v.maxCapacity && v.maxCapacity < v.minCapacity) {
      ctx.addIssue({ code: 'custom', path: ['maxCapacity'], message: 'inferior à capacidade mínima' })
    }
  })
export type ServiceInput = z.infer<typeof serviceInput>

// ---------------------------------------------------------------------
function slugSeed(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'fornecedor' // copy-allow: a slug, part of the public URL
}

export type CreateProviderResult =
  | { ok: true; providerId: string; slug: string; prefilledHours: boolean }
  | { ok: false; reason: 'slug_unavailable' | 'category_unavailable' | 'terms_required' | 'category_mode' }
  /** «O que oferece?» does not fit the category, or needs the morada (slice 59d). */
  | { ok: false; reason: 'offer'; field: RegistrationRefusal }

/** Thrown inside the transaction so nothing is written; none escapes createProvider. */
class TermsRequired extends Error {}
class CategoryUnavailable extends Error {}
class OfferRefused extends Error {
  constructor(readonly field: RegistrationRefusal) { super(field) }
}

export interface CreateProviderOptions {
  acceptsSupplierTerms?: boolean
  /**
   * «O que oferece?» (slice 59d, D10). With it, the answers decide the
   * supplier type within the category's rule, whether the morada is
   * required, who sees it, the service areas and the pre-filled hours.
   * Without it (callers from before 59d), the category alone decides, as
   * it always did.
   */
  offers?: readonly Offer[]
  /** «Onde atende», kept only when the answers include «Vou a casa do cliente». */
  serviceAreaIds?: readonly string[]
}

/**
 * Register a business.
 *
 * With «O que oferece?» (`options.offers`, the registration form since
 * slice 59d) the answers choose `supplier_type` within the category's
 * rule: a category for spaces needs «Um espaço para eventos», a category
 * for services refuses it, and one marked 'either' follows it. A refused
 * combination is a field error, never a 500; providers_guard_behaviour
 * (0047) still decides in the database, so a hand-made POST that slipped
 * past the check here lands on `category_mode`.
 *
 * Without it, `supplier_type` is taken from the category, and 'either'
 * defaults to 'service', the safer wrong answer: a service booking never
 * blocks a whole calendar.
 *
 * When a version of the Condições para Fornecedores is in force (slice
 * 41b), registering needs `acceptsSupplierTerms`, and the acceptance is
 * recorded first, in the same transaction as the business: the database
 * refuses the business without it (providers_require_supplier_terms,
 * 0061). With none in force there is nothing to accept and nothing is
 * recorded.
 *
 * The service areas and the pre-filled hours (Monday–Saturday 08:00–18:00,
 * which the parceiro confirms in «Horário e ausências») are written in the
 * same transaction: a business is never left half-registered.
 */
export async function createProvider(
  ownerId: string,
  input: ProviderInput,
  options: CreateProviderOptions = {},
): Promise<CreateProviderResult> {
  const base = slugSeed(input.name)

  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = attempt === 0 ? base : `${base}-${attempt + 1}`
    try {
      const created = await asUser(ownerId, async (c) => {
        const terms = await c.query(`select 1 from legal_current where kind = 'supplier_terms'`)
        const termsInForce = (terms.rowCount ?? 0) > 0
        if (termsInForce && !options.acceptsSupplierTerms) throw new TermsRequired()

        // The category's rule, read as the registering person: a category
        // they cannot pick (0049) is refused here exactly as below.
        const category = await c.query<{ mode: CategoryMode }>(
          `select default_supplier_type as mode from assignable_categories where id = $1`,
          [input.categoryId],
        )
        const mode = category.rows[0]?.mode
        if (!mode) throw new CategoryUnavailable()

        let supplierType: 'venue' | 'service' = mode === 'venue' ? 'venue' : 'service'
        let visibility: string | null = input.addressVisibility ?? null
        let takesAreas = false
        let prefillHours = false
        if (options.offers) {
          const planned = planRegistration(options.offers, mode, Boolean(input.addressLine))
          if (!planned.ok) throw new OfferRefused(planned.error)
          supplierType = planned.plan.supplierType
          visibility = visibility ?? planned.plan.addressVisibility
          takesAreas = planned.plan.takesAreas
          prefillHours = planned.plan.prefillHours
        }

        if (termsInForce) await recordAcceptance(c, ownerId, ['supplier_terms'], 'supplier_signup')

        const { rows } = await c.query<{ id: string }>(
          `insert into providers
             (owner_id, supplier_type, slug, name, description, category_id, location_id,
              address_line, phone, whatsapp, website, years_active_declared, address_visibility)
           select $1, $13::text, $2, $3, $4, cat.id, $5, $6, $7, $8, $9, $10,
                  coalesce($12::text, case $13::text when 'venue' then 'public' else 'after_booking' end)
             from assignable_categories cat
            where cat.id = $11
           returning id`,
          [
            ownerId, slug, input.name, input.description ?? null, input.locationId,
            input.addressLine ?? null, input.phone ?? null, input.whatsapp ?? null,
            input.website || null, input.yearsActiveDeclared ?? null, input.categoryId,
            visibility, supplierType,
          ],
        )
        // Not assignable (0049): unknown, retired, under a vertical that
        // is not open, or a heading such as Eventos. The form offers none
        // of these; a hand-made POST lands here. Thrown, not returned, so
        // the acceptance above is rolled back with everything else.
        const row = rows[0]
        if (!row) throw new CategoryUnavailable()

        // A venue cannot take a booking without somewhere to book, so give
        // it one. The supplier renames it or adds more later.
        await c.query(
          `insert into resources (provider_id, name)
           select $1, 'Espaço principal'
            from providers where id = $1 and supplier_type = 'venue'`,
          [row.id],
        )

        // «Onde atende»: the business's own município always counts
        // (provider_serves_zone), so it is not stored; others are, limited
        // to active municípios and províncias like setServiceAreas.
        if (takesAreas && options.serviceAreaIds?.length) {
          await c.query(
            `insert into provider_service_areas (provider_id, location_id)
             select $1, l.id from locations l
              where l.id = any($2::uuid[]) and l.id <> $3
                and l.is_active and l.level in ('province', 'municipality')
             on conflict do nothing`,
            [row.id, [...options.serviceAreaIds], input.locationId],
          )
        }

        // D10: Monday–Saturday 08:00–18:00, unless the business is only a
        // space for events (whole-date bookings, which hours do not shape).
        if (prefillHours) {
          await c.query(
            `insert into provider_working_hours (provider_id, weekday, opens, closes)
             select $1, w, o::time, cl::time
               from unnest($2::smallint[], $3::text[], $4::text[]) as x(w, o, cl)`,
            [row.id, PREFILLED_WEEK.map((i) => i.weekday), PREFILLED_WEEK.map((i) => i.opens),
             PREFILLED_WEEK.map((i) => i.closes)],
          )
        }

        // Now allowed by the 0017 guard, and only because they own a
        // business. It grants no access — RLS keys off owns_provider().
        await c.query(
          `update profiles set role = 'provider' where id = $1 and role = 'client'`,
          [ownerId],
        )
        return { id: row.id, prefillHours }
      })
      return { ok: true, providerId: created.id, slug, prefilledHours: created.prefillHours }
    } catch (error) {
      if (error instanceof TermsRequired) return { ok: false, reason: 'terms_required' }
      if (error instanceof CategoryUnavailable) return { ok: false, reason: 'category_unavailable' }
      if (error instanceof OfferRefused) return { ok: false, reason: 'offer', field: error.field }
      if (isAlreadyExists(error)) continue
      // 0047: the type and the category disagree. Checked above from the
      // same rule, so only a category changed by an administrator between
      // the two statements lands here; still a field error, not a 500.
      if (isConstraint(error, 'providers_category_matches_mode')) return { ok: false, reason: 'category_mode' }
      if (isConstraint(error, 'providers_category_active')) return { ok: false, reason: 'category_unavailable' }
      throw error
    }
  }
  return { ok: false, reason: 'slug_unavailable' }
}

export type UpdateProviderResult = 'ok' | 'not_found' | 'category_mode' | 'category_unavailable'

export async function updateProvider(
  ownerId: string,
  providerId: string,
  input: ProviderInput,
): Promise<UpdateProviderResult> {
  try {
    return await asUser(ownerId, async (c) => {
      // No `and owner_id = $1` here: providers_owner_update already scopes
      // this, and duplicating it invites the two rules to disagree.
      const result = await c.query(
        `update providers
            set name = $2, description = $3, category_id = $4, location_id = $5,
                address_line = $6, phone = $7, whatsapp = $8, website = $9,
                years_active_declared = $10,
                address_visibility = coalesce($11, address_visibility)
          where id = $1`,
        [
          providerId, input.name, input.description ?? null, input.categoryId,
          input.locationId, input.addressLine ?? null, input.phone ?? null,
          input.whatsapp ?? null, input.website || null, input.yearsActiveDeclared ?? null,
          input.addressVisibility ?? null,
        ],
      )
      return (result.rowCount ?? 0) > 0 ? 'ok' : 'not_found'
    })
  } catch (error) {
    // 0047: a venue cannot move into a service category (or the reverse).
    // 0049: nor into a category that is not assignable (retired, closed
    // vertical, a heading). The category decides how bookings behave.
    if (isConstraint(error, 'providers_category_matches_mode')) return 'category_mode'
    if (isConstraint(error, 'providers_category_active')) return 'category_unavailable'
    throw error
  }
}

export async function addResource(
  ownerId: string,
  providerId: string,
  input: z.infer<typeof resourceInput>,
): Promise<string | null> {
  // RETURNING needs a SELECT policy; the owner has one (resources_public_read).
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `insert into resources (provider_id, name, capacity) values ($1, $2, $3) returning id`,
      [providerId, input.name, input.capacity ?? null],
    )
    return rows[0]?.id ?? null
  })
}

export async function updateResource(
  ownerId: string,
  providerId: string,
  resourceId: string,
  input: z.infer<typeof resourceInput>,
): Promise<void> {
  await asUser(ownerId, (c) =>
    c.query(
      `update resources set name = $3, capacity = $4 where id = $1 and provider_id = $2`,
      [resourceId, providerId, input.name, input.capacity ?? null],
    ),
  )
}

/** Soft: a resource with history cannot vanish from bookings that
 *  reference it, and `on delete restrict` would refuse anyway. A venue
 *  keeps at least one active space — without one it cannot be booked. */
export async function removeResource(
  ownerId: string, providerId: string, resourceId: string,
): Promise<'removed' | 'last_resource'> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      `select count(*)::int as n from resources where provider_id = $1 and is_active`,
      [providerId],
    )
    if ((rows[0]?.n ?? 0) <= 1) return 'last_resource'
    await c.query(
      `update resources set is_active = false where id = $1 and provider_id = $2`,
      [resourceId, providerId],
    )
    return 'removed'
  })
}

/**
 * Why the database refused a service write:
 * - 'category_unavailable': services_guard_category (0049) refused the
 *   category. The form offers only assignable ones; a hand-made POST, or a
 *   vertical closed between loading the form and saving it, lands here.
 * - 'unit_unavailable': the price unit is not active (0050).
 * - 'home_visits_closed': «em casa do cliente» while
 *   platform_switches.home_visits_open is off (0077).
 */
export type ServiceWriteRefusal = 'category_unavailable' | 'unit_unavailable' | 'home_visits_closed'

/** The names the database gives a refused service write (0049, 0050, 0077). */
function serviceRefusal(error: unknown): ServiceWriteRefusal | null {
  if (isConstraint(error, 'services_category_active')) return 'category_unavailable'
  if (isConstraint(error, 'services_price_unit_active')) return 'unit_unavailable'
  if (isConstraint(error, 'services_home_visits_closed')) return 'home_visits_closed'
  return null
}

/**
 * `terms` are the appointment terms (slice 59a, 0077), sent only by a form
 * that shows them (a time-slot offering). Without them a new service takes
 * the database's defaults and an edit leaves them as they are.
 */
export async function addService(
  ownerId: string,
  providerId: string,
  input: ServiceInput,
  terms?: ServiceTerms,
): Promise<'ok' | ServiceWriteRefusal> {
  try {
    await addServiceRow(ownerId, providerId, input, terms)
    return 'ok'
  } catch (error) {
    const refusal = serviceRefusal(error)
    if (refusal) return refusal
    throw error
  }
}

const termValues = (t: ServiceTerms) =>
  [t.durationMinutes ?? null, t.bufferMinutes, t.noticeMinutes, t.slotStepMinutes, t.servicePlace]

async function addServiceRow(ownerId: string, providerId: string, input: ServiceInput, terms?: ServiceTerms): Promise<void> {
  const values = [
    providerId, input.categoryId, input.name, input.description ?? null,
    input.priceMode,
    input.price === undefined ? null : input.price.toString(),
    input.priceMax === undefined ? null : input.priceMax.toString(),
    input.priceUnit, input.minCapacity ?? null, input.maxCapacity ?? null,
  ]
  await asUser(ownerId, (c) =>
    terms
      ? c.query(
          `insert into services
             (provider_id, category_id, name, description, price_mode, price_minor,
              price_max_minor, price_unit, min_capacity, max_capacity,
              duration_minutes, buffer_minutes, notice_minutes, slot_step_minutes, service_place)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [...values, ...termValues(terms)],
        )
      : c.query(
          `insert into services
             (provider_id, category_id, name, description, price_mode, price_minor,
              price_max_minor, price_unit, min_capacity, max_capacity)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          values,
        ),
  )
}

/**
 * Edits a live service in place (slice 29). Before this a supplier could
 * only remove a service and add it again to fix a price. Scoped to the
 * provider as well as the id, so a form posted with another business's
 * service id does nothing even before RLS refuses it. Existing bookings
 * are unaffected: each carries its own total, written when it was made.
 */
export async function updateService(
  ownerId: string,
  providerId: string,
  serviceId: string,
  input: ServiceInput,
  terms?: ServiceTerms,
): Promise<boolean | ServiceWriteRefusal> {
  try {
    return await updateServiceRow(ownerId, providerId, serviceId, input, terms)
  } catch (error) {
    const refusal = serviceRefusal(error)
    if (refusal) return refusal
    throw error
  }
}

async function updateServiceRow(
  ownerId: string, providerId: string, serviceId: string, input: ServiceInput, terms?: ServiceTerms,
): Promise<boolean> {
  const values = [
    serviceId, providerId, input.categoryId, input.name, input.description ?? null,
    input.priceMode,
    input.price === undefined ? null : input.price.toString(),
    input.priceMax === undefined ? null : input.priceMax.toString(),
    input.priceUnit, input.minCapacity ?? null, input.maxCapacity ?? null,
  ]
  return asUser(ownerId, async (c) => {
    const { rowCount } = terms
      ? await c.query(
          `update services
              set category_id = $3, name = $4, description = $5, price_mode = $6,
                  price_minor = $7, price_max_minor = $8, price_unit = $9,
                  min_capacity = $10, max_capacity = $11,
                  duration_minutes = $12, buffer_minutes = $13, notice_minutes = $14,
                  slot_step_minutes = $15, service_place = $16
            where id = $1 and provider_id = $2 and is_active`,
          [...values, ...termValues(terms)],
        )
      : await c.query(
          `update services
              set category_id = $3, name = $4, description = $5, price_mode = $6,
                  price_minor = $7, price_max_minor = $8, price_unit = $9,
                  min_capacity = $10, max_capacity = $11
            where id = $1 and provider_id = $2 and is_active`,
          values,
        )
    return (rowCount ?? 0) > 0
  })
}

export async function removeService(ownerId: string, serviceId: string): Promise<void> {
  await asUser(ownerId, (c) =>
    c.query(`update services set is_active = false where id = $1`, [serviceId]),
  )
}

export async function recordDocument(
  ownerId: string,
  providerId: string,
  input: { kind: string; externalId: string; filename?: string; contentType?: string; byteSize?: number },
): Promise<void> {
  await asUser(ownerId, (c) =>
    c.query(
      `insert into provider_documents
         (provider_id, kind, external_id, original_filename, content_type, byte_size)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        providerId, input.kind, input.externalId, input.filename ?? null,
        input.contentType ?? null, input.byteSize ?? null,
      ],
    ),
  )
}

/**
 * §25 — a supplier submits paperwork and waits. They cannot move
 * themselves out of 'unverified'; `providers_guard_verification` refuses,
 * and that is an administrator's decision.
 */
export async function submitForVerification(
  ownerId: string,
  providerId: string,
): Promise<'submitted' | 'no_documents'> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<{ n: string }>(
      `select count(*)::text as n from provider_documents
        where provider_id = $1 and status <> 'rejected'`,
      [providerId],
    )
    if (Number(rows[0]?.n ?? '0') === 0) return 'no_documents'

    // A rejected supplier re-queues the same way; the old reason is
    // cleared so the next reviewer reads the listing fresh (the audit log
    // keeps it).
    await c.query(
      `update providers set verification_status = 'pending', rejection_reason = null
        where id = $1 and verification_status in ('unverified', 'rejected')`,
      [providerId],
    )
    return 'submitted'
  })
}

/**
 * The areas a supplier works in besides its own município (0051): exactly
 * `locationIds`, limited to active municípios and províncias. RLS keeps it
 * to the owner's own listing; an id that is not an active area is ignored
 * rather than failing the save.
 */
export async function setServiceAreas(
  ownerId: string, providerId: string, locationIds: string[],
): Promise<void> {
  await asUser(ownerId, async (c) => {
    // owns_provider(), not providers.owner_id, which a signed-in user
    // cannot read (0058).
    const { rows } = await c.query<{ owns: boolean }>(`select owns_provider($1) as owns`, [providerId])
    if (rows[0]?.owns !== true) return
    await c.query(
      `delete from provider_service_areas where provider_id = $1 and not (location_id = any($2::uuid[]))`,
      [providerId, locationIds],
    )
    await c.query(
      `insert into provider_service_areas (provider_id, location_id)
       select $1, l.id from locations l
        where l.id = any($2::uuid[]) and l.is_active and l.level in ('province', 'municipality')
       on conflict do nothing`,
      [providerId, locationIds],
    )
  })
}
