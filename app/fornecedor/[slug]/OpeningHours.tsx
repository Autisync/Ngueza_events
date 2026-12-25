import { WEEKDAYS } from '@/lib/schedule-input'
import type { PublicInterval } from '@/lib/appointments'
import styles from './provider.module.css'

/**
 * A week of opening hours (slice 59b), Monday first, in Luanda time as the
 * parceiro set them (0077). A server component: no script. A stored 24:00
 * reads «24:00», the end of the day.
 */
export function OpeningHours({ intervals, label }: { intervals: PublicInterval[]; label: string }) {
  return (
    <dl className={styles.hours} aria-label={label}>
      {WEEKDAYS.map(({ day, label: name }) => {
        const today = intervals.filter((i) => i.weekday === day)
        return (
          <div key={day} style={{ display: 'contents' }}>
            <dt>{name}</dt>
            <dd className={today.length ? undefined : styles.hoursClosed}>
              {today.length ? today.map((i) => `${i.opens}–${i.closes}`).join(', ') : 'Fechado'}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}
