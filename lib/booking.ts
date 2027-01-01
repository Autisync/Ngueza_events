// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Writes bookings and runs the expiry job.
import 'server-only'

import {
  appointmentRefusal, asSystem, asUser, isCheckViolation, isInsufficientPrivilege, isSlotTaken, isNamed,
  SLOT_TAKEN, CHECK_VIOLATION, type AppointmentRefusal,
} from '@/lib/db'
import { isUuid } from '@/lib/safe'
import { photoColour } from '@/lib/photo-colour'
import type { Minor } from '@/lib/money'
import { recordAcceptance } from '@/lib/legal'

/**
 * The booking loop (§10, §26, §27).
 *
 * Almost nothing here is business logic. The state machine, the expiry
 * deadlines, the double-booking constraint and the audit trail all live in
 * the database, so this layer is mostly about turning a constraint
 * violation into something a person can read.
 */

export type BookingStatus =
  | 'requested' | 'accepted' | 'awaiting_payment' | 'confirmed' | 'completed'
  | 'expired' | 'rejected' | 'cancelled_client' | 'cancelled_provider'
  | 'no_show' | 'blocked' | 'unavailable'

export interface BookingRequest {
  providerId: string
  resourceId?: string | null
  serviceId?: string | null
  startsAt: Date
  /** Null for an appointment (slice 59b): the database derives the end
   *  from the offering's duration, and the client sends only a start. */
  endsAt: Date | null
  partySize?: number
  notes?: string
  sessionId?: string | null
  /** E.164. Saved to the client's profile in the same transaction as the
   *  request, so the supplier can reach them once they accept (0034). */
  clientPhone?: string | null
  /** The client ticked "li e aceito": record the terms and cancellation
   *  versions in force, in the same transaction as the request (0042). */
  acceptsLegal?: boolean
  /** Where a home service happens (0079, slice 59c): written in the same
   *  transaction as the request, once. The database requires it, by
   *  commit, for an «em casa do cliente» offering, and refuses a município
   *  the parceiro does not serve. */
  address?: ServiceAddressInput | null
}

/** The client's address for one home service (booking_addresses, 0079). */
export interface ServiceAddressInput {
  /** The município: an active locations row the parceiro serves. */
  locationId: string
  /** 5–300 characters. */
  addressLine: string
  /** «Ponto de referência», up to 200 characters. */
  referencePoint?: string | null
  /** Gate code, floor, «ligar ao chegar»; up to 500 characters. */
  accessNotes?: string | null
}

export type RequestOutcome =
  | { ok: true; bookingId: string }
  | { ok: false; reason: BookingRefusal }

/**
 * Why the database refused a booking, by the constraint it named (0053).
 * 'slot_taken': the space is held (the exclusion constraint, or a request
 * accepted for a held date). 'capacity_full': an offering already has as
 * many bookings at once as it takes. 'invalid_service': the offering is
 * another supplier's or no longer on sale. 'invalid_space': a whole-date
 * booking with no space, or a time-window one with a space.
 */
export type BookingRefusal =
  | 'slot_taken' | 'capacity_full' | 'invalid_service' | 'invalid_space'
  | 'not_allowed' | 'invalid' | 'paused'
  // An appointment's request rules (0078): outside the opening hours,
  // over time off, inside the notice, or a home service without an address.
  | Exclude<AppointmentRefusal, 'invalid'>

/** The refusal the database named, or null when it is not about the slot. */
export function slotRefusal(error: unknown): 'slot_taken' | 'capacity_full' | 'invalid_service' | 'invalid_space' | null {
  if (isNamed(error, SLOT_TAKEN, 'bookings_service_capacity')) return 'capacity_full'
  if (isSlotTaken(error)) return 'slot_taken'    // the constraint, a held date, or an unnamed legacy raise
  if (isNamed(error, CHECK_VIOLATION, 'bookings_service_provider')
      || isNamed(error, CHECK_VIOLATION, 'bookings_service_inactive')) return 'invalid_service'
  if (isNamed(error, CHECK_VIOLATION, 'bookings_resource_required')
      || isNamed(error, CHECK_VIOLATION, 'bookings_resource_forbidden')
      || isNamed(error, CHECK_VIOLATION, 'bookings_resource_provider')) return 'invalid_space'
  return null
}

