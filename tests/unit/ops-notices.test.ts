import { describe, expect, it } from 'vitest'
import { DISPUTE_HOURS_MAX, DISPUTE_HOURS_MIN, parseDisputeHours } from '@/lib/settings'
import { isOverdue } from '@/lib/support'
import { formatLuanda } from '@/lib/notify'

/** Slice 35b: the pure parts of the dispute deadline. */

describe('parseDisputeHours', () => {
  it('takes a whole number of hours within the bounds', () => {
    expect(parseDisputeHours('48')).toBe(48)
    expect(parseDisputeHours(' 24 ')).toBe(24)
    expect(parseDisputeHours(String(DISPUTE_HOURS_MIN))).toBe(1)
    expect(parseDisputeHours(String(DISPUTE_HOURS_MAX))).toBe(720)
  })

  it('refuses anything else', () => {
    for (const raw of ['0', '721', '-1', '1.5', '48h', '', ' ', 'abc', '1e2', '99999', null, undefined]) {
      expect(parseDisputeHours(raw)).toBeNull()
    }
  })
})

describe('isOverdue', () => {
  const now = new Date('2026-12-17T12:00:00Z')
  it('is true only for an open request past its deadline', () => {
    expect(isOverdue({ status: 'open', respondBy: '2026-12-17T11:59:59Z' }, now)).toBe(true)
    expect(isOverdue({ status: 'open', respondBy: '2026-12-17T12:00:01Z' }, now)).toBe(false)
    expect(isOverdue({ status: 'resolved', respondBy: '2026-12-01T00:00:00Z' }, now)).toBe(false)
    expect(isOverdue({ status: 'open', respondBy: null }, now)).toBe(false)
  })
})

describe('formatLuanda', () => {
  it('shows a UTC instant in Luanda time (UTC+1)', () => {
    const text = formatLuanda('2026-12-19T13:00:00Z')
    expect(text).toContain('19 de dezembro de 2026')
    expect(text).toContain('14:00')
  })

  it('crosses midnight in Luanda, not in UTC', () => {
    expect(formatLuanda('2026-12-19T23:30:00Z')).toContain('20 de dezembro de 2026')
  })
})
