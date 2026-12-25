import { NextResponse } from 'next/server'
import { subscribe, subscribeSchema } from '@/lib/newsletter'
import { newsletterReturn, newsletterSource, type NewsletterOutcome } from '@/lib/newsletter-return'
import { LIMITS, allow, clientIp } from '@/lib/rate-limit'
import { isSameOriginRequest } from '@/lib/safe'

export const dynamic = 'force-dynamic'

/**
 * The footer's newsletter form (slice 76, plan §4.1), on every public page.
 *
 * The same flow as the waitlist (app/actions.ts joinWaitlist): subscribe(),
 * the stored CONSENT_TEXT unchanged, the per-IP limit, a confirmation
 * email. A duplicate is answered exactly like a new address: subscribe()
 * catches the unique violation instead of reading the row back (anon has
 * no SELECT policy on newsletter_subscribers), resends a pending
 * confirmation at most once per cooldown, and never says whether an
 * address was already on the list.
 *
 * A plain HTML form POST, not a Server Action, on purpose. The footer is
 * in the root layout; after a Server Action, React navigates in place and
 * keeps the layout, so the footer would never show the outcome. A 303 to
 * the same page, `?novidades=<outcome>#novidades`, reloads it with or
 * without JavaScript, and the visitor is back where they were reading.
 */
export async function POST(request: Request): Promise<NextResponse> {
  // Server Actions get an Origin check from Next; a route handler does not.
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

  const form = await request.formData().catch(() => null)
  const from = String(form?.get('from') ?? '/')
  const back = (outcome: NewsletterOutcome) =>
    new NextResponse(null, { status: 303, headers: { Location: newsletterReturn(from, outcome) } })

  const parsed = subscribeSchema.safeParse({
    email: form?.get('email') ?? '',
    audience: 'client',
    source: 'footer',
    consent: form?.get('consent') === 'on',
  })
  if (!parsed.success) return back(parsed.error.issues[0]?.path[0] === 'consent' ? 'consentimento' : 'email')

  // Each sign-up sends an email: the waitlist's own per-IP limit (slice 33).
  const ip = clientIp(request.headers)
  if (!(await allow(LIMITS.waitlistIp, ip))) return back('limite')
  await subscribe(parsed.data, {
    ip,
    userAgent: request.headers.get('user-agent'),
    // Which part of the site, never the full path: /cancelar/<token> must
    // not leave a working link in the consent trail (newsletterSource).
    url: newsletterSource(from),
  })
  return back('ok')
}