/**
 * A client asks for a date.
 *
 * The availability check is the INSERT itself. Reading "is this free?" and
 * then writing is a race — two clients both read free, both insert — so the
 * database refuses the second one and we report the clash. Never re-check
 * first and treat the answer as authoritative.
 */
/** The courtesy check's refusal: thrown inside the transaction so the
 *  request it judged is rolled back, never kept. */
class CapacityFull extends Error {}

export async function requestBooking(
  clientId: string,
  input: BookingRequest,
): Promise<RequestOutcome> {
  // A courtesy check, not the guarantee. A pending request deliberately
  // does not hold a date (§26), so the constraint would happily accept a
  // request for a date that is already confirmed — the client would only
  // discover it when the supplier could never confirm. Rejecting early
  // saves both of them the trip.
  //
  // This read can race; that is fine, because the INSERT below is still
  // the only thing that decides. Never treat this answer as authoritative.
  // An appointment (slice 59b) is judged inside the same transaction as
  // its INSERT, below: the INSERT names the request rule it breaks (hours,
  // time off, notice), and service_is_free adds what a request alone does
  // not check, whether a hold would fit the pool now.
  const appointment = input.endsAt === null && Boolean(input.serviceId)
  if (input.resourceId && input.endsAt) {
    const endsAt = input.endsAt
    const free = await asUser(clientId, async (c) => {
      const { rows } = await c.query<{ free: boolean }>(
        `select resource_is_free($1, $2::timestamptz, $3::timestamptz) as free`,
        [input.resourceId, input.startsAt.toISOString(), endsAt.toISOString()],
      )
      return rows[0]!.free
    })
    if (!free) return { ok: false, reason: 'slot_taken' }
  }

  try {
    const bookingId = await asUser(clientId, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into bookings
           (provider_id, client_id, resource_id, service_id, status,
            starts_at, ends_at, party_size, notes, policy_snapshot)
         values ($1, $2, $3, $4, 'requested', $5, $6, $7, $8,
                 (select to_jsonb(cp) from cancellation_policies cp
                   where cp.is_active
                     and (cp.provider_id = $1 or cp.provider_id is null)
                   order by cp.provider_id nulls last
                   limit 1))
         returning id`,
        [
          input.providerId,
          clientId,
          input.resourceId ?? null,
          input.serviceId ?? null,
          input.startsAt.toISOString(),
          // The database sets an appointment's end (bookings_set_shape); a
          // placeholder keeps the column's NOT NULL satisfied if it is not one.
          (input.endsAt ?? input.startsAt).toISOString(),
          input.partySize ?? null,
          input.notes ?? null,
        ],
      )
      const id = rows[0]!.id

      if (input.address) {
        // No RETURNING: the row is the client's to read, but nothing here
        // needs it back. bookings_address_required checks it exists at
        // commit; booking_addresses_guard checks the município now.
        await c.query(
          `insert into booking_addresses (booking_id, client_id, location_id, address_line, reference_point, access_notes)
           values ($1, $2, $3, $4, $5, $6)`,
          [id, clientId, input.address.locationId, input.address.addressLine.trim(),
           input.address.referencePoint?.trim() || null, input.address.accessNotes?.trim() || null],
        )
      }

      if (appointment) {
        // Not authoritative: requests do not hold (§26), and a hold is
        // counted again when the parceiro takes it. It saves a client a
        // request the parceiro could never confirm.
        const { rows: free } = await c.query<{ free: boolean; appointment: boolean }>(
          `select service_is_free($1, $2::timestamptz) as free, b.appointment
             from bookings b where b.id = $3`,
          [input.serviceId, input.startsAt.toISOString(), id],
        )
        // An offering that is not (or no longer) an appointment: its end
        // would be the start. Nothing to ask for.
        if (!free[0]?.appointment) throw new CapacityFull('not an appointment')
        if (!free[0].free) throw new CapacityFull('full')
      }

      if (input.acceptsLegal) {
        await recordAcceptance(c, clientId, ['terms', 'cancellation'], 'booking', id)
      }

      if (input.clientPhone) {
        await c.query(
          `update profiles set phone = $2 where id = $1 and phone is distinct from $2`,
          [clientId, input.clientPhone],
        )
      }

      // The denominator of the §32 leakage ratio. Written in the same
      // transaction as the booking, so the two can never disagree. It names
      // the booking: since 0081 (slice e11) the database takes an account's
      // booking_requested only for its own booking, once.
      await c.query(
        `insert into events (name, session_id, profile_id, provider_id, props)
         values ('booking_requested', $1, $2, $3, $4)`,
        [
          input.sessionId ?? null,
          clientId,
          input.providerId,
          { booking_id: id, party_size: input.partySize ?? null, has_resource: Boolean(input.resourceId), appointment },
        ],
      )
      return id
    })
    return { ok: true, bookingId }
  } catch (error) {
    if (error instanceof CapacityFull) {
      return { ok: false, reason: error.message === 'full' ? 'capacity_full' : 'invalid_service' }
    }
    // Named per constraint since slice 56: a held space and a full time
    // slot read differently to the person who hit them.
    const slot = slotRefusal(error)
    if (slot) return { ok: false, reason: slot }
    // An appointment's request rule (0078), or a home service's address
    // (0079), named by the database.
    const rule = appointmentRefusal(error)
    if (rule) return { ok: false, reason: rule }
    // An address on an offering that is not a home service.
    if (isNamed(error, CHECK_VIOLATION, 'booking_addresses_home_only')) return { ok: false, reason: 'invalid_service' }
    // An unknown supplier (bookings_set_shape, 23503): nothing to book.
    if ((error as { code?: string }).code === '23503') return { ok: false, reason: 'invalid' }
    // The kill switch (0039): new requests are paused platform-wide.
    if ((error as { code?: string }).code === '55000') return { ok: false, reason: 'paused' }
    // RLS refusing the row (0031): a past date, the supplier's own
    // listing, or a supplier that is not public.
    if (isInsufficientPrivilege(error)) return { ok: false, reason: 'not_allowed' }
    if (isCheckViolation(error)) return { ok: false, reason: 'invalid' }
    throw error
  }
}

export type TransitionOutcome =
  | { ok: true }
  | { ok: false; reason: 'slot_taken' | 'capacity_full' | 'illegal_transition' | 'not_found' | 'not_allowed' | 'terms_required' | 'invalid_terms' | 'reason_required' }

/** What the supplier sets when asking for payment (0035). Written in the
 *  same UPDATE as the transition — the only moment the database allows it. */
export interface PaymentTerms {
  totalMinor: Minor
  depositMinor?: Minor | null
  instructions?: string | null
}

/**
 * Move a booking along. The database refuses anything the state machine
 * does not permit (illegal_transition), and, separately, refuses a legal
 * transition attempted by the wrong party (not_allowed) — a client
 * cannot self-accept their own request, only a supplier or admin can
 * (0021). Neither guarantee can drift from spec/states.md, because
 * neither lives in this file.
 */
export async function transition(
  actorId: string,
  bookingId: string,
  to: BookingStatus,
  terms?: PaymentTerms,
  /** Why, when cancelling (0045). Required of a supplier cancelling a booking. */
  cancellationReason?: string,
): Promise<TransitionOutcome> {
  try {
    const changed = await asUser(actorId, async (c) => {
      const result = cancellationReason !== undefined
        ? await c.query(`update bookings set status = $2, cancellation_reason = $3 where id = $1`,
            [bookingId, to, cancellationReason.trim() || null])
        : terms
        ? await c.query(
            `update bookings
                set status = $2, total_minor = $3, deposit_minor = $4, payment_instructions = $5
              where id = $1`,
            [
              bookingId, to, terms.totalMinor.toString(),
              terms.depositMinor == null ? null : terms.depositMinor.toString(),
              terms.instructions?.trim() || null,
            ],
          )
        : await c.query(`update bookings set status = $2 where id = $1`, [bookingId, to])
      return result.rowCount ?? 0
    })
    // Zero rows means RLS hid it or it does not exist — indistinguishable
    // on purpose, so this cannot be used to probe for other people's
    // bookings.
    return changed === 0 ? { ok: false, reason: 'not_found' } : { ok: true }
  } catch (error) {
    if (isNamed(error, SLOT_TAKEN, 'bookings_service_capacity')) return { ok: false, reason: 'capacity_full' }
    if (isSlotTaken(error)) return { ok: false, reason: 'slot_taken' }
    if (isInsufficientPrivilege(error)) return { ok: false, reason: 'not_allowed' }
    const e = error as { constraint?: string; message?: string }
    if (isCheckViolation(error) && e.message?.includes('needs the agreed total')) {
      return { ok: false, reason: 'terms_required' }
    }
    if (isCheckViolation(error) && e.constraint === 'bookings_deposit_within_total') {
      return { ok: false, reason: 'invalid_terms' }
    }
    if (isCheckViolation(error) && (e.message?.includes('must say why')
        || e.constraint === 'bookings_cancellation_reason_check')) {
      return { ok: false, reason: 'reason_required' }
    }
    if (isCheckViolation(error)) return { ok: false, reason: 'illegal_transition' }
    throw error
  }
}

/**
 * A supplier blocking a date they filled in person (§27). Modelled as a
 * booking so it collides with platform bookings through the very same
 * constraint — there is no second code path that could disagree.
 */
export async function blockDate(
  providerOwnerId: string,
  input: { providerId: string; startsAt: Date; endsAt: Date } & (
    | { resourceId: string; serviceId?: undefined }
    // Occupied time for a parceiro without a space (slice 59b, D8): one
    // unit of that offering's capacity, counted by the same trigger as
    // every hold.
    | { serviceId: string; resourceId?: undefined }),
): Promise<RequestOutcome> {
  try {
    const bookingId = await asUser(providerOwnerId, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into bookings (provider_id, resource_id, service_id, status, starts_at, ends_at)
         values ($1, $2, $3, 'blocked', $4, $5) returning id`,
        [input.providerId, input.resourceId ?? null, input.serviceId ?? null,
         input.startsAt.toISOString(), input.endsAt.toISOString()],
      )
      return rows[0]!.id
    })
    return { ok: true, bookingId }
  } catch (error) {
    const slot = slotRefusal(error)
    if (slot) return { ok: false, reason: slot }
    if (isInsufficientPrivilege(error)) return { ok: false, reason: 'not_allowed' }
    if (isCheckViolation(error)) return { ok: false, reason: 'invalid' }
    throw error
  }
}

