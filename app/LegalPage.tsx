import type { ReactNode } from 'react'
import styles from './shared.module.css'
import { LegalNav, type LegalHref } from './LegalNav'
import { LEGAL_DRAFT, LEGAL_VERSION, OPERATOR, PRIVACY_EMAIL } from './legal-meta'

export { LEGAL_DRAFT, LEGAL_VERSION, OPERATOR, PRIVACY_EMAIL }

/** Long-form legal document: title, version line, sections, cross-links. */
export function LegalPage({
  current,
  title,
  children,
}: {
  current: LegalHref
  title: string
  children: ReactNode
}) {
  return (
    <main className={`${styles.page} ${styles.doc}`}>
      <h1 className={styles.title}>{title}</h1>
      <p className={styles.version}>{LEGAL_VERSION}</p>
      {LEGAL_DRAFT ? (
        <div className={styles.note} role="note">
          <p>
            <strong>Rascunho.</strong> Este texto está em revisão e ainda não está em vigor. Os campos entre
            parênteses rectos serão preenchidos antes da publicação.
          </p>
        </div>
      ) : null}
      {children}
      <a className={styles.back} href="/">← Voltar</a>
      <LegalNav current={current} />
    </main>
  )
}

/** The operator, as one sentence, for the opening of each document. */
export function OperatorLine() {
  return (
    <>
      <strong>{OPERATOR.name}</strong> (sociedade em constituição), NIF {OPERATOR.nif}, com sede em{' '}
      {OPERATOR.seat}
    </>
  )
}

export function PrivacyEmail() {
  return <a href={`mailto:${PRIVACY_EMAIL}`}>{PRIVACY_EMAIL}</a>
}
