'use client'

import { Analytics } from '@vercel/analytics/next'
import { SpeedInsights } from '@vercel/speed-insights/next'
import { redactTelemetry } from '@/lib/telemetry'

/**
 * Vercel Web Analytics and Speed Insights, with every URL redacted in the
 * browser before it is sent (lib/telemetry.ts, slice 58b): no token, code,
 * session fragment or administrator search ever reaches the dashboards.
 * A client component because beforeSend is a function, which a server
 * component cannot pass down.
 */
export default function TelemetryScripts() {
  return (
    <>
      <Analytics beforeSend={redactTelemetry} />
      <SpeedInsights beforeSend={redactTelemetry} />
    </>
  )
}
