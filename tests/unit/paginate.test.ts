import { describe, expect, it } from 'vitest'
import { pageHref, pageNumbers, paginate } from '@/app/ui/paginate'

const list = Array.from({ length: 23 }, (_, i) => i + 1)

describe('paginate', () => {
  it('shows the first page when the URL says nothing', () => {
    expect(paginate(list, undefined)).toMatchObject({ page: 1, pages: 3, total: 23, from: 1, to: 10 })
  })
  it('gives the last page its remainder', () => {
    const p = paginate(list, '3')
    expect(p.items).toEqual([21, 22, 23])
    expect(p).toMatchObject({ from: 21, to: 23 })
  })
  it('falls back to a real page for anything else in the URL', () => {
    expect(paginate(list, '99').page).toBe(3)
    expect(paginate(list, '0').page).toBe(1)
    expect(paginate(list, '-2').page).toBe(1)
    expect(paginate(list, '2; drop table').page).toBe(1)
    expect(paginate(list, ['2']).page).toBe(1)
  })
  it('is one empty page for an empty list', () => {
    expect(paginate([], '4')).toMatchObject({ page: 1, pages: 1, total: 0, from: 0, to: 0, items: [] })
  })
})

describe('pageNumbers', () => {
  it('prints every page of a short list', () => { expect(pageNumbers(2, 3)).toEqual([1, 2, 3]) })
  it('keeps the ends and the neighbours, with gaps between', () => {
    expect(pageNumbers(6, 12)).toEqual([1, 0, 5, 6, 7, 0, 12])
    expect(pageNumbers(1, 12)).toEqual([1, 2, 0, 12])
  })
})

describe('pageHref', () => {
  it('leaves page 1 as the list address and keeps the filters', () => {
    expect(pageHref('/admin/fornecedores', { estado: 'verified' }, 1)).toBe('/admin/fornecedores?estado=verified')
    expect(pageHref('/reservas', {}, 1)).toBe('/reservas')
  })
  it('adds the page and the anchor', () => {
    expect(pageHref('/reservas', {}, 2, 'pagina', 'anteriores')).toBe('/reservas?pagina=2#anteriores')
    expect(pageHref('/admin/registo', { pagina: '3', avisos: '9' }, 2, 'avisos')).toBe('/admin/registo?pagina=3&avisos=2')
  })
})
