import type { ReactNode } from 'react'
import { Icon, ICON_NAV } from '@/app/icons'
import styles from './sheet.module.css'

/**
 * A bottom sheet with no JavaScript (slice 74, plan spec/ux/visitors.md
 * §3.8): the HTML `popover` attribute. The trigger opens it through
 * popovertarget; Escape, a tap outside and the close button shut it, all
 * built into the browser. It slides up with @starting-style where that is
 * supported and simply appears elsewhere.
 *
 * Where `popover` is not supported, the panel renders inline where it
 * stands and the trigger hides itself: the page reads as it did before
 * the sheet existed. Forms inside it submit normally either way.
 *
 * `id` must be unique on the page; `label` names the sheet for screen
 * readers and is its visible heading.
 *
 * `inlineWide` (slice 78): from 980 px the panel is ordinary content where
 * it stands and the trigger hides, as without popover support. A desktop
 * has the room for /procurar's filters in a row; a phone does not.
 */
export function Sheet({
  id, label, trigger, inlineWide = false, children,
}: { id: string; label: string; trigger: ReactNode; inlineWide?: boolean; children: ReactNode }) {
  const headingId = `${id}-titulo`
  const wide = inlineWide ? ` ${styles.inlineWide}` : ''
  return (
    <>
      <button type="button" className={`${styles.trigger}${wide}`} popoverTarget={id}>{trigger}</button>
      <div id={id} popover="auto" className={`${styles.sheet}${wide}`} role="dialog" aria-labelledby={headingId}>
        <div className={styles.head}>
          <h2 id={headingId} className={styles.title}>{label}</h2>
          <button type="button" className={styles.close} popoverTarget={id} popoverTargetAction="hide" aria-label="Fechar">
            <Icon name="close" size={ICON_NAV} />
          </button>
        </div>
        {children}
      </div>
    </>
  )
}
