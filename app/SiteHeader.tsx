import { Suspense } from 'react'
import { headers } from 'next/headers'
import { currentProfile, currentUser, pendingAcceptance } from '@/lib/auth'
import { ACCEPTANCE_PATH } from '@/lib/signup-acceptance'
import { myUnreadNotificationCount } from '@/lib/notifications'
import { footerLinks, type FooterLinks } from '@/lib/home'
import { MAX_TTL_MS, memo } from '@/lib/memo'
import { CONSENT_TEXT } from '@/lib/newsletter'
import { NEWSLETTER_PARAM, newsletterFrom, newsletterOutcome, type NewsletterOutcome } from '@/lib/newsletter-return'
import { Icon, ICON_INLINE, ICON_NAV } from './icons'
import { Logo } from './Logo'
import styles from './site.module.css'

/**
 * One header for every public page (slice 43, review R056). Before this,
 * each page drew its own "NGUEZA" link and nothing else: no way from a
 * booking to search, from search to help, or to see a new notification.
 *
 * Server-rendered, no client JavaScript: the phone menu is a <details>.
 * The account side streams in a Suspense boundary, so a signed-in
 * visitor's queries never hold up the page's first paint; a signed-out
 * visitor costs nothing (no session cookie, no database call).
 */

const NAV = [
  { href: '/procurar', label: 'Procurar', icon: 'search' },
  { href: '/pedir-orcamento', label: 'Pedir orçamento', icon: 'quote' },
  { href: '/registar-negocio', label: 'Registar negócio', icon: 'store' },
  { href: '/ajuda', label: 'Ajuda', icon: 'help' },
] as const

async function Account() {
  const user = await currentUser()
  if (!user) {
    // «Entrar» at every width (slice 43c): on a phone it used to live
    // nowhere, not even in the menu. Each page hides the link to itself.
    const path = (await headers()).get('x-pathname') ?? ''
    return (
      <>
        {path === '/entrar' ? null : <a className={styles.link} href="/entrar">Entrar</a>}
        {path === '/criar-conta' ? null : <a className={`${styles.link} ${styles.join}`} href="/criar-conta">Criar conta</a>}
      </>
    )
  }
  const profile = await currentProfile()
  if (!profile) {
    // On the few pages such an account may still open (the legal texts,
    // help), the way back to the one-time screen (slice 41c); nothing on
    // the screen itself, which has its own way out.
    if (await pendingAcceptance()) {
      const onScreen = (await headers()).get('x-pathname') === ACCEPTANCE_PATH
      return onScreen ? null : <a className={styles.cta} href={ACCEPTANCE_PATH}>Concluir registo</a>
    }
    return <a className={styles.link} href="/entrar">Entrar</a>
  }
  const unread = await myUnreadNotificationCount(profile.id).catch(() => 0)
  const initial = (profile.fullName ?? profile.email).trim().charAt(0).toUpperCase()
  return (
    <>
      {profile.role === 'admin' ? <a className={`${styles.link} ${styles.hideSm}`} href="/admin"><Icon name="shield" size={ICON_INLINE} />Admin</a> : null}
      {profile.role === 'provider' || profile.role === 'admin'
        ? <a className={`${styles.link} ${styles.hideSm}`} href="/painel"><Icon name="grid" size={ICON_INLINE} />Painel</a> : null}
      <a className={`${styles.link} ${styles.hideSm}`} href="/reservas"><Icon name="calendar" size={ICON_INLINE} />Reservas</a>
      {/* The name says what the badge shows (slice 73, WCAG 2.5.3): «9+»
          on the badge and «12» in the name did not match. */}
      <a className={`${styles.link} ${styles.bell}`} href="/conta/notificacoes"
         aria-label={unread ? `Notificações, ${unread > 9 ? '9+' : unread} por ler` : 'Notificações'}>
        <Icon name="bell" size={ICON_NAV} />
        {unread ? <span className={styles.badge}>{unread > 9 ? '9+' : unread}</span> : null}
      </a>
      <a className={styles.avatar} href="/conta" aria-label="A minha conta" title={profile.email}>{initial}</a>
    </>
  )
}

/** «Entrar» and «Criar conta» in the phone menu, only for a signed-out
 *  visitor (slice 43c); below 350 px the menu is where «Criar conta» is.
 *  currentUser() is cached per request, so this is the header's own
 *  session lookup, not a second one; a signed-out visitor costs nothing. */
