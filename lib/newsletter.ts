// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Writes the consent trail as service_role.
import 'server-only'

import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { asSystem, asVisitor, isAlreadyExists } from '@/lib/db'
import { siteUrl as site } from '@/lib/env'
import { mailer } from '@/lib/email'

/**
 * Waitlist and newsletter (§37).
 *
 * Marketing consent is a different legal basis from booking data, so it is
 * recorded as an audit trail — what was shown, when, from where — rather
 * than a boolean somebody can later argue about.
 */

export const CONSENT_TEXT =
  // copy-allow-next-line: consent wording, recorded with every subscription; a new text is the owner's (plan §8)
  'Aceito receber novidades da NGUEZA sobre fornecedores e datas disponíveis. ' +
  'Posso cancelar a qualquer momento.'

export const subscribeSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  audience: z.enum(['client', 'provider']).default('client'),
  categories: z.array(z.guid()).max(20).default([]),
  locations: z.array(z.guid()).max(20).default([]),
  // Free text for "isn't in the list yet" — categories and locations stay
  // rows an administrator manages at runtime (§6, §44); this is not a
  // parallel way to create one, only evidence for recruitment that
  // someone typed something worth turning into a real row later.
  otherCategory: z.string().trim().max(200).optional(),
  otherLocation: z.string().trim().max(200).optional(),
  eventMonth: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  source: z.enum(['waitlist', 'footer', 'zero_result', 'signup', 'booking']).default('waitlist'),
  sourceDetail: z.string().max(500).optional(),
  consent: z.literal(true, { message: 'consentimento obrigatório' }),
})

export type SubscribeInput = z.infer<typeof subscribeSchema>

export interface RequestContext {
  ip?: string | null
  userAgent?: string | null
  url?: string | null
}

const token = () => randomBytes(24).toString('hex')

/**
 * A confirmation token is kept as its sha256 (slice e11, 0080), so whoever
 * reads the table cannot confirm an address with it; the mail carries the
 * token itself. A row written before 0080 still holds its token in plain
 * text until the migration hashes it, so a lookup tries both.
 */
export const tokenDigest = (raw: string) => createHash('sha256').update(raw, 'utf8').digest('hex')

/** How long a confirmation link works after it was sent. A resend sends a
 *  new token and starts the window again. */
export const CONFIRM_TOKEN_DAYS = 7

/**
 * `joinWaitlist` (app/actions.ts) is a fully anonymous, unauthenticated
 * server action with no rate limiting anywhere in front of it — and the
 * pending-resend path below used to re-send unconditionally, on every
 * single call. That is an email bomb: submit a stranger's address in a
 * loop and NGUEZA mails them repeatedly, from a real address, forever.
 * This cooldown caps it to one send per address per window, regardless
 * of how many times the form is submitted — closing the vector without
 * disclosing anything to the caller (still resolves the same way either
 * way, so it stays consistent with subscribe()'s no-enumeration rule).
 */
const RESEND_COOLDOWN_MS = 5 * 60 * 1000

/**
 * The cooldown above stops one address being mailed repeatedly. It does
 * nothing against a loop that submits many *different* fake addresses —
 * a smaller problem (table bloat, not a victim's inbox) but still free
 * to do against a form with no other rate limit. 10 new signups per IP
 * per hour: loose enough that a real shared connection (a venue's own
 * wifi, an office) never trips it, tight enough that a script does.
 * `newsletter_consent_events.ip` already exists and is already written
 * on every signup (recordConsent, below) — this reads that, nothing new
 * to store.
 */
const SIGNUP_IP_LIMIT = 10

async function recentSignupsFromIp(ip: string): Promise<number> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ n: string }>(
      `select count(*)::text as n from newsletter_consent_events
         where action = 'subscribed' and ip = $1 and created_at > now() - interval '1 hour'`,
      [ip],
    )
    return Number(rows[0]!.n)
  })
}

/**
 * Always resolves the same way from the caller's point of view, whether the
 * address is new, already pending, or already confirmed. Telling a stranger
 * which addresses are on the list is an enumeration oracle, and the
 * acceptance criteria forbid it.
 */