/**
 * §26: a pending request must never hold a date indefinitely. Runs every
 * five minutes; returns how many dates it released.
 */
/** Moves confirmed bookings to completed a day after they end (0031), so
 *  verified reviews and supplier health no longer wait on the supplier
 *  to click "concluída". */
export async function completePastBookings(): Promise<number> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ n: number }>(`select complete_past_bookings() as n`)
    return rows[0]!.n
  })
}

/** Deletes home-service addresses past their retention (0079, slice 59c:
 *  30 days after the service or its cancellation, later while a help
 *  request about it is open). For the daily cron; returns how many. */
export async function purgeBookingAddresses(): Promise<number> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ n: number }>(`select purge_booking_addresses() as n`)
    return rows[0]!.n
  })
}

export async function expireStaleBookings(): Promise<number> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ expired: number }>(`select expire_stale_bookings() as expired`)
    return rows[0]!.expired
  })
}


// ---------------------------------------------------------------------
// Reads. RLS (bookings_party_read) already scopes these to bookings the
// caller is a party to — a client sees theirs, a supplier owner sees
// every booking across every business they own. No extra WHERE clause
// duplicates that rule here; the one place it is enforced is the policy.
// ---------------------------------------------------------------------

export interface BookingSummary {
  id: string
  providerId: string
  providerName: string
  providerSlug: string
  /** Whether the parceiro's page can be opened by anyone today: a booking
   *  outlives a listing that was later unpublished or suspended (slice 86). */
  providerPublic: boolean
  clientId: string | null
  clientName: string | null
  clientEmail: string | null
  status: BookingStatus
  startsAt: string
  endsAt: string
  partySize: number | null
  totalMinor: string | null
  createdAt: string
  expiresAt: string | null
  /** A booking of an appointment offering (0078): a time with a duration,
   *  «marcação» rather than «reserva». */
  appointment: boolean
  /** The offering booked, when one was named. */
  serviceName: string | null
  /** The parceiro's public cover photo, on the client's own list (slice 92). */
  coverImageId: string | null
  coverColour: string | null
}

