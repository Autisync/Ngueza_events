/**
 * Supplier-facing labels for a listing's verification state. One map,
 * used by the painel list and each business page — the business page
 * used to hand-roll a ternary that showed a suspended listing as
 * "Por submeter".
 */
export const VERIFICATION_STATUS: Record<string, { label: string; cls: 'pillOff' | 'pillWait' | 'pillOk' | 'pillBad' }> = {
  unverified: { label: 'Por submeter', cls: 'pillOff' },
  pending: { label: 'Em análise', cls: 'pillWait' },
  verified: { label: 'Verificado', cls: 'pillOk' },
  rejected: { label: 'Rejeitado — pode corrigir e voltar a submeter', cls: 'pillBad' },
  suspended: { label: 'Suspenso', cls: 'pillBad' },
}

/** `documents`: how many the listing has sent. A pending listing with
 *  none is not «Em análise» — there is nothing to analyse (slice 43c, S0). */
export const verificationLabel = (status: string, documents?: number) =>
  status === 'pending' && documents === 0
    ? { label: 'Faltam documentos', cls: 'pillWait' as const }
    : VERIFICATION_STATUS[status] ?? VERIFICATION_STATUS.unverified!
