import { describe, expect, it } from 'vitest'
import {
  nextDefaultDate,
  addDays, budgetSummary, daysLeftLabel, daysUntil, dueDate, isItemStatus, itemTiming, percentOf, preparation, shareOf,
  supplierSearchHref,
} from '@/lib/project-math'

/** Slice 50: the planner's arithmetic stays in integer cêntimos. */

// 12:00 in Luanda (UTC+1) on 1 March 2031.
const NOW = new Date('2031-03-01T11:00:00Z')

describe('shareOf', () => {
  it('splits a budget by basis points, in integers', () => {
    expect(shareOf(500_000_000n, 3000)).toBe(150_000_000n) // 30 % of 5 000 000 Kz
    expect(shareOf(500_000_000n, 0)).toBe(0n)
    expect(shareOf(500_000_000n, 10_000)).toBe(500_000_000n)
  })
  it('rounds down to the cêntimo rather than inventing one', () => {
    expect(shareOf(1n, 3333)).toBe(0n)
    expect(shareOf(1_001n, 5000)).toBe(500n)
  })
  it('refuses a share outside 0–100 %', () => {
    expect(() => shareOf(100n, 10_001)).toThrow()
    expect(() => shareOf(100n, -1)).toThrow()
    expect(() => shareOf(100n, 12.5)).toThrow()
  })
})

describe('dueDate', () => {
  it('counts weeks back from the event date', () => {
    expect(dueDate('2031-12-15', 26)).toBe('2031-06-16')
    expect(dueDate('2031-12-15', 0)).toBe('2031-12-15')
  })
  it('crosses month and year boundaries', () => {
    expect(dueDate('2031-01-10', 2)).toBe('2030-12-27')
  })
  it('is null without a valid date', () => {
    expect(dueDate(null, 4)).toBeNull()
    expect(dueDate('15/12/2031', 4)).toBeNull()
  })
})

// The rule of project_due_date (0071, slice 43c); tests/sql/71_project_due_dates.sql
// asserts the same cases against the database.
describe('dueDate with a floor', () => {
  const leads = [52, 26, 12, 8, 4, 1, 0]
  const plan = (date: string, today: string) =>
    leads.map((w) => dueDate(date, w, { longestWeeks: 52, today })!)

  it('a wedding 39 days away across a year boundary: nothing overdue, longest due tomorrow', () => {
    const due = plan('2027-01-28', '2026-12-20')
    expect(due).toEqual(['2026-12-21', '2027-01-09', '2027-01-19', '2027-01-22', '2027-01-25', '2027-01-27', '2027-01-28'])
    expect(due.every((d) => d > '2026-12-20')).toBe(true)
  })

  it('keeps the order of the lead times', () => {
    for (const [date, today] of [['2027-03-01', '2027-02-10'], ['2028-03-01', '2028-02-27'], ['2031-01-05', '2030-11-30']] as const) {
      const due = plan(date, today)
      expect([...due].sort()).toEqual(due)
      expect(due[0]).toBe(addDays(today, 1))
      expect(due.at(-1)).toBe(date)
    }
  })

  it('crosses month ends and leap days', () => {
    // 29 Feb 2028 exists; the window is 1–29 Feb.
    expect(dueDate('2028-02-29', 52, { longestWeeks: 52, today: '2028-01-31' })).toBe('2028-02-01')
    expect(dueDate('2028-02-29', 26, { longestWeeks: 52, today: '2028-01-31' })).toBe('2028-02-15')
    // 2027 has no 29 Feb: the window is the single day 28 Feb → 1 Mar.
    expect(dueDate('2027-03-01', 4, { longestWeeks: 8, today: '2027-02-27' })).toBe('2027-02-28')
  })

  it('changes nothing when the longest lead still fits', () => {
    expect(dueDate('2031-12-15', 26, { longestWeeks: 26, today: '2031-06-01' })).toBe('2031-06-16')
    // Exactly enough: the longest falls due tomorrow either way.
    expect(dueDate('2031-12-15', 26, { longestWeeks: 26, today: '2031-06-15' })).toBe('2031-06-16')
  })

  it('puts every line on the date when it is today, tomorrow or past', () => {
    expect(dueDate('2027-01-10', 12, { longestWeeks: 12, today: '2027-01-10' })).toBe('2027-01-10')
    expect(dueDate('2027-01-11', 12, { longestWeeks: 12, today: '2027-01-10' })).toBe('2027-01-11')
    expect(dueDate('2027-01-01', 12, { longestWeeks: 12, today: '2027-01-10' })).toBe('2027-01-01')
  })

  it('never puts a lead longer than the longest before tomorrow', () => {
    expect(dueDate('2027-01-28', 104, { longestWeeks: 52, today: '2026-12-20' })).toBe('2026-12-21')
    // Nothing compressed (52 weeks fit), yet 104 weeks back is long past.
    expect(dueDate('2028-06-01', 104, { longestWeeks: 52, today: '2026-12-20' })).toBe('2026-12-21')
  })

  it('with a longest lead of 0, keeps the plain date but never before tomorrow', () => {
    expect(dueDate('2027-01-28', 4, { longestWeeks: 0, today: '2026-12-20' })).toBe('2026-12-31')
    expect(dueDate('2027-01-28', 8, { longestWeeks: 0, today: '2027-01-10' })).toBe('2027-01-11')
    expect(dueDate('2027-01-01', 4, { longestWeeks: 0, today: '2027-01-10' })).toBe('2027-01-01')
  })

  it('never falls due before tomorrow while the date is ahead, for any lead', () => {
    const today = '2026-12-20'
    for (let ahead = 2; ahead <= 900; ahead += 7) {
      const date = addDays(today, ahead)
      for (let longest = 0; longest <= 60; longest += 3) {
        for (let w = 0; w <= 120; w += 5) {
          expect(dueDate(date, w, { longestWeeks: longest, today })! >= '2026-12-21').toBe(true)
        }
      }
    }
  })
})

