import 'server-only'

import { z } from 'zod'
import { asUser, asVisitor } from '@/lib/db'

/**
 * What a price is per (0050, slice 53): evento, hora, m², aula… Rows an
 * administrator manages, never a union in code. The labels used to live in
 * three maps in the app; they come from the table now, through the queries
 * that read a service (lib/search.ts, lib/provider.ts, lib/painel.ts,
 * lib/event-plans.ts) and through this file for the service form.
 */

export interface PriceUnit {
  slug: string
  /** Singular, as in "180 000 Kz por evento". */
  label: string
  plural: string
  /** A price per person: the planner multiplies it by the guest count. */
  countsPeople: boolean
  sortOrder: number
  isActive: boolean
}

/** "por evento", "por m²". Every unit reads naturally after "por". */
export const perUnit = (label: string | null | undefined): string | null =>
  label ? `por ${label}` : null

function toUnit(r: any): PriceUnit {
  return {
    slug: r.slug, label: r.label, plural: r.plural, countsPeople: r.counts_people,
    sortOrder: r.sort_order, isActive: r.is_active,
  }
}

/** Every unit, retired ones included, in display order. Public data. */
export async function priceUnits(): Promise<PriceUnit[]> {
  return asVisitor(async (c) => {
    const { rows } = await c.query(
      `select slug, label, plural, counts_people, sort_order, is_active
         from price_units order by sort_order, label`,
    )
    return rows.map(toUnit)
  })
}

// ---- administration -------------------------------------------------

export const priceUnitInput = z.object({
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(40),
  label: z.string().trim().min(1).max(40),
  plural: z.string().trim().min(1).max(40),
  countsPeople: z.boolean().default(false),
  sortOrder: z.coerce.number().int().min(0).max(10000).default(100),
})
export type PriceUnitInput = z.infer<typeof priceUnitInput>

export interface AdminPriceUnit extends PriceUnit { services: number }

export async function listPriceUnits(adminId: string): Promise<AdminPriceUnit[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query(
      `select u.slug, u.label, u.plural, u.counts_people, u.sort_order, u.is_active,
              (select count(*) from services s where s.price_unit = u.slug and s.is_active)::int as services
         from price_units u order by u.sort_order, u.label`,
    )
    return rows.map((r: any) => ({ ...toUnit(r), services: r.services }))
  })
}

/** New units start active: an administrator adds one because it is needed. */
export async function createPriceUnit(adminId: string, input: PriceUnitInput): Promise<'ok' | 'slug_taken'> {
  try {
    await asUser(adminId, (c) =>
      c.query(
        `insert into price_units (slug, label, plural, counts_people, sort_order) values ($1, $2, $3, $4, $5)`,
        [input.slug, input.label, input.plural, input.countsPeople, input.sortOrder],
      ),
    )
    return 'ok'
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return 'slug_taken'
    throw error
  }
}

/** The slug is what services store, so it is fixed once created. */
export async function updatePriceUnit(
  adminId: string, slug: string, input: Omit<PriceUnitInput, 'slug'>,
): Promise<void> {
  await asUser(adminId, (c) =>
    c.query(
      `update price_units set label = $2, plural = $3, counts_people = $4, sort_order = $5 where slug = $1`,
      [slug, input.label, input.plural, input.countsPeople, input.sortOrder],
    ),
  )
}

/**
 * Retiring a unit takes it out of the service form. Services already
 * priced in it keep it, and keep saying what they are per.
 */
export async function setPriceUnitActive(adminId: string, slug: string, active: boolean): Promise<void> {
  await asUser(adminId, (c) => c.query(`update price_units set is_active = $2 where slug = $1`, [slug, active]))
}
