import type { ReactNode } from 'react'
import styles from './sentence.module.css'

export interface Stretch { when: string; what: string; detail: ReactNode }

/** Three things in the order they happen, drawn along the time they take.
 *  The middle one is the wait. */
export function Axis({ stretches }: { stretches: [Stretch, Stretch, Stretch] }) {
  return (
    <ol className={styles.axis}>
      {stretches.map((s) => (
        <li key={s.when}>
          <b className={styles.when}>{s.when}</b>
          <p><strong>{s.what}</strong> {s.detail}</p>
        </li>
      ))}
    </ol>
  )
}