describe('itemTiming', () => {
  const today = '2027-01-10'
  it('is late only after the date has passed, and only while open', () => {
    expect(itemTiming({ dueDate: '2027-01-09', status: 'todo' }, today)).toBe('late')
    expect(itemTiming({ dueDate: '2027-01-09', status: 'doing', compressed: true }, today)).toBe('late')
    expect(itemTiming({ dueDate: '2027-01-10', status: 'todo' }, today)).toBeNull()
    expect(itemTiming({ dueDate: '2027-01-09', status: 'done' }, today)).toBeNull()
    expect(itemTiming({ dueDate: '2027-01-09', status: 'skipped' }, today)).toBeNull()
    expect(itemTiming({ dueDate: null, status: 'todo' }, today)).toBeNull()
  })
  it('is a priority while a compressed date is today or later', () => {
    expect(itemTiming({ dueDate: '2027-01-10', status: 'todo', compressed: true }, today)).toBe('priority')
    expect(itemTiming({ dueDate: '2027-02-01', status: 'todo', compressed: true }, today)).toBe('priority')
  })
})

describe('days left', () => {
  it('counts whole days in Luanda', () => {
    expect(daysUntil('2031-03-01', NOW)).toBe(0)
    expect(daysUntil('2031-03-13', NOW)).toBe(12)
    expect(daysUntil('2031-02-26', NOW)).toBe(-3)
  })
  it('a minute before midnight in Luanda is still today', () => {
    const lateLuanda = new Date('2031-03-01T22:59:00Z') // 23:59 in Luanda
    expect(daysUntil('2031-03-01', lateLuanda)).toBe(0)
  })
  it('says it the way a person would', () => {
    expect(daysLeftLabel('2031-03-01', NOW)).toBe('É hoje')
    expect(daysLeftLabel('2031-03-02', NOW)).toBe('É amanhã')
    expect(daysLeftLabel('2031-03-13', NOW)).toBe('Faltam 12 dias')
    expect(daysLeftLabel('2031-02-28', NOW)).toBe('Foi ontem')
    expect(daysLeftLabel('2031-02-26', NOW)).toBe('Foi há 3 dias')
    expect(daysLeftLabel(null, NOW)).toBeNull()
  })
})

describe('preparation', () => {
  it('is lines treated over lines in total', () => {
    expect(preparation([{ status: 'done' }, { status: 'doing' }, { status: 'todo' }])).toEqual({ done: 1, total: 3, pct: 33 })
  })
  it('an empty plan is 0 %, not done', () => {
    expect(preparation([])).toEqual({ done: 0, total: 0, pct: 0 })
  })
})

