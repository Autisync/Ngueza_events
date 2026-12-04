/**
 * Facts shared by every legal document. Plain data, no JSX, so the unit
 * test that guards the placeholders can import it.
 */

/**
 * The company that operates NGUEZA is being registered. These placeholders
 * are filled once, here, when the registration is complete — never invented.
 */
export const OPERATOR = {
  name: '[DENOMINAÇÃO SOCIAL]',
  nif: '[NIF]',
  seat: '[SEDE]',
} as const

/**
 * Version and effective date shared by the first published set of texts.
 * Before publishing, a migration must insert legal_documents rows (terms,
 * privacy, cancellation) whose version string matches this one; until then
 * every acceptance still records 'provisorio-2026-11'.
 */
export const LEGAL_VERSION = 'Versão 1 · [DATA DE ENTRADA EM VIGOR]'

/**
 * True while the texts are drafts awaiting the owner's and a lawyer's
 * review. Every legal page then shows a draft notice, and
 * tests/unit/legal-placeholders.test.ts refuses to let this become false
 * while any [PLACEHOLDER] remains in a legal page.
 */
export const LEGAL_DRAFT = true

export const PRIVACY_EMAIL = 'privacidade@ngueza.co.ao'
