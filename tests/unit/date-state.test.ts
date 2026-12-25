import { describe, expect, it } from 'vitest'
import { comingSaturday, dateStateLabel, dateStateWord, dayMonth, shortDay } from '@/lib/date-state'

describe('shortDay', () => {
  it('names the weekday, the day and the month, pt-PT', () => {
    expect(shortDay('2026-12-15', '2026-12-24')).toBe('ter., 15 dez')
    expect(shortDay('2026-12-19', '2026-12-24')).toBe('sáb., 19 dez')
    expect(shortDay('2027-01-03', '2027-01-01')).toBe('dom., 3 jan')
  })

  it('adds the year only when it is not this year', () => {
    expect(shortDay('2037-12-15', '2026-12-24')).toBe('ter., 15 dez 2037')
    expect(shortDay('2027-01-04', '2026-12-31')).toBe('seg., 4 jan 2027')
    expect(shortDay('2026-12-15')).toBe('ter., 15 dez')
  })

  it('knows leap days and refuses days that do not exist', () => {
    expect(shortDay('2028-02-29', '2028-01-01')).toBe('ter., 29 fev')
    expect(shortDay('2027-02-29')).toBeNull()
    expect(shortDay('2026-13-01')).toBeNull()
    expect(shortDay('15/12/2026')).toBeNull()
    expect(shortDay('')).toBeNull()
  })
})

describe('dateStateLabel', () => {
  it('says free or booked, never anything else', () => {
    expect(dateStateLabel('free', '2026-12-15', '2026-12-01')).toBe('Livre a ter., 15 dez')
    expect(dateStateLabel('busy', '2026-12-15', '2026-12-01')).toBe('Ocupado a ter., 15 dez')
    expect(dateStateLabel('busy', '2037-12-15', '2026-12-01')).toBe('Ocupado a ter., 15 dez 2037')
  })

  it('is null for a bad date, so the component shows nothing', () => {
    expect(dateStateLabel('free', '2026-02-30')).toBeNull()
  })
})

describe('comingSaturday (slice 76)', () => {
  it('is today on a Saturday, otherwise the next one', () => {
    expect(comingSaturday('2026-12-26')).toBe('2026-12-26') // a Saturday
    expect(comingSaturday('2026-12-25')).toBe('2026-12-26') // Friday
    expect(comingSaturday('2026-12-27')).toBe('2027-01-02') // Sunday: six days ahead
    expect(comingSaturday('2026-12-21')).toBe('2026-12-26') // Monday
  })

  it('crosses months, years and leap days', () => {
    expect(comingSaturday('2027-01-31')).toBe('2027-02-06')
    expect(comingSaturday('2028-02-28')).toBe('2028-03-04') // via 29 Feb 2028
    expect(comingSaturday('2028-02-29')).toBe('2028-03-04')
    expect(comingSaturday('2027-12-29')).toBe('2028-01-01')
  })

  it('is always a Saturday 0 to 6 days ahead', () => {
    for (let day = 0; day < 400; day++) {
      const today = new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10)
      const sat = comingSaturday(today)!
      const gap = (Date.parse(sat) - Date.parse(today)) / 86_400_000
      expect(new Date(sat).getUTCDay()).toBe(6)
      expect(gap).toBeGreaterThanOrEqual(0)
      expect(gap).toBeLessThanOrEqual(6)
    }
  })

  it('refuses what is not a day', () => {
    expect(comingSaturday('2027-02-29')).toBeNull()
    expect(comingSaturday('26/12/2026')).toBeNull()
    expect(comingSaturday('')).toBeNull()
  })
})

// Slice 78: the third answer, for a service, and the forms /procurar needs.
describe('the service answer and the short forms (slice 78)', () => {
  it('says «Por confirmar» for a service: no database answer to give, and not «Livre»', () => {
    expect(dateStateLabel('ask', '2026-12-15', '2026-12-01')).toBe('Por confirmar a ter., 15 dez')
    expect(dateStateWord('ask')).toBe('Por confirmar')
  })

  it('drops the day for a list of spaces under a card that already names it', () => {
    expect(dateStateWord('free')).toBe('Livre')
    expect(dateStateWord('busy')).toBe('Ocupado')
  })

  it('gives the day and month for a heading, with the year only in another year', () => {
    expect(dayMonth('2026-12-15', '2026-12-24')).toBe('15 dez')
    expect(dayMonth('2037-12-15', '2026-12-24')).toBe('15 dez 2037')
    expect(dayMonth('2027-02-29')).toBeNull()
  })
})
