import { describe, expect, it } from 'vitest'
import { capacityLine, offeringKind, offeringKindLines, startingUnit } from '@/lib/painel-labels'
import { readinessWarnings, someNames } from '@/lib/category-labels'

/**
 * Slice 59d: the painel's sentence per kind of offering, the capacity line,
 * the unit a new offering starts in, and the readiness warnings on
 * /admin/categorias.
 */

describe('the painel overview, one sentence per kind of offering', () => {
  it('names each kind present, once, in a fixed order', () => {
    expect(offeringKindLines([
      { fulfilmentModel: 'on_request', durationMinutes: null },
      { fulfilmentModel: 'capacity_slot', durationMinutes: 30 },
      { fulfilmentModel: 'capacity_slot', durationMinutes: 60 },
      { fulfilmentModel: 'exclusive_slot', durationMinutes: null },
    ], 'venue')).toEqual([
      'Espaço: cada reserva confirmada ocupa a data inteira.',
      'Marcações: o cliente escolhe uma hora livre dentro do seu horário.',
      'Por pedido: cada trabalho é combinado consigo antes.',
    ])
  })

  it('a time slot without a duration is a free window', () => {
    expect(offeringKind({ fulfilmentModel: 'capacity_slot', durationMinutes: null })).toBe('window')
    expect(offeringKindLines([{ fulfilmentModel: 'capacity_slot', durationMinutes: null }], 'service'))
      .toEqual(['Por horário: o cliente indica o período de que precisa.'])
  })

  it('with nothing yet: a venue reads as a space, anyone else is told to add a service', () => {
    expect(offeringKindLines([], 'venue')).toEqual(['Espaço: cada reserva confirmada ocupa a data inteira.'])
    expect(offeringKindLines([], 'service')[0]).toMatch(/^Ainda sem serviços/)
  })

  it('no longer says «Serviço: pode atender vários clientes no mesmo dia»', () => {
    const all = offeringKindLines([
      { fulfilmentModel: 'capacity_slot', durationMinutes: null },
      { fulfilmentModel: 'capacity_slot', durationMinutes: 30 },
    ], 'service').join(' ')
    expect(all).not.toMatch(/vários clientes no mesmo dia/)
  })
})

describe('capacityLine', () => {
  it('says how many at once and who changes it', () => {
    expect(capacityLine(1)).toBe('Atende 1 cliente de cada vez. Para mudar, fale com a equipa NGUEZA.')
    expect(capacityLine(3)).toBe('Atende até 3 clientes ao mesmo tempo. Para mudar, fale com a equipa NGUEZA.')
  })
})

describe('startingUnit', () => {
  const units = [
    { slug: 'event', isActive: true }, { slug: 'aula', isActive: true }, { slug: 'visita', isActive: false },
  ]
  it('starts in the category default when it is offered', () => {
    expect(startingUnit(units, { priceUnit: 'aula' })).toBe('aula')
  })
  it('falls back to «evento» for an inactive, unknown or absent default', () => {
    expect(startingUnit(units, { priceUnit: 'visita' })).toBe('event')
    expect(startingUnit(units, { priceUnit: 'nada' })).toBe('event')
    expect(startingUnit(units, { priceUnit: null })).toBe('event')
    expect(startingUnit(units, undefined)).toBe('event')
  })
})

describe('readinessWarnings', () => {
  const ready = { categories: 3, withoutDefaults: [], inactiveUnits: [], withoutDocuments: [] }

  it('a vertical with everything says nothing', () => {
    expect(readinessWarnings(ready)).toEqual([])
  })

  it('names what is missing, whole or in part', () => {
    expect(readinessWarnings({ ...ready, withoutDocuments: ['A', 'B', 'C'], inactiveUnits: ['aula', 'visita'] })).toEqual([
      'Sem documentos pedidos (54a)', 'Unidade "aula" inactiva', 'Unidade "visita" inactiva',
    ])
    expect(readinessWarnings({ ...ready, withoutDocuments: ['Pintura'], withoutDefaults: ['A', 'B', 'C'] })).toEqual([
      'Sem documentos pedidos (54a): Pintura', 'Sem valores por omissão para novos serviços',
    ])
    expect(readinessWarnings({ ...ready, withoutDefaults: ['Limpeza'] })).toEqual(['Sem valores por omissão: Limpeza'])
  })

  it('a vertical with nothing to pick, or unknown, says so', () => {
    expect(readinessWarnings({ ...ready, categories: 0 })).toEqual(['Sem categorias que um parceiro possa escolher'])
    expect(readinessWarnings(undefined)).toEqual(['Sem categorias que um parceiro possa escolher'])
  })

  it('keeps a long list short', () => {
    expect(someNames(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a, b, c, d e mais 2')
    expect(someNames(['a', 'b'])).toBe('a, b')
  })
})
