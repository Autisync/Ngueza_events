/**
 * The seeded people the suite signs in as (seed/demo/00_providers.sql).
 * Ids, not names: the seed fixes them, and a renamed demo account must not
 * silently sign the suite in as somebody else.
 */
export const PERSONAS = {
  /** Manuel Kiala, owner of Salão Horizonte (one business). */
  owner: { id: '40000000-0000-0000-0000-000000000001', email: 'dono.horizonte@exemplo.ao', aal: 'aal1' },
  /** João Baptista, a client. */
  client: { id: '40000000-0000-0000-0000-000000000091', email: 'joao.cliente@exemplo.ao', aal: 'aal1' },
  /** Ana Paula, a client with one seeded booking: she books the
   *  appointments, so João's pages stay as the setup project left them. */
  ana: { id: '40000000-0000-0000-0000-000000000090', email: 'ana.cliente@exemplo.ao', aal: 'aal1' },
  /** Sara Mendes, owner of Salão Central and of the parceiros the suite
   *  makes (queue-rows.ts, appointment-rows.ts). */
  seller: { id: '40000000-0000-0000-0000-000000000006', email: 'dono.centro@exemplo.ao', aal: 'aal1' },
  /** The administrator, on a session that has passed a second factor, as
   *  /admin requires with ADMIN_REQUIRE_MFA=1. */
  admin: { id: '40000000-0000-0000-0000-000000000099', email: 'admin@ngueza.co.ao', aal: 'aal2' },
} as const

export type PersonaName = keyof typeof PERSONAS

export const HORIZONTE = {
  id: '50000000-0000-0000-0000-000000000001',
  slug: 'salao-horizonte-talatona',
  name: 'Salão Horizonte',
} as const
