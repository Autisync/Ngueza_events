import { describe, expect, it } from 'vitest'
import {
  footerCategories, railCategories, searchPicker, suppliedVerticals, type CategoryOption,
} from '@/lib/categories'

// The home page's pills and rail and the footer's «Categorias» are read
// off the categories with supply (slice 76). These fixtures are rows, as
// category_paths returns them; no name here is special to the code.
const opt = (id: string, root: string, extra: Partial<CategoryOption> = {}): CategoryOption => ({
  id, slug: `slug-${id}`, name: `Nome ${id}`, parentId: id === root ? null : root,
  rootId: root, rootSlug: `slug-${root}`, rootName: `Nome ${root}`,
  depth: id === root ? 0 : 1, icon: id === root ? `icon-${root}` : null,
  defaultSupplierType: 'service', isAssignable: id !== root, ...extra,
})

const oneVertical = [opt('r1', 'r1'), opt('a', 'r1'), opt('b', 'r1'), opt('c', 'r1')]
const twoVerticals = [...oneVertical, opt('r2', 'r2'), opt('d', 'r2')]

describe('suppliedVerticals', () => {
  it('lists each vertical with supply once, in the order given, with its own icon', () => {
    expect(suppliedVerticals(twoVerticals)).toEqual([
      { id: 'r1', slug: 'slug-r1', name: 'Nome r1', icon: 'icon-r1' },
      { id: 'r2', slug: 'slug-r2', name: 'Nome r2', icon: 'icon-r2' },
    ])
  })

  it('knows a vertical from its leaves when the root row itself is not listed', () => {
    expect(suppliedVerticals([opt('d', 'r2')])).toEqual([{ id: 'r2', slug: 'slug-r2', name: 'Nome r2', icon: null }])
  })

  it('is empty without supply', () => {
    expect(suppliedVerticals([])).toEqual([])
  })
})

describe('railCategories', () => {
  it('is the picker without its «Tudo em …» headings, at most the limit', () => {
    const picker = searchPicker(twoVerticals)
    expect(picker.options.map((o) => o.id)).toEqual(['r1', 'a', 'b', 'c', 'r2', 'd'])
    expect(railCategories(picker.options, 12).map((o) => o.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(railCategories(picker.options, 2).map((o) => o.id)).toEqual(['a', 'b'])
    expect(railCategories(picker.options, -1)).toEqual([])
  })

  it('lists only what the picker lists (the same categories as /procurar)', () => {
    const picker = searchPicker(oneVertical)
    const ids = new Set(picker.options.map((o) => o.id))
    for (const tile of railCategories(picker.options, 12)) expect(ids.has(tile.id)).toBe(true)
  })

  it('keeps a picker of headings only, so the rail is never empty while the picker is not', () => {
    const headings = [opt('r1', 'r1', { isAssignable: true })]
    expect(railCategories(searchPicker(headings).options, 12).map((o) => o.id)).toEqual(['r1'])
  })
})

describe('footerCategories', () => {
  it('names the verticals once there are two', () => {
    expect(footerCategories(twoVerticals, 5).map((c) => c.slug)).toEqual(['slug-r1', 'slug-r2'])
  })

  it('names the one vertical’s categories otherwise, at most the limit', () => {
    expect(footerCategories(oneVertical, 5).map((c) => c.slug)).toEqual(['slug-a', 'slug-b', 'slug-c'])
    expect(footerCategories(oneVertical, 2).map((c) => c.slug)).toEqual(['slug-a', 'slug-b'])
  })

  it('keeps category order, the order administrators gave the tree, not supply', () => {
    const reversed = [...oneVertical].reverse()
    expect(footerCategories(reversed, 5).map((c) => c.slug)).toEqual(reversed.filter((c) => c.id !== c.rootId).map((c) => c.slug))
  })

  it('is empty without supply', () => {
    expect(footerCategories([], 5)).toEqual([])
  })
})
