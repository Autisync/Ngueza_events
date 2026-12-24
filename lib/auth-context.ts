import 'server-only'

import { formatYmd } from '@/lib/project-math'
import { calendarDate } from '@/lib/safe'

/**
 * What the sign-in and sign-up pages say, from where the visitor is going
 * (slice 43c, V1). The visitor came from a profile with a day picked, or
 * from «Registar negócio»: the heading names that, so signing in reads as
 * a step of what they were doing, not a detour. `next` has already been
 * through safeNext(); this only reads it.
 */
export interface AuthContext { title: string; lede: string }

export function authContext(next: string, mode: 'entrar' | 'criar'): AuthContext {
  const url = new URL(next, 'https://ngueza.invalid')
  const path = url.pathname
  const verb = mode === 'entrar' ? 'Entre' : 'Crie a sua conta'
  if (path === '/registar-negocio' || path.startsWith('/registar-negocio/')) {
    return {
      title: `${verb} para registar o seu negócio`,
      lede: 'Com a conta, regista o negócio, indica os preços e recebe pedidos de clientes.',
    }
  }
  if (path === '/pedir-orcamento') {
    return {
      title: `${verb} para enviar o seu pedido de orçamento`,
      lede: 'O pedido segue para os parceiros da categoria e da zona, que lhe respondem com um preço.',
    }
  }
  if (path.startsWith('/fornecedor/')) {
    const day = calendarDate(url.searchParams.get('data') ?? undefined)
    const label = day ? formatYmd(day) : null
    return {
      title: label ? `${verb} para pedir a reserva de ${label}` : `${verb} para pedir a reserva`,
      lede: label
        ? 'Depois volta à mesma página, com o dia que escolheu já marcado.'
        : 'Depois volta à mesma página para escolher o dia e enviar o pedido.',
    }
  }
  if (path === '/painel' || path.startsWith('/painel/')) {
    return { title: `${verb} para gerir o seu negócio`, lede: 'Reservas, pedidos e avaliações do seu negócio.' }
  }
  if (path === '/reservas' || path.startsWith('/reservas/')) {
    return { title: `${verb} para ver as suas reservas`, lede: 'Os seus pedidos e reservas, num só lugar.' }
  }
  return mode === 'entrar'
    ? { title: 'Entrar', lede: 'Aceda à sua conta.' }
    : { title: 'Criar conta', lede: 'Precisa de conta para reservar, pedir orçamentos e avaliar um serviço.' }
}
