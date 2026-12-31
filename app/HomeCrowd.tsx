import { preload } from 'react-dom'
import { categoryHref } from '@/lib/landing'
import { CROWD, type CrowdCategory } from '@/lib/home-crowd'
import styles from './crowd.module.css'

/** One transparent pixel: what a screen loads for a picture it does not show. */
export const NOTHING = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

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
  // The largest thing a phone paints first, so it is asked for with the HTML.
  preload('/pessoas/grupo.avif', { as: 'image', type: 'image/avif', media: '(max-width: 859px)', fetchPriority: 'high' })
  const rows = new Map(categories.map((c) => [c.slug, c]))
  const people = CROWD.map((p) => {
    const row = rows.get(p.slug)
    return { ...p, name: row?.name ?? p.fallback, href: row ? categoryHref(row, supplied) : '/lista-de-espera' }
  })
  return (
    <nav className={styles.crowd} aria-label="Escolha quem procura">
      {/* A phone has no pointer, so nobody rises there: one small picture of
          all six (a tenth of the bytes, one request), and each person's own
          picture is left out. Wider screens do the reverse. */}
      <picture>
        <source media="(min-width: 860px)" srcSet={NOTHING} />
        <source type="image/avif" srcSet="/pessoas/grupo.avif" />
        <img className={styles.all} src="/pessoas/grupo.webp" width={760} height={411} alt="" fetchPriority="high" />
      </picture>
      {people.map((p) => (
        <picture key={p.person}>
          <source media="(max-width: 859px)" srcSet={NOTHING} />
          <img className={`${styles.p} ${styles[p.person]}`} src={`/pessoas/${p.person}.webp`}
               width={p.width} height={p.height} alt="" decoding="async" fetchPriority="low" />
        </picture>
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
