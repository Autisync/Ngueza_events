import { describe, expect, it } from 'vitest'
import { HERO_FALLBACK, heroSubtitle, inSentence, listPt } from '@/lib/home-copy'

/** Slice 80: the home subtitle names real rows, never names from code. */
describe('the home hero subtitle', () => {
  it('joins a list as pt-PT writes it', () => {
    expect(listPt([])).toBe('')
    expect(listPt(['a'])).toBe('a')
    expect(listPt(['a', 'b'])).toBe('a e b')
    expect(listPt(['a', 'b', 'c'])).toBe('a, b e c')
  })

  it('lowercases a sentence capital, never an acronym', () => {
    expect(inSentence('Salões de festas')).toBe('salões de festas')
    expect(inSentence('DJs')).toBe('DJs')
    expect(inSentence('Limpeza')).toBe('limpeza')
    expect(inSentence('A')).toBe('A')
  })

  it('names the first two categories and zones, with the sentence capital on the first', () => {
    expect(heroSubtitle(['DJs', 'Salões de festas', 'Maquilhagem'], ['Talatona', 'Belas']))
      .toBe('DJs e salões de festas em Talatona e Belas, com o preço e as datas livres antes de sair de casa.')
    expect(heroSubtitle(['DJs'], ['Talatona'])).toBe('DJs em Talatona, com o preço e as datas livres antes de sair de casa.')
  })

  it('says there is more only when there is', () => {
    expect(heroSubtitle(['Limpeza'], ['A', 'B', 'C'])).toContain('em A, B e outras zonas de Luanda,')
    expect(heroSubtitle(['Limpeza'], ['A', 'B'])).not.toContain('outras')
  })

  it('falls back to the plain promise when either list is empty', () => {
    expect(heroSubtitle([], ['Talatona'])).toBe(HERO_FALLBACK)
    expect(heroSubtitle(['DJs'], [])).toBe(HERO_FALLBACK)
  })
})
