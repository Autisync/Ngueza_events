import styles from './shared.module.css'
import { LegalNav } from './LegalNav'
import { LegalMarkdown } from './LegalMarkdown'
import { legalPage } from '@/lib/legal'
import { LEGAL_DOC, legalDate, type LegalKind } from '@/lib/legal-docs'

export type LegalSearch = Promise<{ versao?: string | string[] }>

/**
 * One public legal document (slice 41b): the version in force, read from
 * the database and rendered from its Markdown on the server. ?versao=
 * shows any other published version. With no text in force (the 0042
 * placeholders, or nothing published yet) it says the text is being
 * prepared, as these pages always have.
 */
export async function LegalDocumentPage({ kind, searchParams }: { kind: LegalKind; searchParams: LegalSearch }) {
  const { versao } = await searchParams
  const requested = typeof versao === 'string' ? versao.slice(0, 40) : null
  const { current, shown, versions } = await legalPage(kind, requested)
  const doc = LEGAL_DOC[kind]
  const link = (version: string) => `${doc.href}?versao=${encodeURIComponent(version)}`
  const others = versions.filter((v) => v.hasText && v.version !== shown?.version)

  const otherVersions = others.length > 0 ? (
    <section className={styles.versions} aria-labelledby="versoes">
      <h2 id="versoes">Outras versões</h2>
      <ul>
        {others.map((v) => (
          <li key={v.version}>
            <a href={link(v.version)}>Versão {v.version}</a>
            {' · '}
            {v.upcoming ? `entra em vigor a ${legalDate(v.publishedAt)}`
              : v.version === current?.version ? `em vigor desde ${legalDate(v.publishedAt)}`
              : `publicada a ${legalDate(v.publishedAt)}`}
          </li>
        ))}
      </ul>
    </section>
  ) : null

  if (!shown || shown.body === null) {
    return (
      <main className={styles.page}>
        <div className={`${styles.icon} ${styles.iconWait}`} aria-hidden="true">···</div>
        <h1 className={styles.title}>{doc.label}</h1>
        <p className={styles.body}>
          Este texto está a ser preparado com apoio jurídico e ainda não está disponível.
        </p>
        <p className={styles.body}>Publicaremos aqui este documento assim que estiver pronto.</p>
        {otherVersions}
        <a className={styles.back} href="/">← Voltar</a>
        <LegalNav current={kind} />
      </main>
    )
  }

  const isCurrent = shown.version === current?.version
  const upcoming = shown.upcoming

  return (
    <main className={`${styles.page} ${styles.doc}`}>
      <h1 className={styles.title}>{shown.title ?? doc.label}</h1>
      <p className={styles.version}>
        Versão {shown.version} ·{' '}
        {upcoming ? `entra em vigor a ${legalDate(shown.publishedAt)}`
          : isCurrent ? `em vigor desde ${legalDate(shown.publishedAt)}`
          : `publicada a ${legalDate(shown.publishedAt)}, já substituída`}
      </p>
      {!isCurrent ? (
        <div className={styles.note} role="note">
          <p>
            {upcoming ? 'Esta versão ainda não está em vigor.' : 'Esta versão já não está em vigor.'}{' '}
            {current?.hasText ? <a href={doc.href}>Ver a versão em vigor ({current.version})</a> : null}
          </p>
        </div>
      ) : null}
      <LegalMarkdown source={shown.body} classes={{ lead: styles.lead, tableWrap: styles.tableWrap }} />
      {otherVersions}
      <a className={styles.back} href="/">← Voltar</a>
      <LegalNav current={kind} />
    </main>
  )
}
