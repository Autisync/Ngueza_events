import type { Metadata } from 'next'
import { adminProfile } from '../../guard'
import { queueCounts } from '@/lib/admin'
import { hiddenContentPage } from '@/lib/moderation'
import { HIDDEN_KIND } from '@/lib/moderation-labels'
import { reasonLabel } from '@/lib/report-labels'
import { doRestoreContent } from '../../actions'
import { Chrome } from '../../Chrome'
import styles from '../../admin.module.css'

export const metadata: Metadata = { title: 'Conteúdo escondido', robots: { index: false } }
export const dynamic = 'force-dynamic'

/**
 * What upheld reports hid (slice 58c), newest first, and the one way back:
 * «Repor», which restore_content() logs and tells the owner about.
 */
export default async function Escondidos({
  searchParams,
}: { searchParams: Promise<{ feito?: string; erro?: string; depois?: string }> }) {
  const { feito, erro, depois } = await searchParams
  const profile = await adminProfile()
  const [counts, { items, next }] = await Promise.all([
    queueCounts(profile.id), hiddenContentPage(profile.id, { after: depois }),
  ])

  return (
    <main>
      <Chrome title="Conteúdo escondido" active="denuncias" counts={counts} />
      <div className={styles.wrap}>
        <p className={styles.note}><a className={styles.tap} href="/admin/denuncias">← Denúncias abertas</a></p>
        {feito === 'reposto' ? (
          <p className={styles.alert} role="status">Conteúdo reposto. O dono foi avisado.</p>
        ) : null}
        {erro === 'ja_reposto' ? (
          <p className={styles.alert} role="status">Este conteúdo já tinha sido reposto por outro administrador.</p>
        ) : null}
        <p className={styles.note}>
          Conteúdo escondido depois de uma denúncia confirmada. O dono vê o que foi escondido e o
          motivo; nunca quem denunciou.
        </p>
        {items.length === 0 ? (
          <p className={styles.empty}>{depois ? 'Não há mais conteúdo escondido.' : 'Nada escondido.'}</p>
        ) : (
          items.map((h) => (
            <div className={styles.card} key={h.id}>
              <h2>{HIDDEN_KIND[h.targetType]}{h.providerName ? <> · {h.providerName}</> : null}</h2>
              <p className={styles.note}>
                {reasonLabel(h.reason)} · escondido em{' '}
                {new Date(h.hiddenAt).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}
              </p>
              {h.excerpt ? (
                <blockquote style={{ margin: '0 0 12px', padding: '8px 12px', borderLeft: '3px solid var(--linha)',
                                     fontSize: 'var(--texto-sm)', color: 'var(--tinta-2)' }}>
                  {h.excerpt}
                </blockquote>
              ) : null}
              {!h.exists ? <p className={styles.note}>O dono já apagou este conteúdo.</p> : null}
              <form action={doRestoreContent} className={styles.actions}>
                <input type="hidden" name="hideId" value={h.id} />
                <input className={styles.input} name="note" maxLength={1000}
                       placeholder="Porque repõe (só a equipa vê)" />
                <button className={`${styles.btn} ${styles.go}`} type="submit">Repor</button>
              </form>
              <p style={{ marginTop: 12, fontSize: 'var(--texto-sm)', display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
                <a className={styles.tap} href={`/admin/fornecedores/${h.providerId}`}>Abrir o parceiro →</a>
              </p>
            </div>
          ))
        )}
        {depois || next ? (
          <p className={styles.note} style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
            {depois ? <a className={styles.tap} href="/admin/denuncias/escondidos">← Mais recentes</a> : null}
            {next ? <a className={styles.tap} href={`/admin/denuncias/escondidos?depois=${encodeURIComponent(next)}`}>Seguintes →</a> : null}
          </p>
        ) : null}
      </div>
    </main>
  )
}
