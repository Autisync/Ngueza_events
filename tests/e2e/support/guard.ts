/**
 * The browser suite's safety catch (slice 73, decision 8).
 *
 * The suite signs people in with tokens it mints itself and writes
 * sessions straight into auth.sessions, standing in for Supabase Auth. That
 * is only acceptable against a database on this machine and an auth URL the
 * suite itself serves. Everything here is pure so the unit tests can prove
 * each refusal without starting anything.
 */

const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export class GuardError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GuardError'
  }
}

/** The host a postgres URL connects to; '' when it names none (a unix
 *  socket, which is local by definition). Throws on a URL that is not one. */
export function databaseHost(databaseUrl: string): string {
  let url: URL
  try {
    url = new URL(databaseUrl)
  } catch {
    throw new GuardError('DATABASE_URL is not a URL')
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new GuardError(`DATABASE_URL must be a postgresql:// URL, not ${url.protocol}`)
  }
  // ?host=/tmp (a socket directory) overrides the authority; a socket is local.
  const hostParam = url.searchParams.get('host')
  if (hostParam !== null) return hostParam.startsWith('/') ? '' : hostParam
  return url.hostname
}

/** Refuses anything but a database on this machine. */
export function assertLocalDatabase(databaseUrl: string | undefined): void {
  if (!databaseUrl) {
    throw new GuardError('DATABASE_URL is not set: the suite needs the seeded local database')
  }
  const host = databaseHost(databaseUrl)
  if (host !== '' && !LOCAL_DB_HOSTS.has(host)) {
    throw new GuardError(`DATABASE_URL points at ${host}; the browser suite runs only against a local database`)
  }
}

/** Refuses an auth URL other than the suite's own JWKS server on 127.0.0.1. */
export function assertLocalAuth(authUrl: string): void {
  let url: URL
  try {
    url = new URL(authUrl)
  } catch {
    throw new GuardError('the auth URL is not a URL')
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) {
    throw new GuardError(`the auth URL must be http://127.0.0.1:<port>, the suite's own JWKS server, not ${authUrl}`)
  }
}

/**
 * Environment names the server under test must never receive a value for:
 * live Supabase, Google, mail, payments, error reporting. Matched on the
 * name, so a new SMTP_* or GOOGLE_* variable is covered without editing
 * this list.
 */
const FORBIDDEN = [
  /SERVICE_ROLE/, /^SMTP_/, /^GOOGLE_/, /^RESEND_/, /SENTRY/, /^MIGRATION_DATABASE_URL$/,
  /SECRET/, /^MEDIA_(ACCESS|SECRET)_/, /^IMGPROXY_(KEY|SALT)$/, /^IMAGES_KEY$/,
]

export const isForbiddenName = (name: string): boolean => FORBIDDEN.some((re) => re.test(name))

/**
 * The exact environment `next start` runs with: a few process basics, then
 * every variable the app reads set to '' (Next's .env loader never
 * overrides a variable that is already set, even to '', so a developer's
 * .env.local cannot fill them in), then the suite's own values. Throws if
 * an override would hand the server a forbidden value.
 */
export function serverEnv(opts: {
  appVariables: Iterable<string>
  overrides: Record<string, string>
  base?: Record<string, string | undefined>
}): Record<string, string> {
  const base = opts.base ?? {}
  const env: Record<string, string> = {}
  // USER and LOGNAME: pg's default role for a URL without one.
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'SystemRoot']) {
    const v = base[key]
    if (v) env[key] = v
  }
  for (const name of opts.appVariables) env[name] = ''
  for (const [name, value] of Object.entries(opts.overrides)) {
    if (value !== '' && isForbiddenName(name)) {
      throw new GuardError(`refusing to start the server with ${name} set`)
    }
    env[name] = value
  }
  assertLocalDatabase(env.DATABASE_URL)
  assertLocalAuth(env.NEXT_PUBLIC_SUPABASE_URL ?? '')
  return env
}

/**
 * Every environment variable the app's source reads, by name: direct
 * process.env.X reads and the env('X') / optionalEnv('X') helpers of
 * lib/env.ts.
 */
export function variablesReadBy(source: string): Set<string> {
  const names = new Set<string>()
  const patterns = [
    /process\.env\.([A-Z][A-Z0-9_]*)/g,
    /process\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g,
    /\b(?:env|optionalEnv|requiredEnv)\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g,
  ]
  for (const re of patterns) {
    for (const m of source.matchAll(re)) if (m[1]) names.add(m[1])
  }
  return names
}

/** A build made with a developer's .env.local carries its NEXT_PUBLIC_*
 *  values inlined, server bundles included (Next does this at build time):
 *  it would verify tokens against live Supabase, and a page error would be
 *  reported to live Sentry, whatever the suite sets at run time. */
export function liveServiceIn(text: string): string | null {
  const m = text.match(/https:\/\/[a-z0-9-]+\.supabase\.(?:co|in|net)\b|https:\/\/[a-z0-9]+@[a-z0-9.-]*ingest[a-z0-9.-]*\.sentry\.io/)
  return m ? m[0] : null
}