function toSummary(r: any): BookingSummary {
  return {
    id: r.id, providerId: r.provider_id, providerName: r.provider_name,
    providerSlug: r.provider_slug, providerPublic: r.provider_public === true, clientId: r.client_id,
    clientName: r.client_name, clientEmail: r.client_email,
    status: r.status, startsAt: r.starts_at, endsAt: r.ends_at,
    partySize: r.party_size, totalMinor: r.total_minor,
    createdAt: r.created_at, expiresAt: r.expires_at,
    appointment: Boolean(r.appointment), serviceName: r.service_name ?? null,
    coverImageId: r.cover_image_id ?? null, coverColour: photoColour(r.cover_colour ?? null),
  }
}

/** The instructions this supplier gave on their last payment request,
 *  to prefill the next one — nobody should retype an IBAN per booking. */
export async function lastPaymentInstructions(ownerId: string, providerId: string): Promise<string | null> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<{ payment_instructions: string }>(
      `select payment_instructions from bookings
        where provider_id = $1 and payment_instructions is not null
        order by updated_at desc limit 1`,
      [providerId],
    )
    return rows[0]?.payment_instructions ?? null
  })
}

/** "As minhas reservas" — everything a signed-in client has requested,
 *  across every supplier. */
export async function clientBookings(clientId: string): Promise<BookingSummary[]> {
  return asUser(clientId, async (c) => {
    const { rows } = await c.query<any>(
      `select b.*, p.name as provider_name, p.slug as provider_slug, provider_is_public(p.id) as provider_public,
              null as client_name, null as client_email, s.name as service_name,
              -- RLS on media decides: a hidden photograph is not returned.
              m.external_id as cover_image_id, m.dominant_colour as cover_colour
         from bookings b
         join providers p on p.id = b.provider_id
         left join services s on s.id = b.service_id
         left join lateral (select x.external_id, x.dominant_colour from media x where x.provider_id = p.id and x.is_cover limit 1) m on true
        where b.client_id = $1
        order by b.created_at desc`,
      [clientId],
    )
    return rows.map(toSummary)
  })
}

