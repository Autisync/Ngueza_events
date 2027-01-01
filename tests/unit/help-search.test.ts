import { describe, expect, it } from 'vitest'
import { HELP_HITS, matchHelp } from '@/lib/help-search'
import { answerGroups, bookingSteps, COMMON } from '@/app/ajuda/answers'

const all = answerGroups(48).flatMap((g) => g.items)
const first = (q: string) => matchHelp(all, q)[0]?.id

describe('the search on /ajuda (slice 90)', () => {
  it('answers what people write, with or without accents', () => {
    expect(first('O parceiro não responde')).toBe('sem-resposta')
    expect(first('PARCEIRO NAO RESPONDE')).toBe('sem-resposta')
    expect(first('esqueci a senha')).toBe('nao-consigo-entrar')
    expect(first('quero o meu dinheiro de volta')).toBe('reembolso')
    expect(first('como pagar')).toBe('como-pagar')
    expect(first('cancelamento')).toBe('quero-cancelar')
    expect(first('isto é burla?')).toBe('outra-conta')
  })

  it('shows few, and nothing for nothing', () => {
    expect(matchHelp(all, 'pagamento parceiro reserva').length).toBe(HELP_HITS)
    for (const q of ['', '   ', 'a', 'como é que', '??', 'xyzzy']) expect(matchHelp(all, q)).toEqual([])
  })
})

describe('the addresses on /ajuda', () => {
  it('are unique, and the common questions exist', () => {
    const ids = [...answerGroups(48).map((g) => g.id), ...all.map((x) => x.id), 'como-funciona', 'pagar', 'contacto']
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of COMMON) expect(ids).toContain(id)
    // Linked to from listings, emails and the booking page.
    for (const id of ['como-funciona', 'pagar', 'verificado', 'cancelar', 'problemas', 'contacto']) expect(ids).toContain(id)
  })
  it('has the five steps of a booking', () => expect(bookingSteps(48)).toHaveLength(5))
})
