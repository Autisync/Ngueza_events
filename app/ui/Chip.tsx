import type { ReactNode } from 'react'
import styles from './chip.module.css'

/**
 * Chip and ChipRow (slice 74, plan spec/ux/visitors.md §3.8). Server
 * components, no JavaScript.
 *
 * - `Chip` with an href is a link (a sort order, a section of a page); the
 *   chosen one says so with aria-current.
 * - `ChipCheck` is a checkbox drawn as a chip (a filter); it submits with
 *   its form.
 * - `ChipRow` keeps chips on one line that scrolls sideways with snap,
 *   never wrapped onto three rows on a phone.
 *
 * Every chip is 44 px tall: they are tap targets, not labels. A label that
 * is not tappable is a tag (a plain <span> on --cor-tag), not a Chip.
 */
export function Chip({ href, selected = false, children }: { href: string; selected?: boolean; children: ReactNode }) {
  return (
    <a className={`${styles.chip} ${selected ? styles.selected : ''}`} href={href} aria-current={selected ? 'true' : undefined}>
      {children}
    </a>
  )
}

export function ChipCheck({
  name, value, defaultChecked, children,
}: { name: string; value: string; defaultChecked?: boolean; children: ReactNode }) {
  return (
    <label className={`${styles.chip} ${styles.check}`}>
      <input type="checkbox" name={name} value={value} defaultChecked={defaultChecked} />
      <span>{children}</span>
    </label>
  )
}

/** One sideways-scrolling line of chips. `label` names the group;
 *  `bleed` runs it to the screen edge when it sits in the page gutter. */
export function ChipRow({ label, bleed = false, children }: { label: string; bleed?: boolean; children: ReactNode }) {
  return <div className={bleed ? `${styles.row} ${styles.bleed}` : styles.row} role="group" aria-label={label}>{children}</div>
}
