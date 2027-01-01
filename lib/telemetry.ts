/**
 * What Vercel Web Analytics and Speed Insights may record of a URL
 * (slice 58b). Client-safe and pure: app/Telemetry.tsx passes
 * redactTelemetry to both as beforeSend, so it runs in the browser before
 * anything is sent.
 *
 * Both record the page's full URL. Some NGUEZA URLs carry a secret, and a
 * secret in a third party's dashboard can be replayed by whoever reads it:
 *   * a path segment: /confirmar/<token> (confirms a newsletter address)
 *     and /cancelar/<token> (unsubscribes it);
 *   * a query parameter: /denunciar/confirmar?token=… (files a visitor's
 *     report), and anything an identity provider may put there (?code= of
 *     a PKCE sign-in, ?token_hash=…);
 *   * the fragment: Supabase delivers sessions as #access_token=…&
 *     refresh_token=… to /nova-palavra-passe (password recovery),
 *     /auth/google (Google sign-in) and, for an email confirmation, the
 *     site root;
 *   * a redirect parameter (?next=…) whose value is one of the above.
 * The administrator's pages also carry people's data in the query (the
 * console's search by email or phone, a list's cursor), and their query
 * says nothing analytics needs.
 *
 * So: the fragment is always dropped; a secret segment becomes its route
 * name ([token]); a secret parameter's value becomes "redacted"; a
 * redirect parameter is redacted as a URL of its own; an /admin page
 * keeps no query. A URL that cannot be read is not sent at all.
 *
 * tests/unit/telemetry.test.ts holds this list to app/: every dynamic
 * route segment and every query parameter the code writes must be
 * classified, so a new token route fails the build until it is.
 */

/** Routes whose dynamic segment is a secret, as app/ names them. */
export const SECRET_ROUTES = ['/confirmar/[token]', '/cancelar/[token]'] as const

/** Query parameters whose value is a secret (or a person's address). */
export const SECRET_PARAMS: ReadonlySet<string> = new Set([
  'token', 'token_hash', 'code', 'state', 'nonce', 'otp',
  'access_token', 'refresh_token', 'id_token', 'provider_token', 'provider_refresh_token',
  'key', 'api_key', 'apikey', 'secret', 'signature', 'sig', 'password',
  'email',
  // What someone types into the search on /ajuda (slice 90): free text, and
  // often about one booking or one person.
  'q',
])

/** Query parameters whose value is itself a URL or path in this site. */
export const REDIRECT_PARAMS: ReadonlySet<string> = new Set([
  'next', 'redirect', 'redirect_to', 'redirect_uri', 'return_to', 'returnto',
])

/** Pages whose whole query is dropped: an administrator's searches and
 *  cursors are people's data, and say nothing analytics needs. */
const QUERYLESS_PREFIXES = ['/admin']

const REDACTED = 'redacted'

const SECRET_ROUTE_PARTS = SECRET_ROUTES.map((route) => route.split('/'))

function redactPath(pathname: string): string {
  const parts = pathname.split('/')
  for (const route of SECRET_ROUTE_PARTS) {
    if (parts.length < route.length) continue
    const matches = route.every((part, i) => part.startsWith('[') || part === parts[i])
    if (!matches) continue
    return route.map((part, i) => (part.startsWith('[') ? part : parts[i]))
      .concat(parts.slice(route.length)).join('/')
  }
  return pathname
}

function redactQuery(params: URLSearchParams, depth: number): string {
  const out = new URLSearchParams()
  for (const [name, value] of params) {
    const key = name.toLowerCase()
    if (SECRET_PARAMS.has(key)) out.append(name, REDACTED)
    else if (REDIRECT_PARAMS.has(key)) out.append(name, redactRelative(value, depth + 1))
    else out.append(name, value)
  }
  const query = out.toString()
  return query ? `?${query}` : ''
}

const BASE = 'https://redact.invalid'

function redactParsed(url: URL, depth: number): { path: string; query: string } {
  const path = redactPath(url.pathname)
  const queryless = QUERYLESS_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))
  return { path, query: queryless ? '' : redactQuery(url.searchParams, depth) }
}

/** A redirect parameter's value: a path (or URL) redacted the same way.
 *  Past a few levels of nesting, or unreadable, it is dropped whole. */
function redactRelative(value: string, depth: number): string {
  if (depth > 3) return REDACTED
  try {
    const url = new URL(value, BASE)
    const { path, query } = redactParsed(url, depth)
    return url.origin === BASE ? `${path}${query}` : `${url.origin}${path}${query}`
  } catch {
    return REDACTED
  }
}

/** The URL as it may leave the browser, or null when it cannot be read
 *  (then nothing is sent). */
export function redactUrl(raw: string): string | null {
  try {
    const url = new URL(raw)
    const { path, query } = redactParsed(url, 0)
    return `${url.origin}${path}${query}`
  } catch {
    return null
  }
}

/** beforeSend for both <Analytics> and <SpeedInsights>. */
export function redactTelemetry<T extends { url: string }>(event: T): T | null {
  const url = redactUrl(event.url)
  return url === null ? null : { ...event, url }
}