/** Every booking across every resource for one business a supplier owns.
 *  RLS already refuses this for a provider the caller does not own; the
 *  WHERE clause here is what NARROWS an owner's other businesses out of
 *  the list, not what authorises it. */
export async function providerBookings(
  ownerId: string, providerId: string,
): Promise<BookingSummary[]> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query<any>(
      // A supplier cannot read client profiles (profiles_self_read), so
      // the name — and the email once accepted — come from 0034's
      // booking_client_contact(), which answers only for their bookings.
      `select b.*, p.name as provider_name, p.slug as provider_slug, provider_is_public(p.id) as provider_public,
              cc.full_name as client_name, cc.email as client_email, s.name as service_name
         from bookings b
         join providers p on p.id = b.provider_id
         left join services s on s.id = b.service_id
         left join lateral booking_client_contact(b.id) cc on true
        where b.provider_id = $1
        order by
          case b.status when 'requested' then 0 else 1 end,
          b.starts_at`,
      [providerId],
    )
    return rows.map(toSummary)
  })
}

export interface BookingDetail extends BookingSummary {
  resourceId: string | null
  resourceName: string | null
  serviceId: string | null
  /** Where the work happens, as the offering says (0077): null when not stated. */
  servicePlace: 'at_provider' | 'at_client' | 'remote' | null
  notes: string | null
  policySnapshot: Record<string, unknown> | null
  /** The client's phone: their own to the client, the supplier's to see
   *  only once they have accepted (0034). */
  clientPhone: string | null
  /** For the supplier: whether the client's email and phone are visible yet. */
  contactShared: boolean | null
  providerPhone: string | null
  providerWhatsapp: string | null
  /** Where the event is: the supplier's street address and município. */
  providerAddress: string | null
  providerZone: string | null
  /** The sinal and how to pay, set by the supplier when asking for payment (0035). */
  depositMinor: string | null
  paymentInstructions: string | null
  /** Said once, by whoever cancelled (0045). */
  cancellationReason: string | null
  /** A home service's address (0079, slice 59c). The client reads their
   *  own in full. The parceiro reads it through booking_service_address():
   *  the município always, the rest only while `shared` (from acceptance
   *  to 7 days after the service); administrators in full. Null when the
   *  booking has none, or no longer has one (erased). */
  serviceAddress: ServiceAddress | null
  /** For "find another on the same date" when a date is lost (0033). */
  providerCategoryId: string
  providerLocationId: string
  /** The booked service's own category, when there is one (slice 47b):
   *  a closer "same kind of thing" than the provider's main category. */
  serviceCategoryId: string | null
  history: Array<{ fromStatus: string | null; toStatus: string; createdAt: string }>
}

