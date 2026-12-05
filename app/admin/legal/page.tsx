import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { legalOverview } from '@/lib/legal'
import { LEGAL_DOC, legalDate } from '@/lib/legal-docs'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Documentos legais', robots: { index: false } }
export const dynamic = 'force-dynamic'

/**
 * The six legal documents (slice 41b): the version in force, one already
 * scheduled, and whether the working draft differs from what is published.
 */
export default async function DocumentosLegais() {
  const profile = await adminProfile()
  const [counts, docs] = await Promise.all([queueCounts(profile.id), legalOverview(profile.id)])

  return (
    <main>
      <Chrome title="Documentos legais" active="legal" counts={counts} />
      <div className={styles.wrap}>
        <div className={styles.card}>
          <h2>Documentos legais</h2>
          <p className={styles.note}>
            Os textos são escritos aqui e publicados por um administrador, depois de revistos pelo responsável
            da NGUEZA e por um jurista. Cada publicação é uma versão nova: as anteriores ficam guardadas e
            nunca são alteradas, porque são o que cada pessoa aceitou.
          </p>
          {docs.map((d) => {
            const doc = LEGAL_DOC[d.kind]
            const hasDraft = d.draft.title !== '' || d.draft.body !== ''
            return (
              <a key={d.kind} className={styles.item} href={`/admin/legal/${d.kind}`}>
                <strong>{doc.label}</strong>
                <span className={styles.meta}>
                  {d.current
                    ? d.current.hasText
                      ? `Versão ${d.current.version} · em vigor desde ${legalDate(d.current.publishedAt)}`
                      : `Versão ${d.current.version} · sem texto publicado (a página diz que está em preparação)`
                    : 'Nenhuma versão publicada'}
                </span>
                {d.upcoming ? (
                  <span className={styles.meta}>
                    Versão {d.upcoming.version} entra em vigor a {legalDate(d.upcoming.publishedAt)}
                  </span>
                ) : null}
                <span className={`${styles.pill} ${!hasDraft ? styles.off : d.draftDiffers ? styles.wait : styles.ok}`}>
                  {!hasDraft ? 'Sem rascunho' : d.draftDiffers ? 'Rascunho por publicar' : 'Rascunho igual ao publicado'}
                </span>
                {d.placeholders > 0 ? (
                  <span className={`${styles.pill} ${styles.bad}`}>
                    {d.placeholders} {d.placeholders === 1 ? 'campo por preencher' : 'campos por preencher'}
                  </span>
                ) : null}
              </a>
            )
          })}
        </div>
      </div>
    </main>
  )
}
