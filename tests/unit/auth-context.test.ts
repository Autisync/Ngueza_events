import { describe, expect, it } from 'vitest'
import { authContext } from '@/lib/auth-context'
import { safeNext } from '@/lib/safe'

/**
 * Slice 43c, V1: the sign-in and sign-up pages say what signing in is for,
 * from `next`, which has already been through safeNext().
 */
describe('authContext', () => {
  it('parceiro registration gets its own heading', () => {
    expect(authContext('/registar-negocio', 'entrar').title).toBe('Entre para registar o seu negócio')
    expect(authContext('/registar-negocio', 'criar').title).toBe('Crie a sua conta para registar o seu negócio')
  })

  it('a profile with a day picked names the day', () => {
    const next = '/fornecedor/salao-horizonte-talatona?mes=2037-12&data=2037-12-15&espaco=60000000-0000-0000-0000-000000000001#reservar'
    expect(authContext(next, 'entrar').title).toBe('Entre para pedir a reserva de 15 dez 2037')
    expect(authContext('/fornecedor/salao-horizonte-talatona#reservar', 'entrar').title).toBe('Entre para pedir a reserva')
    // A hand-typed impossible day is no day.
    expect(authContext('/fornecedor/x?data=2037-02-30', 'entrar').title).toBe('Entre para pedir a reserva')
  })

  it('quote requests, the painel and bookings', () => {
    expect(authContext('/pedir-orcamento?categoria=x', 'entrar').title).toBe('Entre para enviar o seu pedido de orçamento')
    expect(authContext('/painel/abc', 'entrar').title).toBe('Entre para gerir o seu negócio')
    expect(authContext('/reservas/abc', 'entrar').title).toBe('Entre para ver as suas reservas')
  })

  it('anything else is the plain page, and copy never says «fornecedor»', () => {
    expect(authContext('/conta', 'entrar')).toEqual({ title: 'Entrar', lede: 'Aceda à sua conta.' })
    expect(authContext('/conta', 'criar').title).toBe('Criar conta')
    for (const next of ['/registar-negocio', '/pedir-orcamento', '/fornecedor/x?data=2037-12-15', '/painel', '/reservas', '/conta']) {
      for (const mode of ['entrar', 'criar'] as const) {
        const c = authContext(next, mode)
        expect(`${c.title} ${c.lede}`).not.toMatch(/fornecedor/i)
      }
    }
  })

  it('an off-site next never reaches it: safeNext falls back first', () => {
    expect(authContext(safeNext('https://evil.example/registar-negocio'), 'entrar').title).toBe('Entrar')
    expect(authContext(safeNext('//evil.example/painel'), 'entrar').title).toBe('Entrar')
  })
})
