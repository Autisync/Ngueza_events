import { afterAll, describe, expect, it } from 'vitest'
import { asSystem } from '@/lib/db'
import {
  createPriceUnit, listPriceUnits, perUnit, priceUnits, setPriceUnitActive, updatePriceUnit,
} from '@/lib/price-units'

/**
 * Slice 53 — price units are rows (0050). An administrator adds, renames
 * and retires them without a deploy; the labels reach every page from the
 * table.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const CLIENT = '40000000-0000-0000-0000-000000000090'
const SLUG = `teste-${Date.now()}`

afterAll(async () => {
  await asSystem((c) => c.query(`delete from price_units where slug = $1`, [SLUG]))
})

describe('price units', () => {
  it('holds the four original units, active, with Portuguese labels', async () => {
    const units = await priceUnits()
    const bySlug = new Map(units.map((u) => [u.slug, u]))
    expect(bySlug.get('event')).toMatchObject({ label: 'evento', isActive: true })
    expect(bySlug.get('person')).toMatchObject({ label: 'pessoa', countsPeople: true })
    // More are rows already, switched off until a vertical needs them.
    expect(bySlug.get('m2')).toMatchObject({ label: 'm²', isActive: false })
    expect(perUnit('m²')).toBe('por m²')
  })

  it('lets an administrator add, rename and retire one', async () => {
    expect(await createPriceUnit(ADMIN, { slug: SLUG, label: 'sessão', plural: 'sessões', countsPeople: false, sortOrder: 500 }))
      .toBe('ok')
    expect(await createPriceUnit(ADMIN, { slug: SLUG, label: 'outra', plural: 'outras', countsPeople: false, sortOrder: 500 }))
      .toBe('slug_taken')
    await updatePriceUnit(ADMIN, SLUG, { label: 'sessão de 1 hora', plural: 'sessões de 1 hora', countsPeople: false, sortOrder: 500 })
    await setPriceUnitActive(ADMIN, SLUG, false)
    const row = (await listPriceUnits(ADMIN)).find((u) => u.slug === SLUG)
    expect(row).toMatchObject({ label: 'sessão de 1 hora', isActive: false, services: 0 })
  })

  it('is refused for a non-administrator', async () => {
    await expect(
      createPriceUnit(CLIENT, { slug: `${SLUG}-x`, label: 'x', plural: 'x', countsPeople: false, sortOrder: 0 }),
    ).rejects.toThrow()
  })
})