async function MenuSignIn() {
  if (await currentUser()) return null
  const path = (await headers()).get('x-pathname') ?? ''
  return (
    <>
      {path === '/entrar' ? null : <a href="/entrar"><Icon name="user" size={ICON_INLINE} />Entrar</a>}
      {path === '/criar-conta' ? null : <a href="/criar-conta"><Icon name="plus" size={ICON_INLINE} />Criar conta</a>}
    </>
  )
}

/** The account rows in the phone menu, only once someone is signed in
 *  (slice 80): a visitor saw «As minhas reservas», «O meu negócio» and
 *  «A minha conta», three links that only lead back to /entrar. Same
 *  per-request session lookup as MenuSignIn. */
async function MenuAccount() {
  if (!(await currentUser())) return null
  return (
    <>
      <a href="/reservas"><Icon name="calendar" size={ICON_INLINE} />As minhas reservas</a>
      <a href="/painel"><Icon name="grid" size={ICON_INLINE} />O meu negócio</a>
      <a href="/conta"><Icon name="user" size={ICON_INLINE} />A minha conta</a>
    </>
  )
}

/** Signed-in areas with their own sidebar shell (slice 50; /admin since
 *  slice 27). The public header and footer step aside there. */
const DASHBOARD_PREFIXES = ['/admin', '/conta', '/painel', '/reservas']

export function isDashboardPath(path: string): boolean {
  return DASHBOARD_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))
}

/**
 * `ngz-site` marks the public header and footer. They are always in the
 * page, and globals.css hides them while a dashboard shell (`.ngz-dash`) is
 * on screen. The root layout is not drawn again when a form sends the
 * visitor from a public page to a dashboard or back (a booking request
 * lands on /reservas/…), so deciding here by the address left two headers
 * on one side and none on the other (slice 86).
 */
export async function SiteHeader() {
  const path = (await headers()).get('x-pathname') ?? ''
  return (
    <header className={`ngz-site ${styles.bar}`}>
      <div className={styles.inner}>
        <a className={styles.brand} href="/" aria-label="NGUEZA — início"><Logo height={21} /></a>
        <nav className={styles.nav} aria-label="Principal">
          {NAV.map((n) => (
            <a key={n.href} href={n.href} aria-current={path.startsWith(n.href) ? 'page' : undefined}>{n.label}</a>
          ))}
        </nav>
        <div className={styles.account}>
          <Suspense fallback={<a className={styles.link} href="/entrar">Entrar</a>}>
            <Account />
          </Suspense>
          {/* data-menu: the inline script in app/layout.tsx closes it on Escape. */}
          <details className={styles.menu} data-menu="">
            <summary aria-label="Menu"><Icon name="menu" size={ICON_NAV} /></summary>
            <div className={styles.sheet}>
              {NAV.map((n) => <a key={n.href} href={n.href}><Icon name={n.icon} size={ICON_INLINE} />{n.label}</a>)}
              <hr />
              <Suspense fallback={null}>
                <MenuSignIn />
              </Suspense>
              <Suspense fallback={null}>
                <MenuAccount />
              </Suspense>
            </div>
          </details>
        </div>
      </div>
    </header>
  )
}

/** What the footer says after its newsletter form was sent (slice 76). */
const NEWSLETTER_MESSAGE: Record<NewsletterOutcome, string> = {
  ok: 'Falta um passo: enviámos-lhe um email. Abra a ligação que está lá dentro para confirmar o endereço.',
  email: 'Escreva um endereço de email válido.',
  consentimento: 'Precisamos da sua autorização para lhe enviar novidades.',
  limite: 'Recebemos muitos pedidos deste endereço. Tente novamente daqui a uma hora.',
}

/** The footer's link groups that are not rows (plan §4.1). The legal
 *  group is links only: the texts are the owner's. */
