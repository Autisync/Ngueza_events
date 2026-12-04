import styles from './shared.module.css'

/**
 * Every legal document, in the order a reader meets them. One list, so a
 * new document is linked from every other one by adding a single row.
 */
export const LEGAL_DOCS = [
  { href: '/termos', label: 'Termos de Utilização' },
  { href: '/privacidade', label: 'Política de Privacidade' },
  { href: '/cancelamento', label: 'Política de Cancelamento' },
  { href: '/condicoes-fornecedores', label: 'Condições para Fornecedores' },
  { href: '/cookies', label: 'Política de Cookies' },
  { href: '/regras-de-conteudo', label: 'Regras de Avaliações e Conteúdos' },
  { href: '/ajuda', label: 'Ajuda' },
] as const

export type LegalHref = (typeof LEGAL_DOCS)[number]['href']

/** Cross-links between the legal pages. The current page is plain text. */
export function LegalNav({ current }: { current: LegalHref }) {
  return (
    <nav className={styles.legalNav} aria-label="Documentos legais">
      {LEGAL_DOCS.map((doc) =>
        doc.href === current ? (
          <span key={doc.href} aria-current="page">{doc.label}</span>
        ) : (
          <a key={doc.href} href={doc.href}>{doc.label}</a>
        ),
      )}
    </nav>
  )
}
