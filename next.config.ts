import type { NextConfig } from 'next'
import { withSentryConfig } from '@sentry/nextjs/config'
import { MOVED } from './lib/redirects'

/** Origin only (`https://host`), or null for an unset/malformed URL —
 *  used to build connect-src/img-src without hardcoding a deployment's
 *  media host, since MEDIA_S3_PUBLIC_ENDPOINT and IMAGES_PUBLIC_URL /
 *  IMGPROXY_PUBLIC_URL vary by
 *  environment (§40's own self-hosted-media point). */
function origin(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * The direct-to-storage upload path (§40: PaymentProofUpload.tsx,
 * DocumentUpload.tsx both PUT straight to a presigned MinIO URL from the
 * browser) and supplier photos (SupplierCard.tsx's plain <img src>
 * pointing at the image Worker, or imgproxy locally) are the two places this app talks to a
 * same-origin-violating host on purpose. Sentry's ingest endpoint is the
 * third — without it in connect-src, the browser SDK's own error
 * reports get silently blocked by this exact policy.
 */
function contentSecurityPolicy(): string {
  // The host the browser PUTs presigned uploads to — the same variable
  // lib/media.ts presigns against. MINIO_PUBLIC_URL is the media stack's
  // own name for it (deploy/media), never set on the app, and reading it
  // here left connect-src without the media host in production.
  const media = origin(process.env.MEDIA_S3_PUBLIC_ENDPOINT || process.env.MINIO_PUBLIC_URL)
  // Photos come from the Cloudflare image Worker in production and from
  // imgproxy locally (lib/media.ts photoUrlBuilder picks the same way).
  const images = origin(process.env.IMAGES_PUBLIC_URL) ?? origin(process.env.IMGPROXY_PUBLIC_URL)
  const sentryDsn = process.env.NEXT_PUBLIC_SENTRY_DSN
  const sentryIngest = sentryDsn ? origin(`https://${new URL(sentryDsn).host}`) : null
  // @vercel/analytics and @vercel/speed-insights are same-origin in
  // production (/_vercel/insights/script.js, proxied by the platform)
  // but load their script from va.vercel-scripts.com in dev mode only
  // (isDevelopment() in their own source) — without this, every local
  // page load throws two CSP violations for a script that was never
  // going to report real events from a developer's machine anyway.
  const vercelDevScripts = process.env.NODE_ENV !== 'production' ? 'https://va.vercel-scripts.com' : null
  // Next/Turbopack's own dev-mode tooling (HMR's error overlay
  // reconstructing stack traces across environments) calls eval() —
  // React's own warning is explicit that production never does. Dev-only,
  // so production keeps the tighter policy.
  const devEval = process.env.NODE_ENV !== 'production' ? "'unsafe-eval'" : null

  const connectSrc = ["'self'", media, sentryIngest].filter(Boolean).join(' ')
  const imgSrc = ["'self'", 'data:', images].filter(Boolean).join(' ')

  return [
    "default-src 'self'",
    // Verified live before shipping without it: a plain `script-src
    // 'self'` breaks hydration outright — Next.js injects its own
    // inline bootstrap/streaming-payload <script> tags into every page,
    // and CSP has no way to allow "scripts the framework wrote" without
    // either 'unsafe-inline' or per-request nonces threaded through
    // middleware into the root layout. Nonces are the fully-correct
    // answer and worth doing later; 'unsafe-inline' is the pragmatic one
    // now. That makes every inline <script> trusted, so the one place
    // this app writes one — the supplier page's JSON-LD, which carries
    // supplier-typed text — MUST go through jsonForScript() (lib/safe.ts).
    // Plain JSON.stringify does not escape '<', and a description holding
    // "</script><script>…" ran as script for every visitor until it did.
    `script-src 'self' 'unsafe-inline'${vercelDevScripts ? ` ${vercelDevScripts}` : ''}${devEval ? ` ${devEval}` : ''}`,
    // Same reasoning as script-src: Next.js and React both set inline
    // `style=""` attributes for dynamic styling (this codebase's admin
    // pages do it directly too), and style-src's real XSS surface is
    // narrower than script-src's regardless.
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSrc}`,
    "font-src 'self'",
    `connect-src ${connectSrc}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')
}

/** Browser features this site never uses, denied to itself and to any
 *  frame (slice e11). Exported for tests/unit/security-headers.test.ts. */
export const PERMISSIONS_POLICY = [
  'camera=()', 'microphone=()', 'geolocation=()', 'payment=()', 'usb=()', 'serial=()', 'bluetooth=()',
  'hid=()', 'midi=()', 'magnetometer=()', 'gyroscope=()', 'accelerometer=()', 'display-capture=()',
].join(', ')

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,

  // §41, §42 — most users arrive on a phone, on mobile data they pay for.
  // Keeping the payload small is a product requirement, not an optimisation.
  experimental: {
    optimizePackageImports: [],
    // The default merges every dashboard's styles into a sheet the public
    // pages load too (12 KB they never use, before the first paint). This
    // groups styles by which routes use them (slice 85).
    cssChunking: { type: 'graph', requestCost: 120000, weightDistribution: 0.3 },
  },

  async redirects() {
    return [...MOVED]
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: contentSecurityPolicy() },
          // Slice e11: no page here uses a camera, microphone, location,
          // payment or device API, so none may — nor anything embedded.
          // (A photo upload's <input type="file"> is a file picker, not
          // the camera API, and keeps working.)
          { key: 'Permissions-Policy', value: PERMISSIONS_POLICY },
          // 2 years, subdomains included. No `preload` — submitting to the
          // browser preload list is close to a one-way door (slow to
          // reverse if this domain ever needs to serve plain HTTP for any
          // reason), and that's a call for NGUEZA to make deliberately,
          // not a default this file should reach for on its own.
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
        ],
      },
    ]
  },
}

export default withSentryConfig(config, {
  silent: true,
})