const FOOTER_NGUEZA = [
  { href: '/ajuda', label: 'Ajuda' },
  { href: '/pedir-orcamento', label: 'Pedir orçamento' },
  { href: '/registar-negocio', label: 'Registar negócio' },
  { href: '/reservas', label: 'As minhas reservas' },
  { href: '/painel', label: 'O meu negócio' },
]
const FOOTER_LEGAL = [
  { href: '/termos', label: 'Termos' },
  { href: '/privacidade', label: 'Privacidade' },
  { href: '/cancelamento', label: 'Cancelamento' },
  { href: '/cookies', label: 'Cookies' },
  { href: '/regras-de-conteudo', label: 'Regras de conteúdo' },
  { href: '/condicoes-fornecedores', label: 'Condições para Fornecedores' },
]

function FooterGroup({ title, links }: { title: string; links: Array<{ href: string; label: string }> }) {
  if (!links.length) return null
  return (
    <div className={styles.footCol}>
      <h2>{title}</h2>
      <ul>
        {links.map((l) => <li key={l.href}><a href={l.href}>{l.label}</a></li>)}
      </ul>
    </div>
  )
}

const NO_ROWS: FooterLinks = { categories: [], zones: [] }

/**
 * The footer (slice 43; slice 76, plan §4.1): the darkest band, the
 * newsletter form, and four groups of 44 px links.
 *
 * «Categorias» and «Zonas» are rows with supply (lib/home.ts), read as
 * the visitor and memoised for at most five minutes, never named in code.
 * They are awaited here, not streamed behind a Suspense boundary: React
 * sends a streamed boundary as hidden HTML that only an inline script
 * reveals, so without JavaScript (proxy and data-saver browsers) the two
 * groups never appeared, even with a warm memo. The read runs alongside
 * the page's own; on a memo miss (a cold instance, then once every five
 * minutes) a page that reads nothing else waits for one small query. A
 * footer that cannot read its rows shows the rest.
 *
 * The newsletter is a plain form POST to /api/novidades: it works the
 * same with or without JavaScript, records the stored CONSENT_TEXT
 * unchanged, and comes back to this page with the outcome in
 * `?novidades=`.
 */
export async function SiteFooter() {
  const h = await headers()
  const requestUrl = h.get('x-url')
  const outcome = newsletterOutcome(requestUrl)
  const links = await memo('footer:links', MAX_TTL_MS, footerLinks).catch(() => NO_ROWS)
  return (
    <footer className={`ngz-site ${styles.foot}`}>
      <div className={styles.footInner}>
        <div className={styles.footIntro}>
          <p className={styles.footBrand}><Logo height={26} onDark /><span className={styles.hidden}>NGUEZA</span></p>
          <p className={styles.footLede}>
            Serviços em Luanda, com preços, fotografias e disponibilidade antes de se deslocar.
          </p>
        </div>
        <form className={styles.news} id={NEWSLETTER_PARAM} method="post" action="/api/novidades">
          <h2 className={styles.newsTitle}><label htmlFor="novidades-email">Receba as novidades da NGUEZA por email</label></h2>
          {outcome ? (
            <p className={outcome === 'ok' ? styles.newsOk : styles.newsError} role={outcome === 'ok' ? 'status' : 'alert'}>
              {NEWSLETTER_MESSAGE[outcome]}
            </p>
          ) : null}
          <input type="hidden" name="from" value={newsletterFrom(requestUrl)} />
          <div className={styles.newsRow}>
            <input className={styles.newsInput} id="novidades-email" type="email" name="email" required
                   autoComplete="email" inputMode="email" placeholder="nome@exemplo.ao" maxLength={254} />
            <button className={styles.newsSubmit} type="submit">Subscrever</button>
          </div>
          {/* The box sits inside its label, so the whole row (44 px or
              more) is the tap target, not the 24 px box alone. */}
          <label className={styles.newsConsent} htmlFor="novidades-consent">
            <input type="checkbox" id="novidades-consent" name="consent" required />
            <span>{CONSENT_TEXT}</span>
          </label>
        </form>
        <nav className={styles.footNav} aria-label="Rodapé">
          <FooterGroup title="Categorias" links={links.categories} />
          <FooterGroup title="Zonas" links={links.zones} />
          <FooterGroup title="NGUEZA" links={FOOTER_NGUEZA} />
          <FooterGroup title="Legal" links={FOOTER_LEGAL} />
        </nav>
        <div className={styles.footBase}>
          <span>NGUEZA · Luanda, Angola</span>
          <span>Pagamentos feitos directamente ao parceiro. A NGUEZA nunca recebe o seu dinheiro.</span>
        </div>
      </div>
    </footer>
  )
}
