// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Sends email and holds the mail
// provider's API key indirectly through lib/email.ts.
import 'server-only'

import { asSystem, asUser } from '@/lib/db'
import { mailer } from '@/lib/email'
import { render } from '@/lib/notify'

/**
 * Sending the notification outbox (§17).
 *
 * The triggers in 0019 only enqueue — nothing writes to `notification_
 * outbox.status` except this file, and this file never runs inside the
 * database transaction that enqueued the row. That separation is the
 * whole point of the outbox pattern: a slow or failing email provider
 * must never be able to hold open, or roll back, a booking transition.
 */

const MAX_ATTEMPTS = 5

export interface SendResult {
  claimed: number
  sent: number
  failed: number
}

/**
 * Claim up to `limit` pending rows and send them.
 *
 * Claiming and sending are deliberately two separate steps against two
 * separate connections. `FOR UPDATE SKIP LOCKED` holds a row lock only
 * for the instant it takes to flip pending → sending, so two callers
 * running at once — the Vercel cron tick and the Portainer loop, say —
 * partition the batch between them instead of racing to send the same
 * email twice. If the lock were held across the network call to the
 * mail provider, a slow send would block the other caller's whole batch
 * instead of just one row.
 */
export async function claimAndSend(limit = 25): Promise<SendResult> {
  const claimed = await asSystem(async (c) => {
    // A worker that died between claiming and marking (a deploy, a
    // timeout) left rows in 'sending' forever. Ten minutes is far longer
    // than any send; such rows go back to pending and count an attempt.
    // A rare duplicate email is the accepted price over a silent loss.
    await c.query(
      `update notification_outbox
          set status = case when attempts + 1 >= $1 then 'failed' else 'pending' end,
              attempts = attempts + 1,
              last_error = coalesce(last_error, 'reclaimed after a stalled send')
        where status = 'sending' and claimed_at < now() - interval '10 minutes'`,
      [MAX_ATTEMPTS],
    )
    const { rows } = await c.query<{
      id: number; kind: string; to_email: string
      context: Record<string, unknown>; attempts: number
    }>(
      `update notification_outbox
          set status = 'sending', claimed_at = now()
        where id in (
          select id from notification_outbox
           where status = 'pending'
           order by created_at
           limit $1
             for update skip locked
        )
        -- Slice 47b: the parceiro-cancelled email searches the booked
        -- service's category and the party size, as the booking page
        -- does; the outbox context (0019) carries the parceiro's only.
        --
        -- Slice 59b: every booking email learns whether it is an appointment
        -- («marcação»), the offering's name and the parceiro's município,
        -- never a street (spec D9), and where the work happens: a remote or
        -- home appointment does not name the município (59b review).
        --
        -- Slice 59c: a home service names the client's município
        -- (client_location_name), never the street, the reference point or
        -- the notes (spec D9); nothing is written back to the outbox.
        returning id, kind, to_email,
                  case when kind = 'booking_cancelled_provider' then
                    context || coalesce((
                      select jsonb_strip_nulls(jsonb_build_object(
                               'service_category_id', s.category_id, 'party_size', b.party_size))
                        from bookings b left join services s on s.id = b.service_id
                       where b.id = (context ->> 'booking_id')::uuid), '{}'::jsonb)
                  else context end
                  || case when kind like 'booking%' and context ? 'booking_id' then coalesce((
                       select jsonb_strip_nulls(jsonb_build_object(
                                'appointment', b.appointment, 'service_name', s.name, 'location_name', l.name,
                                'service_place', s.service_place, 'client_location_name', cl.name))
                         from bookings b
                         join providers p on p.id = b.provider_id
                         left join locations l on l.id = p.location_id
                         left join services s on s.id = b.service_id
                         left join booking_addresses ba on ba.booking_id = b.id
                         left join locations cl on cl.id = ba.location_id
                        where b.id = (context ->> 'booking_id')::uuid), '{}'::jsonb)
                     else '{}'::jsonb end as context,
                  attempts`,
      [limit],
    )
    return rows
  })

  let sent = 0
  let failed = 0

  for (const row of claimed) {
    try {
      const { subject, text, replyTo } = render(row.kind, row.context)
      await mailer().send({ to: row.to_email, subject, text, kind: 'transactional', ...(replyTo ? { replyTo } : {}) })
      await asSystem((c) =>
        c.query(`update notification_outbox set status = 'sent', sent_at = now() where id = $1`, [
          row.id,
        ]),
      )
      sent += 1
    } catch (error) {
      failed += 1
      const message = error instanceof Error ? error.message : String(error)
      const attempts = row.attempts + 1
      // A row that has exhausted its retries stays as 'failed' rather
      // than disappearing — it is the record that answers "did the
      // supplier get told?" when the answer turns out to be no.
      await asSystem((c) =>
        c.query(
          `update notification_outbox
              set status = case when $2::int >= $3::int then 'failed' else 'pending' end,
                  attempts = $2::int, last_error = $4
            where id = $1`,
          [row.id, attempts, MAX_ATTEMPTS, message.slice(0, 2000)],
        ),
      )
    }
  }

  return { claimed: claimed.length, sent, failed }
}