export async function subscribe(input: SubscribeInput, ctx: RequestContext): Promise<void> {
  // No IP (should not happen behind Vercel, but this is user input's
  // journey through a header, not a guarantee) fails open — rejecting
  // everyone over a missing header would be a worse regression than the
  // abuse this exists to catch.
  if (ctx.ip && (await recentSignupsFromIp(ctx.ip)) >= SIGNUP_IP_LIMIT) return

  const interests = {
    categories: input.categories,
    locations: input.locations,
    ...(input.eventMonth ? { event_month: input.eventMonth } : {}),
    ...(input.otherCategory ? { other_category: input.otherCategory } : {}),
    ...(input.otherLocation ? { other_location: input.otherLocation } : {}),
  }
  const confirmToken = token()

  // Written as the visitor, through RLS: the insert policy permits
  // `status = 'pending'` and nothing else, so this proves an anonymous
  // caller cannot create a pre-confirmed subscriber. Since 0080 (slice
  // e11) a visitor cannot write the token or the profile either: the
  // token is set below, as the server, so nobody signs up someone else's
  // address with a token of their own and confirms it unseen.
  //
  // Neither RETURNING nor ON CONFLICT is used here, and both omissions are
  // deliberate. Postgres needs a SELECT policy to return rows from an
  // INSERT, and it needs one again to inspect the conflicting row for ON
  // CONFLICT. anon has no SELECT policy at all — the list must not be
  // readable by visitors — so both would fail with a misleading "new row
  // violates row-level security policy". Catching the unique violation
  // keeps the table unreadable and still distinguishes new from existing.
  let inserted = true
  try {
    await asVisitor((c) =>
      c.query(
        `insert into newsletter_subscribers
           (email, audience, status, interests, source, source_detail)
         values ($1, $2, 'pending', $3, $4, $5)`,
        [input.email, input.audience, interests, input.source, input.sourceDetail ?? null],
      ),
    )
  } catch (error) {
    if (!isAlreadyExists(error)) throw error
    inserted = false
  }

  if (inserted) {
    const created = await asSystem(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `update newsletter_subscribers set confirm_token = $2 where email = $1 returning id`,
        [input.email, tokenDigest(confirmToken)],
      )
      return rows[0]!
    })
    await recordConsent(created.id, 'subscribed', ctx)
    // The dashboard counts sign-ups from events; nothing ever wrote one.
    await asSystem((c) =>
      c.query(`insert into events (name, props) values ('newsletter_subscribed', $1)`, [
        { audience: input.audience, source: input.source },
      ]),
    )
    await sendConfirmation(input.email, confirmToken)
    await asSystem((c) =>
      c.query(`update newsletter_subscribers set last_sent_at = now() where id = $1`, [created.id]),
    )
    return
  }

  // Address already known. A pending signup gets its confirmation resent —
  // people lose the first email — but not more than once per cooldown
  // window, see RESEND_COOLDOWN_MS above.
  const existing = await asSystem(async (c) => {
    const { rows } = await c.query<{
      id: string; status: string; confirm_token: string | null; last_sent_at: string | null
    }>(
      `select id, status, confirm_token, last_sent_at from newsletter_subscribers where email = $1`,
      [input.email],
    )
    return rows[0] ?? null
  })

  if (existing?.status !== 'pending') return

  if (existing.last_sent_at && Date.now() - new Date(existing.last_sent_at).getTime() < RESEND_COOLDOWN_MS) {
    return
  }

  // A new token every time (slice e11): only its digest is stored, so the
  // old one cannot be sent again, and the link that is out there stops
  // working once a newer one is.
  const resendToken = token()
  await asSystem((c) =>
    c.query(
      `update newsletter_subscribers set confirm_token = $2, last_sent_at = now() where id = $1`,
      [existing.id, tokenDigest(resendToken)],
    ),
  )
  await sendConfirmation(input.email, resendToken)
}

/**
 * Idempotent: confirming twice succeeds and writes no second event.
 *
 * Only a pending row is confirmed (slice 35b). An address that left the
 * list stays off it until its row is deleted, 30 days later
 * (purgeUnsubscribed): an old confirmation link, from the email that
 * first signed it up, must not quietly put it back. unsubscribe() also
 * drops the token, so such a link is simply unknown.
 */