describe('budgetSummary', () => {
  const items = [
    { estimateMinor: 150_000_000n, actualMinor: 160_000_000n },
    { estimateMinor: 140_000_000n, actualMinor: null },
    { estimateMinor: null, actualMinor: 5_000_000n },
  ]
  it('adds estimates and actuals, and what is left', () => {
    expect(budgetSummary(500_000_000n, items)).toEqual({
      budget: 500_000_000n, estimated: 290_000_000n, spent: 165_000_000n,
      remaining: 335_000_000n, usedPct: 33, over: false,
    })
  })
  it('leaves "Não preciso" out of Previsto, but not out of Gasto', () => {
    const s = budgetSummary(500_000_000n, [
      ...items, { estimateMinor: 90_000_000n, actualMinor: 1_000_000n, status: 'skipped' },
    ])
    expect(s.estimated).toBe(290_000_000n)
    expect(s.spent).toBe(166_000_000n)
  })
  it('says so when spending passes the budget', () => {
    const s = budgetSummary(100_000_000n, items)
    expect(s.over).toBe(true)
    expect(s.remaining).toBe(-65_000_000n)
    expect(s.usedPct).toBe(165)
  })
  it('has no percentage without a budget', () => {
    const s = budgetSummary(null, items)
    expect(s.remaining).toBeNull()
    expect(s.usedPct).toBeNull()
    expect(s.over).toBe(false)
  })
  it('percentOf divides in integers', () => {
    expect(percentOf(1n, 3n)).toBe(33)
    expect(percentOf(5n, 0n)).toBeNull()
  })
})

describe('statuses and links', () => {
  it('knows its three statuses and nothing else', () => {
    expect(isItemStatus('done')).toBe(true)
    expect(isItemStatus('paid')).toBe(false)
    expect(isItemStatus(undefined)).toBe(false)
  })
  it('links a need to the search, filtered', () => {
    expect(supplierSearchHref({ categorySlug: 'buffet', zona: 'talatona', date: '2099-12-15', guests: 150 }))
      .toBe('/procurar?categoria=buffet&zona=talatona&data=2099-12-15&pessoas=150')
    // A past date is not a useful availability filter.
    expect(supplierSearchHref({ categorySlug: 'djs', date: '2000-01-01' })).toBe('/procurar?categoria=djs')
  })
})

describe('formatting', () => {
  it('writes dates the Angolan way, without a timezone shift', async () => {
    const { formatYmd, monthLabels } = await import('@/lib/project-math')
    expect(formatYmd('2031-12-15')).toBe('15 dez 2031')
    expect(formatYmd('2031-01-01', { year: false })).toBe('1 jan')
    expect(formatYmd(null)).toBeNull()
    expect(monthLabels('2031-06')).toEqual({ short: 'jun', long: 'Junho de 2031' })
  })
})

describe('shares as typed by an administrator', () => {
  it('reads percentages into basis points without floats', async () => {
    const { percentToBp, bpToPercent } = await import('@/lib/project-math')
    expect(percentToBp('30')).toBe(3000)
    expect(percentToBp('2,5')).toBe(250)
    expect(percentToBp('2.55')).toBe(255)
    expect(percentToBp('0')).toBe(0)
    expect(percentToBp('100')).toBe(10_000)
    expect(percentToBp('100,01')).toBeNull()
    expect(percentToBp('abc')).toBeNull()
    expect(percentToBp('-5')).toBeNull()
    expect(bpToPercent(3000)).toBe('30')
    expect(bpToPercent(250)).toBe('2,5')
    expect(bpToPercent(255)).toBe('2,55')
    expect(bpToPercent(5)).toBe('0,05')
  })
})

describe('fixed dates and "Não preciso" (slice 57b)', () => {
  it('leaves skipped lines out of "tratado de"', () => {
    expect(preparation([{ status: 'done' }, { status: 'todo' }, { status: 'skipped' }])).toEqual({ done: 1, total: 2, pct: 50 })
  })
  it('points Natal at the next 25 December', () => {
    expect(nextDefaultDate({ defaultMonth: 12, defaultDay: 25 }, '2026-12-02')).toBe('2026-12-25')
    expect(nextDefaultDate({ defaultMonth: 12, defaultDay: 25 }, '2026-12-26')).toBe('2027-12-25')
    expect(nextDefaultDate({ defaultMonth: null, defaultDay: null }, '2026-12-02')).toBeNull()
  })
  it('puts 29 February on the 28th in a year without it', () => {
    expect(nextDefaultDate({ defaultMonth: 2, defaultDay: 29 }, '2026-12-02')).toBe('2027-02-28')
    expect(nextDefaultDate({ defaultMonth: 2, defaultDay: 29 }, '2027-12-02')).toBe('2028-02-29')
    expect(nextDefaultDate({ defaultMonth: 2, defaultDay: 29 }, '2027-02-28')).toBe('2027-02-28')
  })
})
