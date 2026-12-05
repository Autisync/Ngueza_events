import styles from './shared.module.css'
import { LEGAL_DOC, LEGAL_KINDS, type LegalKind } from '@/lib/legal-docs'

/**
 * Cross-links between the legal pages: the six documents (lib/legal-docs.ts)
 * and Ajuda. The current page is plain text.
 */
export function LegalNav({ current }: { current?: LegalKind }) {
  return (
    <nav className={styles.legalNav} aria-label="Documentos legais">
      {LEGAL_KINDS.map((kind) =>
        kind === current ? (
          <span key={kind} aria-current="page">{LEGAL_DOC[kind].label}</span>
        ) : (
          <a key={kind} href={LEGAL_DOC[kind].href}>{LEGAL_DOC[kind].label}</a>
        ),
      )}
      <a href="/ajuda">Ajuda</a>
    </nav>
  )
}
