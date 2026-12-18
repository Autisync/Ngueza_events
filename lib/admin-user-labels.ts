/**
 * How the administrators' user screens name things (slice 40c). Pure and
 * free of server imports, so it is unit-tested; the words are pt-PT as
 * written in Angola.
 */
import type { AccountStatus, Role, RoleRefusal } from '@/lib/admin-users'

export const ROLE_LABEL: Record<Role, string> = {
  client: 'Cliente',
  provider: 'Fornecedor',
  admin: 'Administrador',
}

export const STATUS_LABEL: Record<AccountStatus, string> = {
  active: 'Activa',
  suspended: 'Suspensa',
  deleted: 'Eliminada',
}

/** The admin stylesheet's pill tone for each status. */
export const STATUS_TONE: Record<AccountStatus, 'ok' | 'bad' | 'off'> = {
  active: 'ok',
  suspended: 'bad',
  deleted: 'off',
}

/** The button that offers a change to this role. */
export const ROLE_ACTION: Record<Role, string> = {
  admin: 'Tornar administrador',
  client: 'Retirar administração (passa a cliente)',
  provider: 'Retirar administração (passa a fornecedor)',
}

/** Why the database refused a role change (admin_set_role, 0060). */
export const ROLE_REFUSAL_MESSAGE: Record<RoleRefusal, string> = {
  admin: 'Só um administrador com a conta activa pode alterar funções.',
  aal2: 'Para alterar funções, entre com a verificação em dois passos. Esta sessão ainda não a fez.',
  role: 'Essa função não existe.',
  target: 'Esta conta já não existe.',
  unchanged: 'A conta já tem essa função.',
  self: 'Não pode alterar a sua própria função. Peça a outro administrador.',
  transition: 'Aqui só se atribui ou retira a função de administrador.',
  inactive: 'Uma conta suspensa ou eliminada não pode ser administradora.',
  no_supplier: 'Esta conta não tem nenhum fornecedor: ao deixar de ser administradora passa a cliente.',
  last_admin: 'É o último administrador activo. Atribua a função a outra pessoa antes de a retirar.',
}

/** Why the database refused to suspend or reactivate an administrator's
 *  account (profiles_guard_admin_role, 0060), as the constraint it named
 *  without the 'admin_status_' prefix; 'deleted', an erased account
 *  (profiles_guard_erased, 0067); or 'reason', a suspension without a
 *  reason for the person (lib/admin setAccountStatus, slice 35b). */
export const ACCOUNT_STATUS_REFUSALS = ['aal2', 'self', 'admin', 'last_admin', 'reason', 'deleted'] as const
export type AccountStatusRefusal = (typeof ACCOUNT_STATUS_REFUSALS)[number]

export const ACCOUNT_STATUS_REFUSAL_MESSAGE: Record<AccountStatusRefusal, string> = {
  aal2: 'Esta conta é de um administrador: para a suspender ou reactivar, entre com a verificação em dois passos. Esta sessão ainda não a fez.',
  self: 'Não pode suspender a sua própria conta. Peça a outro administrador.',
  admin: 'Só um administrador com a conta activa pode suspender ou reactivar outro administrador.',
  last_admin: 'É o último administrador activo. Atribua a função a outra pessoa antes de suspender esta conta.',
  reason: 'Escreva o motivo da suspensão (entre 3 e 1000 caracteres). A pessoa recebe-o por email.',
  deleted: 'Esta conta foi eliminada: não pode ser reactivada nem suspensa.',
}

export const isAccountStatusRefusal = (v: unknown): v is AccountStatusRefusal =>
  typeof v === 'string' && (ACCOUNT_STATUS_REFUSALS as readonly string[]).includes(v)

export const LEGAL_KIND_LABEL: Record<'terms' | 'privacy' | 'cancellation', string> = {
  terms: 'Termos e condições',
  privacy: 'Política de privacidade',
  cancellation: 'Política de cancelamento',
}

export const LEGAL_CONTEXT_LABEL: Record<'signup' | 'booking', string> = {
  signup: 'Ao criar a conta',
  booking: 'Num pedido de reserva',
}

/** "3 contas", "1 conta": a count with its noun, singular or plural. */
export function countLabel(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}
