import { Suspense } from 'react'
import { headers } from 'next/headers'
import { currentProfile, currentUser, pendingAcceptance } from '@/lib/auth'
import { ACCEPTANCE_PATH } from '@/lib/signup-acceptance'
import { myUnreadNotificationCount } from '@/lib/notifications'
import { Icon, ICON_INLINE, ICON_NAV } from './icons'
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
        {path === '/criar-conta' ? null : <a className={`${styles.cta} ${styles.ctaWide}`} href="/criar-conta">Criar conta</a>}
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

/** Signed-in areas with their own sidebar shell (slice 50; /admin since
 *  slice 27). The public header and footer step aside there. */
const DASHBOARD_PREFIXES = ['/admin', '/conta', '/painel', '/reservas']

export function isDashboardPath(path: string): boolean {
  return DASHBOARD_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))
}

export async function SiteHeader() {
  const path = (await headers()).get('x-pathname') ?? ''
  if (isDashboardPath(path)) return null
  return (
    <header className={styles.bar}>
      <div className={styles.inner}>
        <a className={styles.brand} href="/" aria-label="NGUEZA — início"><Icon name="mark" size={ICON_NAV} />NGUEZA</a>
        <nav className={styles.nav} aria-label="Principal">
          {NAV.map((n) => (
            <a key={n.href} href={n.href} aria-current={path.startsWith(n.href) ? 'page' : undefined}>{n.label}</a>
          ))}
        </nav>
        <div className={styles.account}>
          <Suspense fallback={<a className={styles.link} href="/entrar">Entrar</a>}>
            <Account />
          </Suspense>
          <details className={styles.menu}>
            <summary aria-label="Menu"><Icon name="menu" size={ICON_NAV} /></summary>
            <div className={styles.sheet}>
              {NAV.map((n) => <a key={n.href} href={n.href}><Icon name={n.icon} size={ICON_INLINE} />{n.label}</a>)}
              <hr />
              <Suspense fallback={null}>
                <MenuSignIn />
              </Suspense>
              <a href="/reservas"><Icon name="calendar" size={ICON_INLINE} />As minhas reservas</a>
              <a href="/painel"><Icon name="grid" size={ICON_INLINE} />O meu negócio</a>
              <a href="/conta"><Icon name="user" size={ICON_INLINE} />A minha conta</a>
            </div>
          </details>
        </div>
      </div>
    </header>
  )
}

export async function SiteFooter() {
  const path = (await headers()).get('x-pathname') ?? ''
  if (isDashboardPath(path)) return null
  return (
    <footer className={styles.foot}>
      <div className={styles.footInner}>
        <div>
          <p className={styles.footBrand}>NGUEZA</p>
          <p className={styles.footLede}>
            Serviços em Luanda, do salão de festas ao canalizador — com preços, fotografias e
            disponibilidade antes de se deslocar.
          </p>
        </div>
        <div className={styles.footCol}>
          <h2>Clientes</h2>
          <ul>
            <li><a href="/procurar">Procurar</a></li>
            <li><a href="/pedir-orcamento">Pedir orçamento</a></li>
            <li><a href="/reservas">As minhas reservas</a></li>
          </ul>
        </div>
        <div className={styles.footCol}>
          <h2>Parceiros</h2>
          <ul>
            <li><a href="/registar-negocio">Registar o meu negócio</a></li>
            <li><a href="/painel">O meu negócio</a></li>
            <li><a href="/lista-de-espera">Lista de espera</a></li>
            <li><a href="/condicoes-fornecedores">Condições para Fornecedores</a></li>
          </ul>
        </div>
        <div className={styles.footCol}>
          <h2>NGUEZA</h2>
          <ul>
            <li><a href="/ajuda">Ajuda</a></li>
            <li><a href="/termos">Termos</a></li>
            <li><a href="/privacidade">Privacidade</a></li>
            <li><a href="/cancelamento">Cancelamento</a></li>
            <li><a href="/cookies">Cookies</a></li>
            <li><a href="/regras-de-conteudo">Regras de conteúdo</a></li>
          </ul>
        </div>
        <div className={styles.footBase}>
          <span>NGUEZA · Luanda, Angola</span>
          <span>Pagamentos feitos directamente ao parceiro. A NGUEZA nunca recebe o seu dinheiro.</span>
        </div>
      </div>
    </footer>
  )
}
