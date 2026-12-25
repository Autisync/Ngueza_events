import { safeNext } from '@/lib/safe'

/**
 * Where the footer's newsletter form sends a visitor back to (slice 76).
 *
 * Pure and browser-safe: URLs only, no secret, no database. The form posts
 * the page it was on (`from`); the action answers with a redirect to that
 * same page plus `?novidades=<outcome>#novidades`, and the footer reads
 * the outcome off the request URL to say what happened, without
 * JavaScript. `from` goes through safeNext, so the redirect can only ever
 * land on this site.
 */

export type NewsletterOutcome = 'ok' | 'email' | 'consentimento' | 'limite'

const OUTCOMES: readonly NewsletterOutcome[] = ['ok', 'email', 'consentimento', 'limite']

/** The query parameter and the footer form's id. */
export const NEWSLETTER_PARAM = 'novidades'

const BASE = 'https://ngueza.invalid'

/** The same page with the outcome, anchored at the footer form. */
export function newsletterReturn(from: string, outcome: NewsletterOutcome): string {
  const url = new URL(safeNext(from, '/'), BASE)
  url.searchParams.set(NEWSLETTER_PARAM, outcome)
  url.hash = NEWSLETTER_PARAM
  return url.pathname + url.search + url.hash
}

/**
 * The page a footer sign-up came from, as it goes into the consent trail
 * (newsletter_consent_events.source_url, a permanent table admins read):
 * the first path segment only. Some public pages carry a bearer token in
 * their path (/confirmar/<token>, /cancelar/<token>): the whole path
 * would put a working unsubscribe link in the audit trail. The query goes
 * too: a search's filters are not consent evidence.
 */
export function newsletterSource(from: string): string {
  const { pathname } = new URL(safeNext(from, '/'), BASE)
  const first = pathname.split('/').find(Boolean)
  return first ? `/${first}` : '/'
}

/** The page the footer is drawn on (path and query, without an earlier
 *  outcome), for the form's hidden `from`. */
export function newsletterFrom(requestUrl: string | null | undefined): string {
  const url = new URL(safeNext(requestUrl ?? '/', '/'), BASE)
  url.searchParams.delete(NEWSLETTER_PARAM)
  return url.pathname + url.search
}

/** The outcome the request URL carries, if it is one this form gives. */
export function newsletterOutcome(requestUrl: string | null | undefined): NewsletterOutcome | null {
  const value = new URL(safeNext(requestUrl ?? '/', '/'), BASE).searchParams.get(NEWSLETTER_PARAM)
  return (OUTCOMES as readonly string[]).includes(value ?? '') ? (value as NewsletterOutcome) : null
}

/**
 * Whether a page's search params are the footer form's way back. That
 * render is the same visit as the one before it: a page that records
 * something per view (a search, a profile view) skips it, or the demand
 * signal and the view counts would count the visit twice.
 */
export function isNewsletterReturn(params: Record<string, string | string[] | undefined>): boolean {
  const raw = params[NEWSLETTER_PARAM]
  const value = Array.isArray(raw) ? raw[0] : raw
  return (OUTCOMES as readonly string[]).includes(value ?? '')
}