/** For the admin dashboard: how much is waiting. */
export async function pendingNotificationCount(adminId: string): Promise<number> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{ n: string }>(
      `select count(*)::text as n from notification_outbox where status in ('pending', 'sending')`,
    )
    return Number(rows[0]!.n)
  })
}

/** For the admin dashboard: what actually went out, for support. */
export async function recentNotifications(adminId: string, limit = 50) {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{
      id: number; kind: string; to_email: string; status: string
      attempts: number; last_error: string | null
      created_at: string; sent_at: string | null
    }>(
      `select id, kind, to_email, status, attempts, last_error, created_at, sent_at
         from notification_outbox
        order by created_at desc, id desc
        limit $1`,
      [limit],
    )
    return rows
  })
}

// ---------------------------------------------------------------------
// A recipient's own in-webapp notifications (slice 20). RLS
// (`notification_outbox_recipient_read`/`_mark_read`, 0027) scopes both
// of these to the caller's own rows — no WHERE recipient_id = $1 needed
// here, RLS already is that WHERE clause.
// ---------------------------------------------------------------------

export interface MyNotification {
  id: number
  kind: string
  context: Record<string, unknown>
  createdAt: string
  readAt: string | null
}

export async function myNotifications(actorId: string, limit = 30): Promise<MyNotification[]> {
  return asUser(actorId, async (c) => {
    const { rows } = await c.query<{
      id: number; kind: string; context: Record<string, unknown>
      created_at: string; read_at: string | null
    }>(
      // RLS scopes non-admins to their own rows; the explicit filter keeps
      // an administrator's own inbox from listing everyone's mail.
      `select id, kind, context, created_at, read_at
         from notification_outbox
        where recipient_id = $2
        order by created_at desc
        limit $1`,
      [limit, actorId],
    )
    return rows.map((r) => ({
      id: r.id, kind: r.kind, context: r.context, createdAt: r.created_at, readAt: r.read_at,
    }))
  })
}

export async function myUnreadNotificationCount(actorId: string): Promise<number> {
  return asUser(actorId, async (c) => {
    const { rows } = await c.query<{ n: string }>(
      `select count(*)::text as n from notification_outbox where read_at is null and recipient_id = $1`,
      [actorId],
    )
    return Number(rows[0]!.n)
  })
}

export async function markNotificationRead(actorId: string, id: number): Promise<void> {
  await asUser(actorId, (c) =>
    c.query(
      `update notification_outbox set read_at = now() where id = $1 and recipient_id = $2 and read_at is null`,
      [id, actorId],
    ),
  )
}

export async function markAllNotificationsRead(actorId: string): Promise<void> {
  await asUser(actorId, (c) =>
    c.query(
      `update notification_outbox set read_at = now() where recipient_id = $1 and read_at is null`,
      [actorId],
    ),
  )
}
