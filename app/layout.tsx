import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import localFont from 'next/font/local'
import { preconnect } from 'react-dom'
import { optionalEnv, siteUrl } from '@/lib/env'
import { redirectIfPendingAcceptance } from '@/lib/auth'
import { isAcceptanceExempt } from '@/lib/signup-acceptance'
import './globals.css'
import { isDashboardPath, SiteFooter, SiteHeader } from './SiteHeader'
import site from './site.module.css'
import { PageLoader } from './PageLoader'
import { Telemetry } from './Telemetry'

/**
 * The one typeface (slice 93), 400 to 800, built by scripts/build-font.py.
 * Through next/font and not from public/: the file then has a name of its
 * own, is asked for with the HTML, and is kept by the phone for a year
 * instead of being checked again on every page. The stand-in until it
 * arrives is 'Ngz Recurso' in app/globals.css, which Android has too.
 */
const sofia = localFont({
  src: './sofia-sans.woff2', weight: '400 800', display: 'swap', variable: '--fonte-ficheiro', adjustFontFallback: false,
})

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: {
    default: 'NGUEZA — encontre e reserve serviços em Angola',
    template: '%s · NGUEZA',
  },
  description:
    'Do salão de festas ao canalizador: parceiros verificados em Luanda. ' +
    'Veja preços, fotografias e disponibilidade e reserve sem se deslocar.',
  openGraph: {
    type: 'website',
    locale: 'pt_AO',
    siteName: 'NGUEZA',
  },
  robots: { index: true, follow: true },
  // app/manifest.ts covers Android/Chrome's install prompt. iOS ignores
  // the manifest for "Adicionar ao ecrã principal" and needs these
  // instead — apple-touch-icon comes from app/apple-icon.tsx.
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'NGUEZA',
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0a56c4',
}

/** Where photos come from (the image Worker, or imgproxy locally). */
function photoOrigin(): string | null {
  const url = optionalEnv('IMAGES_PUBLIC_URL') ?? optionalEnv('IMGPROXY_PUBLIC_URL')
  try { return url ? new URL(url).origin : null } catch { return null }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Photos live on another origin. Opening that connection while the HTML is
  // still arriving took the supplier page's hero photo off the critical path:
  // on a phone the DNS + TLS handshake cost more than the image itself.
  const photos = photoOrigin()
  if (photos) preconnect(photos)

  const path = (await headers()).get('x-pathname') ?? ''
  // An account that has not yet accepted the terms and stated it is 18 or
  // over sees the one-time screen before any other page (slice 41c). A
  // signed-out visitor costs nothing here (no session cookie, no query);
  // a signed-in one's answer is the header's, memoised per request.
  if (!isAcceptanceExempt(path)) await redirectIfPendingAcceptance()

  // In a dashboard the skip link must pass the sidebar too, so the shell's
  // own content area takes the target (app/dash/DashShell.tsx).
  const dashboard = isDashboardPath(path)
  return (
    <html lang="pt-AO" className={sofia.variable}>
      <body className={dashboard ? 'ngz-em-painel' : undefined}>
        <PageLoader />
        {/* Keyboard and screen-reader users skip the header (slice 49, review R056). */}
        <a className={site.skip} href="#conteudo">Saltar para o conteúdo</a>
        <SiteHeader />
        <div id={dashboard ? undefined : 'conteudo'} tabIndex={dashboard ? undefined : -1}
             className={dashboard ? undefined : site.content}>{children}</div>
        <SiteFooter />
        {/* Analytics and Speed Insights, URLs redacted first (slice 58b). */}
        <Telemetry />
      </body>
    </html>
  )
}
