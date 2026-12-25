import * as Sentry from '@sentry/nextjs'
import { scrubSentryEvent } from '@/lib/sentry-scrub'

/**
 * Server and edge runtimes both load this file; `register()` only runs
 * the init matching whichever one is actually executing. Same no-op-
 * without-a-DSN behavior as instrumentation-client.ts — see there for
 * why. Server-side there is no client-bundle budget to protect, but
 * tracing stays off anyway: this app's own request logging (proxy.ts,
 * the audit_log table) already covers what tracing would duplicate, and
 * turning it on later is a one-line change if the noise turns out to be
 * worth it.
 */
/**
 * Every event goes through scrubSentryEvent (slice e11): without it, a
 * server error carried the person's session cookies (ngz_at, ngz_rt) and
 * proxy.ts's x-url header with the raw query. Exported for
 * tests/unit/sentry-scrub.test.ts, which runs a real event through it.
 */
export const sentryOptions = (dsn: string | undefined, enabled: boolean) => ({
  dsn,
  tracesSampleRate: 0,
  enabled,
  // Cookies and bodies are not even collected; beforeSend removes the rest.
  dataCollection: { userInfo: false, cookies: false, httpBodies: [] },
  beforeSend: scrubSentryEvent,
  beforeSendTransaction: scrubSentryEvent,
})

export async function register(): Promise<void> {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN?.trim() || undefined
  const enabled = process.env.NODE_ENV === 'production'

  if (process.env.NEXT_RUNTIME === 'nodejs') {
    Sentry.init(sentryOptions(dsn, enabled))
  }

  if (process.env.NEXT_RUNTIME === 'edge') {
    Sentry.init(sentryOptions(dsn, enabled))
  }
}

export const onRequestError = Sentry.captureRequestError
