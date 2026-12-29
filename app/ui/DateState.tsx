import { dateStateLabel, dateStateWord, type DateStateKind } from '@/lib/date-state'
import { todayInLuanda } from '@/lib/safe'
import { Icon, ICON_INLINE } from '@/app/icons'
import styles from './date-state.module.css'

const ICON = { free: 'check', busy: 'close', ask: 'clock' } as const
const CLASS: Record<DateStateKind, string | undefined> = { free: styles.free, busy: styles.busy, ask: styles.ask }

/**
 * The answer for a date (slice 74, plan spec/ux/visitors.md §3.8):
 * «Livre a ter., 15 dez» or «Ocupado a ter., 15 dez», an icon and words in
 * the state colour, never a bare dot. NGUEZA's signature mark.
 *
 * It only shows a fact the database decided: pass what resource_is_free
 * or next_free_days returned. Never compute `state` in the page; as anon,
 * RLS hides every booking and anything computed would read «Livre».
 *
 * `ask` (slice 78) is the honest third answer for a service, whose
 * availability is confirmed on request: neutral text, not a state colour.
 * `bare` drops the day («Livre»), for a list of spaces under a card that
 * already names it.
 */
export function DateState({
  state, date, compact = false, bare = false,
}: { state: DateStateKind; date: string; compact?: boolean; bare?: boolean }) {
  const label = dateStateLabel(state, date, todayInLuanda())
  if (!label) return null
  return (
    <span className={`${styles.state} ${CLASS[state]} ${compact ? styles.compact : ''}`}>
      <Icon name={ICON[state]} size={ICON_INLINE} />
      {bare ? dateStateWord(state) : label}
    </span>
  )
}
