import { afterEach, describe, expect, it } from 'vitest'
import { asSystem } from '@/lib/db'
import { setServiceAreas } from '@/lib/onboarding'
import { getProvider } from '@/lib/provider'
import { search } from '@/lib/search'

/**
 * Slice 55 — where a supplier works, and whose street is shown (0051).
 * Runs against the seeded demo catalogue: Salão Horizonte, in Talatona,
 * owned by 40000000-…-0001.
 */

const OWNER = '40000000-0000-0000-0000-000000000001'
const STRANGER = '40000000-0000-0000-0000-000000000091'
const SLUG = 'salao-horizonte-talatona'

const horizonte = async () => (await getProvider(SLUG))!

/** A município Horizonte is not in, and no seeded supplier is in. */
async function emptyMunicipio(): Promise<string> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `select l.id from locations l
        where l.level = 'municipality' and l.is_active
          and not exists (select 1 from providers p where p.location_id = l.id)
        order by l.name limit 1`,
    )
    return rows[0]!.id
  })
}

afterEach(async () => {
  await asSystem(async (c) => {
    const p = await c.query<{ id: string }>(`select id from providers where slug = $1`, [SLUG])
    await c.query(`delete from provider_service_areas where provider_id = $1`, [p.rows[0]!.id])
    await c.query(`update providers set address_visibility = 'public' where id = $1`, [p.rows[0]!.id])
  })
})

describe('address privacy', () => {
  it('shows public premises their street, and hides it otherwise', async () => {
    const before = await horizonte()
    expect(before.addressVisibility).toBe('public')
    expect(before.addressLine).not.toBeNull()

    await asSystem((c) => c.query(`update providers set address_visibility = 'after_booking' where slug = $1`, [SLUG]))
    const after = await horizonte()
    expect(after.addressLine).toBeNull()
    expect(after.lat).toBeNull()
    // The rest of the profile is untouched.
    expect(after.name).toBe(before.name)
  })
})

describe('service areas', () => {
  it('lets the owner set them, and search finds the supplier there', async () => {
    const elsewhere = await emptyMunicipio()
    const p = await horizonte()
    expect((await search({ locationId: elsewhere })).hits.some((h) => h.id === p.id)).toBe(false)

    await setServiceAreas(OWNER, p.id, [elsewhere])
    expect((await horizonte()).serviceAreas).toHaveLength(1)
    expect((await search({ locationId: elsewhere })).hits.some((h) => h.id === p.id)).toBe(true)

    // Saving an empty set removes them.
    await setServiceAreas(OWNER, p.id, [])
    expect((await horizonte()).serviceAreas).toHaveLength(0)
  })

  it('ignores another person setting someone else\'s areas', async () => {
    const p = await horizonte()
    await setServiceAreas(STRANGER, p.id, [await emptyMunicipio()])
    expect((await horizonte()).serviceAreas).toHaveLength(0)
  })
})
