import { Children, type ReactNode } from 'react'
import styles from './rail.module.css'

/**
 * A horizontal rail of cards (slice 74, plan spec/ux/visitors.md §3.8):
 * CSS scroll-snap, the next card peeking in by 15% and an edge mask as the
 * cue that there is more, and a 44 px «Ver todos» link beside the title.
 * No JavaScript, no autoplay, no arrows to wire up. Each child is one
 * card; `narrow` fits small tiles (categories) instead of cards.
 */
export function Rail({
  title, seeAllHref, seeAllLabel = 'Ver todos', narrow = false, children,
}: { title: string; seeAllHref?: string; seeAllLabel?: string; narrow?: boolean; children: ReactNode }) {
  return (
    <section className={styles.rail}>
      <div className={styles.head}>
        <h2 className={styles.title}>{title}</h2>
        {seeAllHref ? <a className={styles.all} href={seeAllHref}>{seeAllLabel}</a> : null}
      </div>
      <ul className={`${styles.track} ${narrow ? styles.narrow : ''}`}>
        {Children.map(children, (child) => (child ? <li className={styles.item}>{child}</li> : null))}
      </ul>
    </section>
  )
}
