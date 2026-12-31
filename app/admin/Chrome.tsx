import { Icon } from '@/app/icons'
import styles from './admin.module.css'

type Section =
  // copy-allow-next-line: the section keys name routes, not copy
  | 'inicio' | 'fornecedores' | 'denuncias' | 'categorias' | 'comodidades' | 'unidades' | 'localizacoes' | 'registo'
  | 'metricas' | 'pagamentos' | 'espera' | 'apoio' | 'consola' | 'tipos' | 'utilizadores' | 'legal'
  | 'documentos'
  | 'cancelamentos'
  | 'subscricoes'

/**
 * The admin sidebar (slice 27; the light dashboard look and icons in
 * slice 50). Checkbox-driven, so it opens and closes without JavaScript:
 * open on desktop, retracted on a phone, both off the same :checked.
 */
export function Chrome({
  title, active, counts,
}: {
  title: string
  active: Section
  counts?: {
    pendingProviders: number; openReports: number; submittedPayments?: number; openSupport?: number
    cancellationFlags?: number
  }
}) {
  const link = (href: string, key: Section, label: string, icon: string, badge?: number) => (
    <a className={active === key ? styles.on : undefined} href={href}
       aria-current={active === key ? 'page' : undefined}>
      <Icon name={icon} size={19} />
      <span className={styles.navLabel}>{label}</span>
      {badge ? <span className={styles.count}>{badge}</span> : null}
    </a>
  )
  return (
    <>
      {/* The checkbox carries the name (slice 73): aria-label is not allowed on a <label>. */}
      <input type="checkbox" id="sidebarToggle" className={`ngz-admin ${styles.toggleInput}`} aria-label="Menu" />
      <label htmlFor="sidebarToggle" className={styles.backdrop} aria-hidden="true" />

      <nav className={styles.sidebar} aria-label="Administração">
        {/* The name starts with what the link shows (slice 73, WCAG 2.5.3). */}
        <a className={styles.mark} href="/" aria-label="NGUEZA Administração — início">
          <span className={styles.markIcon}><Icon name="mark" size={18} /></span>
          <span>NGUEZA <small>Administração</small></span>
        </a>
        <div className={styles.sidebarNav}>
          {link('/admin', 'inicio', 'Início', 'home')}
          {link('/admin/consola', 'consola', 'Consola', 'inbox')}
          {link('/admin/metricas', 'metricas', 'Métricas', 'chart')}
          <p className={styles.navGroup}>Decisões</p>
          {link('/admin/fornecedores', 'fornecedores' /* copy-allow: route key */, 'Parceiros', 'store', counts?.pendingProviders)}
          {link('/admin/utilizadores', 'utilizadores', 'Utilizadores', 'users')}
          {link('/admin/pagamentos', 'pagamentos', 'Pagamentos', 'money', counts?.submittedPayments)}
          {link('/admin/subscricoes', 'subscricoes', 'Subscrições', 'wallet')}
          {link('/admin/apoio', 'apoio', 'Apoio', 'help', counts?.openSupport)}
          {link('/admin/denuncias', 'denuncias', 'Denúncias', 'flag', counts?.openReports)}
          {link('/admin/cancelamentos', 'cancelamentos', 'Cancelamentos', 'calendar', counts?.cancellationFlags)}
          {link('/admin/lista-de-espera', 'espera', 'Lista de espera', 'list')}
          <p className={styles.navGroup}>Listas</p>
          {link('/admin/categorias', 'categorias', 'Categorias', 'layers')}
          {link('/admin/localizacoes', 'localizacoes', 'Localizações', 'pin')}
          {link('/admin/comodidades', 'comodidades', 'Comodidades', 'tag')}
          {link('/admin/unidades', 'unidades', 'Unidades de preço', 'money')}
          {link('/admin/modelos', 'tipos', 'Modelos de projecto', 'party')}
          {link('/admin/documentos', 'documentos', 'Documentos pedidos', 'file')}
          <p className={styles.navGroup}>Textos</p>
          {link('/admin/legal', 'legal', 'Documentos legais', 'policy')}
          <p className={styles.navGroup}>Registo</p>
          {link('/admin/registo', 'registo', 'Registo de alterações', 'file')}
          <a href="/conta"><Icon name="user" size={19} /><span className={styles.navLabel}>A minha conta</span></a>
        </div>
      </nav>

      <header className={styles.pageHeader}>
        <label htmlFor="sidebarToggle" className={styles.menuBtn}>
          <span /><span /><span />
        </label>
        <h1 className={styles.title}>{title}</h1>
      </header>
      {/* The skip link's target (app/layout.tsx): past the sidebar and the
          title, right before the page's own content. */}
      <span id="conteudo" tabIndex={-1} className={styles.skipTarget} />
    </>
  )
}
