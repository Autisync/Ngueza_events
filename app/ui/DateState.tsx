import { dateStateLabel, type DateStateKind } from '@/lib/date-state'
import { todayInLuanda } from '@/lib/safe'
import { Icon, ICON_INLINE } from '@/app/icons'
import styles from './date-state.module.css'

/**
 * The answer for a date (slice 74, plan spec/ux/visitors.md §3.8):
 * «Livre a ter., 15 dez» or «Ocupado a ter., 15 dez», an icon and words in
 * the state colour, never a bare dot. NGUEZA's signature mark.
 *
 * It only shows a fact the database decided: pass what resource_is_free
 * or next_free_days returned. Never compute `state` in the page; as anon,
 * RLS hides every booking and anything computed would read «Livre».
 */
export function DateState({ state, date, compact = false }: { state: DateStateKind; date: string; compact?: boolean }) {
  const label = dateStateLabel(state, date, todayInLuanda())
  if (!label) return null
  return (
    <span className={`${styles.state} ${state === 'free' ? styles.free : styles.busy} ${compact ? styles.compact : ''}`}>
      <Icon name={state === 'free' ? 'check' : 'close'} size={ICON_INLINE} />
      {label}
    </span>
  )
}