export interface ServiceAddress {
  locationName: string
  addressLine: string | null
  referencePoint: string | null
  accessNotes: string | null
  /** Whether the street, reference point and notes are shown. */
  shared: boolean
}

/** One booking, with the transition history both parties are entitled
 *  to see (§38) — never returns someone else's booking, indistinguishable
 *  from it not existing, for the same reason transition() does. */
export async function bookingDetail(actorId: string, bookingId: string): Promise<BookingDetail | null> {
  if (!isUuid(bookingId)) return null
  return asUser(actorId, async (c) => {
    const { rows } = await c.query<any>(
      // pr: the client reading their own booking, or an admin.
      // cc: the supplier, through booking_client_contact() (0034).
      `select b.*, p.name as provider_name, p.slug as provider_slug, provider_is_public(p.id) as provider_public,
              p.category_id as provider_category_id, p.location_id as provider_location_id,
              p.phone as provider_phone, p.whatsapp as provider_whatsapp,
              -- The street only if this reader may see it (0051).
              (select a.address_line from provider_address(p.id) a) as provider_address,
              (select l.name from locations l where l.id = p.location_id) as provider_zone,
              coalesce(pr.full_name, cc.full_name) as client_name,
              coalesce(pr.email, cc.email) as client_email,
              coalesce(pr.phone, cc.phone) as client_phone,
              cc.contact_shared,
              r.name as resource_name, s.name as service_name, s.category_id as service_category_id,
              s.service_place
         from bookings b
         join providers p on p.id = b.provider_id
         left join profiles pr on pr.id = b.client_id
         left join lateral booking_client_contact(b.id) cc on true
         left join resources r on r.id = b.resource_id
         left join services s on s.id = b.service_id
        where b.id = $1`,
      [bookingId],
    )
    const row = rows[0]
    if (!row) return null

    // The client's own row (RLS: client_id = auth.uid()), or what the
    // parceiro or an administrator may know (booking_service_address,
    // which answers nobody else). At most one of the two answers.
    const address = await c.query<{
      location_name: string; address_line: string | null; reference_point: string | null
      access_notes: string | null; shared: boolean
    }>(
      `select l.name as location_name, a.address_line, a.reference_point, a.access_notes, true as shared
         from booking_addresses a join locations l on l.id = a.location_id
        where a.booking_id = $1
       union all
       select s.location_name, s.address_line, s.reference_point, s.access_notes, s.shared
         from booking_service_address($1) s
        limit 1`,
      [bookingId],
    )
    const a = address.rows[0]

    const history = await c.query<{ from_status: string | null; to_status: string; created_at: string }>(
      `select from_status, to_status, created_at from booking_events
        where booking_id = $1 order by id`,
      [bookingId],
    )

    return {
      ...toSummary(row),
      resourceId: row.resource_id, resourceName: row.resource_name,
      serviceId: row.service_id, servicePlace: row.service_place ?? null,
      notes: row.notes, policySnapshot: row.policy_snapshot,
      providerCategoryId: row.provider_category_id, providerLocationId: row.provider_location_id,
      serviceCategoryId: row.service_category_id ?? null,
      clientPhone: row.client_phone, contactShared: row.contact_shared ?? null,
      providerPhone: row.provider_phone, providerWhatsapp: row.provider_whatsapp,
      depositMinor: row.deposit_minor, paymentInstructions: row.payment_instructions,
      cancellationReason: row.cancellation_reason ?? null,
      providerAddress: row.provider_address, providerZone: row.provider_zone,
      serviceAddress: a ? {
        locationName: a.location_name, addressLine: a.address_line, referencePoint: a.reference_point,
        accessNotes: a.access_notes, shared: a.shared,
      } : null,
      history: history.rows.map((h) => ({
        fromStatus: h.from_status, toStatus: h.to_status, createdAt: h.created_at,
      })),
    }
  })
}
