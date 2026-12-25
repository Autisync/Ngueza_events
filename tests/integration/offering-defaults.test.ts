import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSystem } from '@/lib/db'
import { categoryOfferingDefaults } from '@/lib/painel'
import {
  categoryInput, categoryTree, createCategory, setVerticalActive, updateCategory, verticalReadiness,
  type CategoryInput,
} from '@/lib/taxonomy'
import { readinessWarnings } from '@/lib/category-labels'

/**
 * Slice 59d (0080): offering defaults per category, set by an administrator
 * at /admin/categorias, read by the painel's «Novo serviço» form as a
 * visitor would, and the readiness of a vertical before it opens. Every
 * call runs as the person it is for: the administrator, a client, a
 * visitor.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const CLIENT = '40000000-0000-0000-0000-000000000090'
const stamp = Date.now()

const base = (fields: Partial<CategoryInput> & { parentId: string | null; slug: string; name: string }): CategoryInput => ({
  icon: null, defaultSupplierType: 'service', sortOrder: 0, isAssignable: true,
  defaultServicePlace: null, defaultDurationMinutes: null, defaultPriceUnit: null, ...fields,
})

let root = ''
let lessons = ''
let other = ''

beforeAll(async () => {
  // A new vertical starts closed (createCategory); its leaves open with it.
  const r = await createCategory(ADMIN, base({
    parentId: null, slug: `t59d-aulas-${stamp}`, name: 'Aulas (teste 59d)',
    defaultServicePlace: 'at_client', defaultPriceUnit: 'aula',
  }))
  if (!r.ok) throw new Error('root')
  root = r.id
  const a = await createCategory(ADMIN, base({
    parentId: root, slug: `t59d-linguas-${stamp}`, name: 'Línguas (teste 59d)', defaultDurationMinutes: 60,
  }))
  const b = await createCategory(ADMIN, base({ parentId: root, slug: `t59d-musica-${stamp}`, name: 'Música (teste 59d)' }))
  if (!a.ok || !b.ok) throw new Error('leaves')
  lessons = a.id
  other = b.id
})

afterAll(async () => {
  await asSystem(async (c) => {
    await c.query(`delete from document_requirements where category_id in ($1, $2, $3)`, [root, lessons, other])
    await c.query(`delete from categories where id in ($1, $2)`, [lessons, other])
    await c.query(`delete from categories where id = $1`, [root])
  })
})

describe('offering defaults, as the administrator sets them', () => {
  it('stores its own values and shows what each category inherits', async () => {
    const tree = await categoryTree(ADMIN)
    const leaf = tree.find((n) => n.id === lessons)!
    expect(leaf.defaults).toEqual({ servicePlace: null, durationMinutes: 60, priceUnit: null })
    expect(leaf.resolvedDefaults).toEqual({ servicePlace: 'at_client', durationMinutes: 60, priceUnit: 'aula' })
    expect(tree.find((n) => n.id === other)!.resolvedDefaults)
      .toEqual({ servicePlace: 'at_client', durationMinutes: null, priceUnit: 'aula' })
  })

  it('refuses a duration off the five-minute grid and an unknown unit, by field', async () => {
    const parsed = categoryInput.safeParse({
      parentId: root, slug: 'x-59d', name: 'Xis', defaultSupplierType: 'service', defaultDurationMinutes: '47',
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) expect(parsed.error.issues[0]?.path[0]).toBe('defaultDurationMinutes')
    const tree = await categoryTree(ADMIN)
    const leaf = tree.find((n) => n.id === lessons)!
    expect(await updateCategory(ADMIN, lessons, base({
      parentId: root, slug: leaf.slug, name: leaf.name, defaultPriceUnit: 'nao-existe',
    }))).toEqual({ ok: false, reason: 'unit' })
  })

  it('a client cannot change them: RLS matches no row', async () => {
    const tree = await categoryTree(ADMIN)
    const leaf = tree.find((n) => n.id === lessons)!
    await updateCategory(CLIENT, lessons, base({
      parentId: root, slug: leaf.slug, name: leaf.name, defaultDurationMinutes: 15,
    }))
    expect((await categoryTree(ADMIN)).find((n) => n.id === lessons)!.defaults.durationMinutes).toBe(60)
  })
})

describe('the readiness of a vertical (warnings, never a block)', () => {
  it('names the documents no requirement asks for and the inactive unit', async () => {
    const r = (await verticalReadiness(ADMIN)).get(root)!
    expect(r).toEqual({
      categories: 2, withoutDefaults: [], inactiveUnits: ['aula'],
      withoutDocuments: ['Línguas (teste 59d)', 'Música (teste 59d)'],
    })
    expect(readinessWarnings(r)).toEqual(['Sem documentos pedidos (54a)', 'Unidade "aula" inactiva'])
  })

  it('a requirement on one leaf, and a vertical left with no defaults for the other', async () => {
    await asSystem((c) => c.query(
      `insert into document_requirements (kind, category_id) values ('identity', $1)`, [lessons],
    ))
    const tree = await categoryTree(ADMIN)
    const top = tree.find((n) => n.id === root)!
    await updateCategory(ADMIN, root, base({ parentId: null, slug: top.slug, name: top.name, isAssignable: false }))
    const r = (await verticalReadiness(ADMIN)).get(root)!
    expect(r.withoutDocuments).toEqual(['Música (teste 59d)'])
    expect(r.withoutDefaults).toEqual(['Música (teste 59d)'])
    expect(r.inactiveUnits).toEqual([])
    expect(readinessWarnings(r)).toEqual([
      'Sem documentos pedidos (54a): Música (teste 59d)', 'Sem valores por omissão: Música (teste 59d)',
    ])
  })

  it('opening with warnings still works, and a visitor then reads the defaults', async () => {
    expect(readinessWarnings((await verticalReadiness(ADMIN)).get(root))).not.toEqual([])
    const top = (await categoryTree(ADMIN)).find((n) => n.id === root)!
    await updateCategory(ADMIN, root, base({
      parentId: null, slug: top.slug, name: top.name, isAssignable: false, defaultServicePlace: 'remote',
    }))
    // Closed: a visitor reads the leaf's own row (RLS is per row) but
    // inherits nothing from the closed root it cannot see.
    expect(await categoryOfferingDefaults(lessons)).toEqual({ servicePlace: null, durationMinutes: 60, priceUnit: null })
    expect(await setVerticalActive(ADMIN, root, true)).toEqual({ ok: true })
    expect(await categoryOfferingDefaults(lessons)).toEqual({ servicePlace: 'remote', durationMinutes: 60, priceUnit: null })
    expect(await setVerticalActive(ADMIN, root, false)).toEqual({ ok: true })
  })

  it('an unknown category reads as no defaults', async () => {
    expect(await categoryOfferingDefaults('00000000-0000-0000-0000-000000000000'))
      .toEqual({ servicePlace: null, durationMinutes: null, priceUnit: null })
  })
})
