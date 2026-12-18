import type { PoolClient } from 'pg'

/**
 * What the email sign-up form records for a new account (slice 41c, 0065):
 * the terms and privacy versions in force, and the 18+ statement. Tests
 * that create an account straight in auth.users call this for an ordinary
 * account; without it the database refuses that account's bookings,
 * quotes, reviews, reports and supplier registration. Run as the system.
 */
export async function signedUp(c: PoolClient, profileId: string): Promise<void> {
  await c.query(
    `insert into legal_acceptances (profile_id, document_id, context)
     select $1, cur.id, 'signup' from legal_current cur
      where cur.kind in ('terms', 'privacy')
        and not exists (select 1 from legal_acceptances a where a.profile_id = $1 and a.document_id = cur.id)`,
    [profileId],
  )
  await c.query(`insert into age_confirmations (profile_id) values ($1) on conflict do nothing`, [profileId])
}

/**
 * Empties bookings (and `also`, listed first) the way the booking tests
 * always have: TRUNCATE, because booking_events is append-only. TRUNCATE
 * ... CASCADE also empties every table that references bookings, which
 * includes legal_acceptances (its booking_id), and with it every account's
 * sign-up acceptance: after that the database would refuse the demo
 * accounts' bookings (slice 41c, 0065). The acceptances that are not about
 * a booking are put back as they were. Run as the system.
 */
export async function truncateBookings(c: PoolClient, also: readonly string[] = []): Promise<void> {
  const { rows } = await c.query(
    `select id, profile_id, document_id, context, accepted_at from legal_acceptances where booking_id is null`)
  await c.query(`truncate ${[...also, 'booking_events', 'bookings'].join(', ')} cascade`)
  await c.query(
    `insert into legal_acceptances (id, profile_id, document_id, context, accepted_at)
     select id, profile_id, document_id, context, accepted_at
       from jsonb_to_recordset($1::jsonb)
         as r(id uuid, profile_id uuid, document_id uuid, context text, accepted_at timestamptz)`,
    [JSON.stringify(rows)],
  )
}
