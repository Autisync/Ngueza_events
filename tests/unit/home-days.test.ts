import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { HOME_DAYS, homeDays } from '@/lib/home-days'
import { comingSaturday } from '@/lib/date-state'
import { calendarDate } from '@/lib/safe'

// Slice 89: the home page's strip of days.
describe('homeDays', () => {
  it('starts today and runs across a month and a year', () => {
    const days = homeDays('2026-12-30')
    expect(days).toHaveLength(HOME_DAYS)
    expect(days[0]).toEqual({ ymd: '2026-12-30', day: 30, short: 'qua', weekday: 'quarta', month: 'dezembro' })
    expect(days[2]).toMatchObject({ ymd: '2027-01-01', day: 1, short: 'sex', month: 'janeiro' })
  })

  it('always holds the coming Saturday, which the page chooses', () => {
    for (let d = 1; d <= 7; d++) {
      const today = `2027-02-0${d}`
      expect(homeDays(today).map((x) => x.ymd)).toContain(comingSaturday(today))
    }
  })

  it('is empty for anything that is not a day', () => {
    expect(homeDays('hoje')).toEqual([])
  })

  it('has one numeral rule per day in the stylesheet, and one for «Outra data»', () => {
    const css = readFileSync('app/page.module.css', 'utf8')
    expect(css.match(/\.numeral:nth-child\(\d+\)/g)).toHaveLength(HOME_DAYS + 1)
  })
})

describe('calendarDate with the field sent twice', () => {
  it('takes the day of the strip, or the date field when the strip says «Outra data»', () => {
    expect(calendarDate(['2027-01-09', ''])).toBe('2027-01-09')
    expect(calendarDate(['2027-01-09', '2027-05-15'])).toBe('2027-01-09')
    expect(calendarDate(['', '2027-05-15'])).toBe('2027-05-15')
    expect(calendarDate(['', ''])).toBeUndefined()
  })
})
