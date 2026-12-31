'use client'

import { lazy, Suspense, useEffect, useState } from 'react'

const Scripts = lazy(() => import('./TelemetryScripts'))

/**
 * The visit counters, fetched once the page has loaded and the browser is
 * idle, like Sentry (instrumentation-client.ts): they are for us, not for
 * the visitor, so they never share the line with what the visitor came to
 * see (slice 85). Both read the page's timings afterwards, from the
 * browser's own buffer; only a visit that leaves within the first moments
 * goes uncounted.
 */
export function Telemetry() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const go = () => { timer = setTimeout(() => setReady(true), 1) }
    const after = () => ('requestIdleCallback' in window ? window.requestIdleCallback(go, { timeout: 3000 }) : go())
    if (document.readyState === 'complete') after()
    else window.addEventListener('load', after, { once: true })
    return () => { window.removeEventListener('load', after); clearTimeout(timer) }
  }, [])
  return ready ? <Suspense fallback={null}><Scripts /></Suspense> : null
}
