import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SATURDAY_RAIL_MIN, pickHomeRail } from '@/lib/home-rail'

// Slice 76 review: the home page's rail rules (plan §4.2 item 4) held only
// in page code no test ran. They are lib/home-rail.ts now.
interface Card { id: string; photo: boolean }
const cards = (n: number, photo = true, prefix = 'c'): Card[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, photo }))
const drawable = (c: Card) => c.photo

describe('pickHomeRail', () => {
  it('shows «Com datas livres neste sábado» from four drawable free venues', () => {
    expect(SATURDAY_RAIL_MIN).toBe(4)
    const rail = pickHomeRail(cards(4), cards(8, true, 'p'), drawable)
    expect(rail).toEqual({ kind: 'saturday', cards: cards(4) })
  })

  it('hides it with one to three, and falls back to parceiros with a photo', () => {
    for (const n of [0, 1, 2, 3]) {
      const rail = pickHomeRail(cards(n), cards(2, true, 'p'), drawable)
      expect(rail, `${n} free`).toEqual({ kind: 'parceiros', cards: cards(2, true, 'p') })
    }
  })

  it('counts only cards whose photo can be drawn: four free with one undrawable is three', () => {
    const free = [...cards(3), { id: 'x', photo: false }]
    expect(pickHomeRail(free, cards(1, true, 'p'), drawable).kind).toBe('parceiros')
  })

  it('never puts a card without a drawable photo in either rail', () => {
    const free = [...cards(4), { id: 'x', photo: false }]
    const sat = pickHomeRail(free, [], drawable)
    expect(sat.kind === 'saturday' && sat.cards.every((c) => c.photo)).toBe(true)
    const fallback = pickHomeRail([], [{ id: 'y', photo: false }, ...cards(2, true, 'p')], drawable)
    expect(fallback).toEqual({ kind: 'parceiros', cards: cards(2, true, 'p') })
  })

  it('is empty when nothing can be drawn', () => {
    expect(pickHomeRail(cards(5, false), cards(5, false, 'p'), drawable)).toEqual({ kind: 'empty' })
    expect(pickHomeRail([], [], drawable)).toEqual({ kind: 'empty' })
  })
})

describe('app/page.tsx takes the rail from pickHomeRail', () => {
  const page = readFileSync(new URL('../../app/page.tsx', import.meta.url), 'utf8')
  it('decides nothing about the rail itself', () => {
    expect(page).toMatch(/pickHomeRail\(free, parceiros, drawable\)/)
    expect(page).not.toMatch(/\.length\s*>=?\s*\d|SATURDAY_RAIL_MIN/)
    // Each rail draws the cards pickHomeRail kept, nothing else.
    expect(page.match(/hits=\{parceiroRail\.cards\}/g)).toHaveLength(2)
  })
})
