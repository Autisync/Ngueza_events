import { categoryHref } from '@/lib/landing'
import { CROWD, type CrowdCategory } from '@/lib/home-crowd'
import styles from './crowd.module.css'

/**
 * Six people standing in the sky of the home page (slice 85), each a link
 * to what they do. Illustrations of a trade, never of a parceiro: the
 * pictures are generated, so no name, price or claim ever sits on them.
 *
 * What a person links to comes from the category rows: the name and the
 * page of an open category; where the category is not open (no row a
 * visitor can read), the waiting list. How it moves is in the stylesheet;
 * no client JavaScript.
 */
export function HomeCrowd({ categories, supplied }: { categories: CrowdCategory[]; supplied: Set<string> }) {
  const rows = new Map(categories.map((c) => [c.slug, c]))
  const people = CROWD.map((p) => {
    const row = rows.get(p.slug)
    return { ...p, name: row?.name ?? p.fallback, href: row ? categoryHref(row, supplied) : '/lista-de-espera' }
  })
  return (
    <nav className={styles.crowd} aria-label="Escolha quem procura">
      {people.map((p) => (
        // eslint-disable-next-line @next/next/no-img-element -- a static cut-out in two sizes; the optimizer adds nothing
        <img key={p.person} className={`${styles.p} ${styles[p.person]}`} src={`/pessoas/${p.person}.webp`}
             srcSet={`/pessoas/${p.person}-s.webp 260w, /pessoas/${p.person}.webp 560w`}
             sizes="(min-width: 860px) 300px, 32vw" width={p.width} height={p.height} alt="" decoding="async" />
      ))}
      {people.map((p) => (
        <a key={p.person} className={`${styles.h} ${styles[p.person]}`} href={p.href} aria-label={p.name} />
      ))}
      <span className={styles.label} aria-hidden="true">
        <span className={styles.rest}>Quem precisa?</span>
        {people.map((p) => <span key={p.person} className={styles[p.person]}>{p.name}</span>)}
      </span>
    </nav>
  )
}
