import { describe, expect, it } from 'vitest'
import { dateStateLabel, shortDay } from '@/lib/date-state'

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
