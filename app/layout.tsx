import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import { preconnect, preload } from 'react-dom'
import { optionalEnv, siteUrl } from '@/lib/env'
import { redirectIfPendingAcceptance } from '@/lib/auth'
import { isAcceptanceExempt } from '@/lib/signup-acceptance'
import './globals.css'
import { isDashboardPath, SiteFooter, SiteHeader } from './SiteHeader'
import site from './site.module.css'
import { Telemetry } from './Telemetry'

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

// The page loader's switch (slice 51; the bar itself is in globals.css).
// Same-origin links and form posts only; a new tab, a download, a
// modified click or a jump within the page shows nothing. `pageshow`
// clears it when the back button restores a page from memory.
// A form that really posts (no handler took it over: the check runs after
// the event, once React has had its turn) is marked aria-busy, so a second
// tap sends nothing (globals.css); `pageshow` clears that too. Escape
// closes the phone menu and gives focus back to its button (slice 80).
// .ngz-pronta says the first screen has fully arrived (or 3 s have gone by):
// pictures a phone cannot see yet wait for it (page.module.css, slice 85).
const LOADER = `(function(){var d=document.documentElement;function on(){d.classList.add('ngz-loading')}
document.addEventListener('click',function(e){if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a||(a.target&&a.target!=='_self')||a.hasAttribute('download'))return;
var u=new URL(a.href,location.href);if(u.origin!==location.origin)return;
if(u.pathname===location.pathname&&u.search===location.search&&u.hash)return;on()});
document.addEventListener('submit',function(e){if(e.defaultPrevented)return;on();var f=e.target;
setTimeout(function(){if(!e.defaultPrevented&&f.setAttribute)f.setAttribute('aria-busy','true')},0)});
document.addEventListener('keydown',function(e){if(e.key!=='Escape')return;var m=document.querySelector('details[open][data-menu]');
if(m){m.removeAttribute('open');var s=m.querySelector('summary');if(s)s.focus()}});
function pronta(){d.classList.add('ngz-pronta')}
addEventListener('load',pronta);setTimeout(pronta,3000);
addEventListener('pageshow',function(){d.classList.remove('ngz-loading');
document.querySelectorAll('form[aria-busy]').forEach(function(f){f.removeAttribute('aria-busy')})})})();`

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Photos live on another origin. Opening that connection while the HTML is
  // still arriving took the supplier page's hero photo off the critical path:
  // on a phone the DNS + TLS handshake cost more than the image itself.
  const photos = photoOrigin()
  // The one title face (slice 85), asked for with the HTML so the H1 rarely swaps.
  preload('/fonts/sofia-sans-condensed-800.woff2', { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' })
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
      <body className={dashboard ? 'ngz-em-painel' : undefined}>
        {/* A constant, not user data: safe under the CSP's 'unsafe-inline'. */}
        <script dangerouslySetInnerHTML={{ __html: LOADER }} />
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
