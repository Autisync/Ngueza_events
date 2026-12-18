import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import { Analytics } from '@vercel/analytics/next'
import { SpeedInsights } from '@vercel/speed-insights/next'
import { preconnect } from 'react-dom'
import { optionalEnv, siteUrl } from '@/lib/env'
import { redirectIfPendingAcceptance } from '@/lib/auth'
import { isAcceptanceExempt } from '@/lib/signup-acceptance'
import './globals.css'
import { isDashboardPath, SiteFooter, SiteHeader } from './SiteHeader'
import site from './site.module.css'

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: {
    default: 'NGUEZA — encontre e reserve espaços para o seu evento',
    template: '%s · NGUEZA',
  },
  description:
    'Salões de festas, casas de eventos e salas de conferência em Luanda. ' +
    'Veja preços, fotografias e datas disponíveis antes de se deslocar.',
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
  themeColor: '#0b4f8f',
}

/** Where photos come from (the image Worker, or imgproxy locally). */
function photoOrigin(): string | null {
  const url = optionalEnv('IMAGES_PUBLIC_URL') ?? optionalEnv('IMGPROXY_PUBLIC_URL')
  try { return url ? new URL(url).origin : null } catch { return null }
}

// The page loader's switch (slice 51; the bar itself is in globals.css).
// Same-origin links and form posts only; a new tab, a download, a
// modified click or a jump within the page shows nothing. `pageshow`
// clears it when the back button restores a page from memory.
const LOADER = `(function(){var d=document.documentElement;function on(){d.classList.add('ngz-loading')}
document.addEventListener('click',function(e){if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a||(a.target&&a.target!=='_self')||a.hasAttribute('download'))return;
var u=new URL(a.href,location.href);if(u.origin!==location.origin)return;
if(u.pathname===location.pathname&&u.search===location.search&&u.hash)return;on()});
document.addEventListener('submit',function(e){if(!e.defaultPrevented)on()});
addEventListener('pageshow',function(){d.classList.remove('ngz-loading')})})();`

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
    <html lang="pt-AO">
      <body>
        {/* A constant, not user data: safe under the CSP's 'unsafe-inline'. */}
        <script dangerouslySetInnerHTML={{ __html: LOADER }} />
        {/* Keyboard and screen-reader users skip the header (slice 49, review R056). */}
        <a className={site.skip} href="#conteudo">Saltar para o conteúdo</a>
        <SiteHeader />
        <div id={dashboard ? undefined : 'conteudo'} tabIndex={dashboard ? undefined : -1}
             className={site.content}>{children}</div>
        <SiteFooter />
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  )
}
