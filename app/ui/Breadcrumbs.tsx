import styles from './breadcrumbs.module.css'

export interface Crumb { href?: string; label: string }

/**
 * Where a page sits (slice 74, plan spec/ux/visitors.md §3.8): «NGUEZA ›
 * Eventos › Salões de festas › Talatona». The last crumb is the page
 * itself and is not a link. The labels come from rows (categories,
 * locations), never from a list in code. V6 adds the BreadcrumbList
 * JSON-LD beside it. Server component.
 */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  if (items.length === 0) return null
  return (
    <nav className={styles.crumbs} aria-label="Caminho">
      <ol>
        {items.map((c, i) => {
          const last = i === items.length - 1
          return (
            <li key={`${i}-${c.label}`}>
              {c.href && !last ? <a href={c.href}>{c.label}</a> : <span aria-current={last ? 'page' : undefined}>{c.label}</span>}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
