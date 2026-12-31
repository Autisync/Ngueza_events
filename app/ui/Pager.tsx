import { pageHref, pageNumbers, type Page } from '@/app/ui/paginate'
import styles from './pager.module.css'

/**
 * Page links under a list (slice 87): Anterior, the page numbers, Seguinte,
 * and how much of the list is on screen. Renders nothing for a single page.
 * Links only, so it works before any JavaScript arrives.
 */
/**
 * The same links for a list read by cursor (search, accounts, reports):
 * there is no page count to print, only back to the start and onwards.
 */
export function KeysetPager({ first, next, label = 'Páginas', firstLabel = 'Primeira página', nextLabel = 'Seguinte' }: {
  /** The list's first page; leave out while on it. */
  first?: string
  /** The next page; leave out on the last. */
  next?: string
  label?: string; firstLabel?: string; nextLabel?: string
}) {
  if (!first && !next) return null
  return (
    <nav className={styles.pager} aria-label={label}>
      <ul className={`${styles.list} ${styles.ends}`}>
        <li>{first ? <a className={styles.step} href={first} rel="first">{firstLabel}</a> : null}</li>
        <li>{next ? <a className={styles.step} href={next} rel="next">{nextLabel}</a> : null}</li>
      </ul>
    </nav>
  )
}

export function Pager({ page, path, params = {}, name = 'pagina', anchor, label = 'Páginas' }: {
  page: Pick<Page<unknown>, 'page' | 'pages' | 'total' | 'from' | 'to'>
  path: string
  /** The other parameters of this URL to keep (filters, the other list's page). */
  params?: Record<string, string | undefined>
  name?: string
  /** The id of the list, so the new page opens at the list and not at the top. */
  anchor?: string
  label?: string
}) {
  if (page.pages <= 1) return null
  const href = (n: number) => pageHref(path, params, n, name, anchor)
  return (
    <nav className={styles.pager} aria-label={label}>
      <p className={styles.count}>{page.from}–{page.to} de {page.total}</p>
      <ul className={styles.list}>
        <li>
          {page.page > 1
            ? <a className={styles.step} href={href(page.page - 1)} rel="prev">Anterior</a>
            : <span className={`${styles.step} ${styles.off}`} aria-hidden="true">Anterior</span>}
        </li>
        {pageNumbers(page.page, page.pages).map((n, i) => (
          <li key={n || `g${i}`} className={styles.num}>
            {n === 0 ? <span className={styles.gap} aria-hidden="true">…</span>
              : n === page.page
                ? <span className={`${styles.page} ${styles.here}`} aria-current="page">{n}</span>
                : <a className={styles.page} href={href(n)} aria-label={`Página ${n}`}>{n}</a>}
          </li>
        ))}
        <li>
          {page.page < page.pages
            ? <a className={styles.step} href={href(page.page + 1)} rel="next">Seguinte</a>
            : <span className={`${styles.step} ${styles.off}`} aria-hidden="true">Seguinte</span>}
        </li>
      </ul>
    </nav>
  )
}
