/**
 * What an error report may carry to Sentry (slice e11). Pure: it runs as
 * beforeSend in instrumentation.ts (server and edge) and in
 * instrumentation-client.ts, in the browser, before anything is sent.
 *
 * @sentry/nextjs parses the Cookie header into event.request.cookies even
 * with sendDefaultPii off, and its deny list matched "sid" but neither
 * ngz_at (the access token, with the email in its claims) nor ngz_rt (the
 * 30-day refresh token): every server error handed a replayable session to
 * whoever reads the Sentry project. It also copied every request header,
 * so proxy.ts's x-url carried the raw query (?token=, ?email=, ?next=)
 * that Sentry itself shows as [Filtered] in the url field.
 *
 * So, by allowlist rather than deny list:
 *   * cookies, the request body and the server environment are dropped;
 *   * only a few harmless headers are kept, the referer redacted;
 *   * the URL, query string and Next's request path go through
 *     lib/telemetry.ts redactUrl, the same rules as analytics (secret
 *     path segments, secret and redirect parameters, the fragment);
 *   * the person's IP address, email and username are dropped; the id
 *     (a uuid, when set) is kept;
 *   * URLs in breadcrumbs are redacted the same way.
 * tests/unit/sentry-scrub.test.ts holds each of these.
 */
import { redactUrl } from '@/lib/telemetry'

/** Request headers an error report may keep. Everything else (cookie,
 *  authorization, x-url, x-pathname, x-forwarded-*, x-real-ip, ...) goes. */
export const SENTRY_HEADER_ALLOWLIST: ReadonlySet<string> = new Set([
  'host', 'user-agent', 'accept', 'accept-language', 'content-type', 'content-length', 'referer',
])

const BASE = 'https://redact.invalid'

type Loose = Record<string, unknown>

const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v)

/** An absolute URL, redacted; a path (or path and query), redacted as a
 *  path; anything unreadable, null. */
function redactAny(raw: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return redactUrl(raw)
  const redacted = redactUrl(new URL(raw.startsWith('/') ? raw : `/${raw}`, BASE).toString())
  return redacted === null ? null : redacted.slice(BASE.length)
}

function redactQueryString(raw: unknown, path: string): string | undefined {
  let query: string
  if (typeof raw === 'string') query = raw.replace(/^\?/, '')
  else if (Array.isArray(raw)) query = new URLSearchParams(raw as Array<[string, string]>).toString()
  else if (isObject(raw)) query = new URLSearchParams(raw as Record<string, string>).toString()
  else return undefined
  if (!query) return undefined
  const redacted = redactUrl(`${BASE}${path}?${query}`)
  if (redacted === null) return undefined
  const at = redacted.indexOf('?')
  return at === -1 ? undefined : redacted.slice(at + 1)
}

function scrubRequest(request: Loose): void {
  delete request.cookies
  delete request.data
  delete request.env

  let path = '/'
  if (typeof request.url === 'string') {
    const url = redactAny(request.url)
    if (url === null) delete request.url
    else {
      request.url = url
      try { path = new URL(url, BASE).pathname } catch { /* keep '/' */ }
    }
  }
  if ('query_string' in request) {
    const query = redactQueryString(request.query_string, path)
    if (query === undefined) delete request.query_string
    else request.query_string = query
  }

  if (isObject(request.headers)) {
    const kept: Record<string, string> = {}
    for (const [name, value] of Object.entries(request.headers)) {
      const key = name.toLowerCase()
      if (!SENTRY_HEADER_ALLOWLIST.has(key) || typeof value !== 'string') continue
      if (key === 'referer') {
        const referer = redactAny(value)
        if (referer !== null) kept[name] = referer
      } else {
        kept[name] = value
      }
    }
    request.headers = kept
  }
}

function scrubBreadcrumbs(breadcrumbs: unknown): void {
  if (!Array.isArray(breadcrumbs)) return
  for (const crumb of breadcrumbs) {
    if (!isObject(crumb) || !isObject(crumb.data)) continue
    for (const key of ['url', 'from', 'to']) {
      const value = crumb.data[key]
      if (typeof value !== 'string') continue
      const redacted = redactAny(value)
      if (redacted === null) delete crumb.data[key]
      else crumb.data[key] = redacted
    }
  }
}

/** beforeSend (and beforeSendTransaction) for every Sentry runtime. */
export function scrubSentryEvent<T>(event: T): T {
  if (!isObject(event)) return event
  if (isObject(event.request)) scrubRequest(event.request)

  if (isObject(event.user)) {
    delete event.user.ip_address
    delete event.user.email
    delete event.user.username
  }

  const nextjs = isObject(event.contexts) && isObject(event.contexts.nextjs) ? event.contexts.nextjs : null
  if (nextjs && typeof nextjs.request_path === 'string') {
    const path = redactAny(nextjs.request_path)
    if (path === null) delete nextjs.request_path
    else nextjs.request_path = path
  }

  scrubBreadcrumbs(event.breadcrumbs)
  if (isObject(event.breadcrumbs)) scrubBreadcrumbs(event.breadcrumbs.values)
  return event
}
