import { Logo } from '@/app/Logo'
import { Icon } from '@/app/icons'
import { currentProfile } from '@/lib/auth'
import { myUnreadNotificationCount } from '@/lib/notifications'
import dash from '@/app/dash/dash.module.css'
import styles from './admin.module.css'

type Section =
  // copy-allow-next-line: the section keys name routes, not copy
  | 'inicio' | 'fornecedores' | 'denuncias' | 'categorias' | 'comodidades' | 'unidades' | 'localizacoes' | 'registo'
  | 'metricas' | 'pagamentos' | 'espera' | 'apoio' | 'consola' | 'tipos' | 'utilizadores' | 'legal'
  | 'documentos'
  | 'cancelamentos'
  | 'subscricoes'
  | 'estado' | 'configuracao'

/** The pages reached from «Configuração» (slice 92): one item in the menu. */
const CONFIG: readonly Section[] = ['categorias', 'localizacoes', 'comodidades', 'unidades', 'tipos', 'documentos', 'legal']

/**
 * The admin sidebar (slice 27; the light dashboard look and icons in
 * slice 50) and, since slice 92, the same top bar as the other dashboards:
 * the console's search and the bell. Checkbox-driven, so it opens and
 * closes without JavaScript: open on desktop, retracted on a phone, both
 * off the same :checked.
 */
export async function Chrome({
  title, active, counts, bandBelow,
}: {
  title: string
  active: Section
  counts?: {
    pendingProviders: number; openReports: number; submittedPayments?: number; openSupport?: number
    cancellationFlags?: number
  }
  /** The page opens on a day band that carries its own h1. */
  bandBelow?: boolean
}) {
  const profile = await currentProfile()
  const unread = profile ? await myUnreadNotificationCount(profile.id) : 0
  const inConfig = CONFIG.includes(active)
  const link = (href: string, key: Section, label: string, icon: string, badge?: number) => {
    const on = active === key
    const within = key === 'configuracao' && inConfig
    return (
      <a className={on || within ? styles.on : undefined} href={href}
         aria-current={on ? 'page' : within ? 'true' : undefined}>
        <Icon name={icon} size={19} />
        <span className={styles.navLabel}>{label}</span>
        {badge ? <span className={styles.count}>{badge}</span> : null}
      </a>
    )
  }
  return (
    <>
      {/* The checkbox carries the name (slice 73): aria-label is not allowed on a <label>. */}
      <input type="checkbox" id="sidebarToggle" className={`ngz-admin ${styles.toggleInput}`} aria-label="Menu" />
      <label htmlFor="sidebarToggle" className={styles.backdrop} aria-hidden="true" />

      <nav className={styles.sidebar} aria-label="Administração">
        {/* The name starts with what the link shows (slice 73, WCAG 2.5.3). */}
        <a className={styles.mark} href="/" aria-label="NGUEZA Administração — início">
          <span><Logo height={22} onDark /><small>Administração</small></span>
        </a>
        <div className={styles.sidebarNav}>
          {link('/admin', 'inicio', 'Início', 'home')}
          {link('/admin/consola', 'consola', 'Consola', 'inbox')}
          {link('/admin/metricas', 'metricas', 'Métricas', 'chart')}
          <p className={styles.navGroup}>Decisões</p>
          {link('/admin/fornecedores', 'fornecedores' /* copy-allow: route key */, 'Parceiros', 'store', counts?.pendingProviders)}
          {link('/admin/pagamentos', 'pagamentos', 'Pagamentos', 'money', counts?.submittedPayments)}
          {link('/admin/apoio', 'apoio', 'Apoio', 'help', counts?.openSupport)}
          {link('/admin/denuncias', 'denuncias', 'Denúncias', 'flag', counts?.openReports)}
          {link('/admin/cancelamentos', 'cancelamentos', 'Cancelamentos', 'calendar', counts?.cancellationFlags)}
          <p className={styles.navGroup}>Pessoas</p>
          {link('/admin/utilizadores', 'utilizadores', 'Utilizadores', 'users')}
          {link('/admin/subscricoes', 'subscricoes', 'Subscrições', 'wallet')}
          {link('/admin/lista-de-espera', 'espera', 'Lista de espera', 'list')}
          <p className={styles.navGroup}>Sistema</p>
          {link('/admin/configuracao', 'configuracao', 'Configuração', 'layers')}
          {link('/admin/estado', 'estado', 'Estado do site', 'shield')}
          {link('/admin/registo', 'registo', 'Registo', 'file')}
        </div>
      </nav>

      <header className={styles.bar}>
        <label htmlFor="sidebarToggle" className={styles.menuBtn}>
          <span /><span /><span />
        </label>
        {/* The console has its own, larger box. */}
        {active === 'consola' ? <span className={styles.barSearch} /> : (
        <form className={styles.barSearch} action="/admin/consola" method="get" role="search">
          <Icon name="search" size={18} />
          <input name="q" type="search" maxLength={120} aria-label="Procurar na consola" placeholder="Reserva, email, telefone ou nome" />
        </form>
        )}
        <a className={dash.iconBtn} href="/conta/notificacoes"
           aria-label={unread ? `Notificações, ${unread > 9 ? '9+' : unread} por ler` : 'Notificações'}>
          <Icon name="bell" size={20} />
          {unread ? <span className={dash.badge}>{unread > 9 ? '9+' : unread}</span> : null}
        </a>
        <a className={dash.iconBtn} href="/conta" aria-label="A minha conta"><Icon name="user" size={20} /></a>
      </header>
      {bandBelow ? null : (
        <div className={styles.pageHeader}>
          {inConfig ? <a className={styles.up} href="/admin/configuracao"><span aria-hidden="true">←</span> Configuração</a> : null}
          <h1 className={styles.title}>{title}</h1>
        </div>
      )}
      {/* The skip link's target (app/layout.tsx): past the sidebar and the
          title, right before the page's own content. */}
      <span id="conteudo" tabIndex={-1} className={styles.skipTarget} />
    </>
  )
}
