import type { ReactNode } from 'react'
import shared from './shared.module.css'
import styles from './legal.module.css'
import { LegalNav } from './LegalNav'
import { LegalMarkdown } from './LegalMarkdown'
import { legalPage } from '@/lib/legal'
import { LEGAL_DOC, legalDate, type LegalKind } from '@/lib/legal-docs'
import { headingIds, inlineText, parseLegalMarkdown } from '@/lib/legal-markdown'

export type LegalSearch = Promise<{ versao?: string | string[] }>

/**
 * The frame every legal page stands in (slice 90): the title on the blue
 * band, the other documents one tap away, the sections beside the text. It
 * arranges the owner's words and never changes them (CLAUDE.md, «Never
 * automate»).
 */
function Frame({ kind, title, version, sections, children }: {
  kind: LegalKind
  title: string
  version?: ReactNode
  sections: { id: string; text: string }[]
  children: ReactNode
}) {
  const links = sections.map((s) => <li key={s.id}><a href={`#${s.id}`}>{s.text}</a></li>)
  return (
    <main>
      <section className={styles.top}>
        <div className={styles.wrap}>
          <h1 className={styles.title}>{title}</h1>
          {version ? <p className={styles.version}>{version}</p> : null}
        </div>
      </section>
      <div className={styles.docs}><div className={styles.wrap}><LegalNav current={kind} /></div></div>
      <div className={`${styles.wrap} ${styles.columns}`}>
        {links.length > 1 ? (
          <>
            {/* On a phone the sections fold into one line; on a desktop they
                stay beside the text while it scrolls. */}
            <details className={styles.fold}>
              <summary>Neste documento</summary>
              <ol>{links}</ol>
            </details>
            <nav className={styles.toc} aria-label="Neste documento"><ol>{links}</ol></nav>
          </>
        ) : null}
        <article className={`${shared.doc} ${styles.text}`}>{children}</article>
      </div>
    </main>
  )
}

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
    <section className={shared.versions} aria-labelledby="versoes">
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
      <Frame kind={kind} title={doc.label} sections={[]}>
        <p className={shared.lead}>
          Este texto está a ser preparado com apoio jurídico e ainda não está disponível.
        </p>
        <p>Publicaremos aqui este documento assim que estiver pronto.</p>
        {otherVersions}
      </Frame>
    )
  }

  const isCurrent = shown.version === current?.version
  const upcoming = shown.upcoming
  const blocks = parseLegalMarkdown(shown.body)
  const ids = headingIds(blocks)
  const sections = blocks.flatMap((b, i) => (b.t === 'h2' && ids[i] ? [{ id: ids[i], text: inlineText(b.c) }] : []))

  return (
    <Frame
      kind={kind}
      title={shown.title ?? doc.label}
      version={<>
        Versão {shown.version} ·{' '}
        {upcoming ? `entra em vigor a ${legalDate(shown.publishedAt)}`
          : isCurrent ? `em vigor desde ${legalDate(shown.publishedAt)}`
          : `publicada a ${legalDate(shown.publishedAt)}, já substituída`}
      </>}
      sections={sections}
    >
      {!isCurrent ? (
        <div className={shared.note} role="note">
          <p>
            {upcoming ? 'Esta versão ainda não está em vigor.' : 'Esta versão já não está em vigor.'}{' '}
            {current?.hasText ? <a href={doc.href}>Ver a versão em vigor ({current.version})</a> : null}
          </p>
        </div>
      ) : null}
      <LegalMarkdown source={shown.body} classes={{ lead: shared.lead, tableWrap: shared.tableWrap }} />
      {otherVersions}
    </Frame>
  )
}