export async function confirm(confirmToken: string): Promise<'confirmed' | 'unknown'> {
  const row = await asSystem(async (c) => {
    const { rows } = await c.query<{ id: string; status: string; expired: boolean }>(
      `select id, status,
              coalesce(last_sent_at, created_at) < now() - make_interval(days => $3) as expired
         from newsletter_subscribers
        where confirm_token = $1
           -- A token stored in plain text before 0080 is 48 characters; a
           -- digest is 64, so a digest read from the table never matches
           -- as if it were a token.
           or (char_length($2) = 48 and confirm_token = $2)`,
      [tokenDigest(confirmToken), confirmToken, CONFIRM_TOKEN_DAYS],
    )
    return rows[0] ?? null
  })

  if (!row) return 'unknown'
  if (row.status === 'confirmed') return 'confirmed'
  if (row.status !== 'pending') return 'unknown'
  // An old link (slice e11): signing up again sends a fresh one.
  if (row.expired) return 'unknown'

  // `and status = 'pending'`: an unsubscribe that lands between the read
  // above and this write wins.
  const { rowCount } = await asSystem((c) =>
    c.query(
      `update newsletter_subscribers
          set status = 'confirmed', confirmed_at = now(), unsubscribed_at = null
        where id = $1 and status = 'pending'`,
      [row.id],
    ),
  )
  if (!rowCount) return 'unknown'
  await recordConsent(row.id, 'confirmed', {})
  return 'confirmed'
}

/** One click, no sign-in. Requiring a login to leave is how a list becomes
 *  a spam complaint. */
export async function unsubscribe(unsubToken: string): Promise<'unsubscribed' | 'unknown'> {
  const row = await asSystem(async (c) => {
    const { rows } = await c.query<{ id: string; status: string }>(
      `select id, status from newsletter_subscribers where unsubscribe_token = $1`,
      [unsubToken],
    )
    return rows[0] ?? null
  })

  if (!row) return 'unknown'
  if (row.status === 'unsubscribed') return 'unsubscribed'

  await asSystem((c) =>
    c.query(
      `update newsletter_subscribers
          set status = 'unsubscribed', unsubscribed_at = now(), confirmed_at = null, confirm_token = null
        where id = $1`,
      [row.id],
    ),
  )
  await recordConsent(row.id, 'unsubscribed', {})
  return 'unsubscribed'
}

/**
 * The daily job (app/api/cron/daily, slice 35b): deletes every row
 * unsubscribed more than 30 days ago, with its consent events
 * (purge_unsubscribed_newsletter(), 0067). Returns how many went. Safe
 * to run twice or on an empty table.
 */
export async function purgeUnsubscribed(): Promise<number> {
  return asSystem(async (c) =>
    (await c.query<{ n: number }>(`select purge_unsubscribed_newsletter() as n`)).rows[0]?.n ?? 0)
}

async function recordConsent(
  subscriberId: string,
  action: 'subscribed' | 'confirmed' | 'unsubscribed',
  ctx: RequestContext,
): Promise<void> {
  await asSystem((c) =>
    c.query(
      `insert into newsletter_consent_events
         (subscriber_id, action, consent_text, source_url, ip, user_agent)
       values ($1, $2, $3, $4, $5, $6)`,
      [subscriberId, action, CONSENT_TEXT, ctx.url ?? null, ctx.ip ?? null, ctx.userAgent ?? null],
    ),
  )
}

function siteUrl(): string {
  return site()
}

async function sendConfirmation(email: string, confirmToken: string): Promise<void> {
  await mailer().send({
    to: email,
    kind: 'marketing',
    subject: 'Confirme o seu email — NGUEZA',
    text: [
      'Obrigado pelo seu interesse na NGUEZA.',
      '',
      'Para confirmar que este email é seu, abra esta ligação:',
      `${siteUrl()}/confirmar/${confirmToken}`,
      '',
      'Se não foi você, ignore esta mensagem. Não enviaremos mais nada.',
    ].join('\n'),
  })
}
