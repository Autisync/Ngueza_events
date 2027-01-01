import type { ReactNode } from 'react'
import { DAY_STATE_LABEL, type DayState } from '@/lib/calendar-days'
import day from './day.module.css'

/**
 * The band a dashboard opens on (slice 92): one date, drawn as large as the
 * home page draws it, one sentence saying what matters, and a strip under
 * it. Server-rendered, no client JavaScript.
 */
export interface BandDate { day: number | string; weekday: string; month: string }

const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

/** The parts of a YYYY-MM-DD day; no instant, so no time zone can move it. */
export function bandDate(ymd: string): BandDate {
  const d = new Date(`${ymd}T00:00:00Z`)
  return { day: d.getUTCDate(), weekday: WEEKDAYS[d.getUTCDay()]!, month: MONTHS[d.getUTCMonth()]! }
}

export function DayBand({ date, title, children, actions, strip }: {
  date: BandDate
  title: ReactNode
  children?: ReactNode
  actions?: ReactNode
  strip?: { label: string; leaves: Leaf[] }
}) {
  return (
    <section className={day.band} aria-labelledby="dia-titulo">
      <div className={day.stage}>
        <div className={day.say}>
          <h1 className={day.title} id="dia-titulo">{title}</h1>
          {children}
          {actions ? <div className={day.acts}>{actions}</div> : null}
        </div>
        <p className={day.date}>
          <span>{date.weekday}<br />{date.month}</span>{' '}
          <b>{date.day}</b>
        </p>
      </div>
      {strip ? (
        <ul className={day.strip} aria-label={strip.label} tabIndex={0}>
          {strip.leaves.map((l) => {
            const body = (
              <>
                <span>{l.top}</span>{' '}<b>{l.figure}</b>{' '}
                {l.state ? <span className={`${day.mark} ${day[l.state]}`}>{DAY_STATE_LABEL[l.state]}</span> : null}
                {l.note ? <span className={day.note}>{l.note}</span> : null}
              </>
            )
            const cls = `${day.leaf} ${l.now ? day.now : ''}`
            return (
              <li key={l.key} className={l.state ? undefined : day.worded}>
                {l.href ? <a className={cls} href={l.href} aria-current={l.now ? 'date' : undefined}>{body}</a> : <span className={cls}>{body}</span>}
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}

export interface Leaf {
  key: string
  top: string
  figure: ReactNode
  state?: DayState
  note?: string | null
  href?: string
  now?: boolean
}

/** One thing waiting for an answer: its day, who and what, how long is left, and the button. */
export function Ask({ figure, under, title, children, action }: {
  figure: ReactNode; under: ReactNode; title: ReactNode; children?: ReactNode; action: ReactNode
}) {
  return (
    <li className={day.ask}>
      <span className={day.askDay}><b>{figure}</b>{' '}{under}</span>
      <span>
        <span className={day.askWho}>{title}</span>
        {children ? <span className={day.askWhat}>{children}</span> : null}
      </span>
      {action}
    </li>
  )
}

export { day }
