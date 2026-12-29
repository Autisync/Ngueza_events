import type { ReactNode } from 'react'
import { Button } from './ui/Button'
import styles from './empty-state.module.css'

/** One way out of an empty result: a button, never an inline link. */
export interface EmptyAction { href: string; label: string; primary?: boolean }

/**
 * One visual language for "nothing here yet" across the app — the
 * homepage's no-featured-suppliers notice and /procurar's no-results
 * notice both mean the same thing (this zona/categoria isn't covered
 * yet), so they get the same mark: a map pin with two rings that expand
 * once on arrival and then rest (slice 80; they used to loop for ever),
 * not a second, unrelated illustration per surface.
 *
 * Version 2 (slice 74, plan spec/ux/visitors.md §3.8): the ways out are
 * `actions`, drawn as Buttons in rows of 44 px or more. Only the first
 * action marked `primary` is filled; every other action, primary or not,
 * is outlined, so an empty state never offers two filled buttons. Several
 * groups (free days, then other options) are several rows: pass `actions`
 * as a list of lists.
 *
 * Pure CSS/SVG, so it costs nothing extra over the network regardless
 * of connection speed, and the global prefers-reduced-motion rule in
 * globals.css draws the rings at rest — no separate guard needed here.
 */
export function EmptyState({
  title, actions, children,
}: { title?: string; actions?: EmptyAction[][]; children: ReactNode }) {
  const lead = actions?.flat().find((a) => a.primary)
  return (
    <div className={styles.wrap}>
      <div className={styles.icon} aria-hidden="true">
        <span className={styles.ping} />
        <span className={styles.ping} />
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 21s-7-6.2-7-11.5A7 7 0 0119 9.5C19 14.8 12 21 12 21z" />
          <circle cx="12" cy="9.5" r="2.5" />
        </svg>
      </div>
      {title ? <h2 className={styles.title}>{title}</h2> : null}
      <div className={styles.body}>{children}</div>
      {actions?.filter((row) => row.length > 0).map((row, i) => (
        <div className={styles.actions} key={i}>
          {row.map((a) => (
            <Button key={a.href + a.label} href={a.href} variant={a === lead ? 'primary' : 'secondary'}>{a.label}</Button>
          ))}
        </div>
      ))}
    </div>
  )
}
