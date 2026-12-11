import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts, reportQueue, type QueuedReport } from '@/lib/admin'
import { TARGET_KIND, reasonLabel } from '@/lib/report-labels'
import { bookingRef } from '@/lib/booking-labels'
import { doResolveReport } from '../actions'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Denúncias', robots: { index: false } }
export const dynamic = 'force-dynamic'

/** Who reported (slice 58): an account, a visitor's confirmed email, or
 *  nobody known. A supplier never sees this page. */
function reporterLine(r: QueuedReport): string {
  if (!r.reporter) return 'Denunciante desconhecido'
  return r.reporter.kind === 'account'
    ? `Conta: ${r.reporter.email}`
    : `Visitante, email confirmado: ${r.reporter.email}`
}

/** Where to look at what was reported. */
function TargetLinks({ r }: { r: QueuedReport }) {
  const links: Array<[string, string]> = []
  if (r.targetType === 'booking') links.push([`/admin/consola/reserva/${r.targetId}`, `Abrir a reserva ${bookingRef(r.targetId)} →`])
  if (r.providerSlug && r.targetType !== 'booking') {
    links.push([`/fornecedor/${r.providerSlug}${r.targetType === 'review' ? '#avaliacoes' : ''}`, 'Ver a página pública →'])
  }
  if (r.providerId) links.push([`/admin/fornecedores/${r.providerId}`, 'Abrir o fornecedor →'])
  if (links.length === 0) return <p className={styles.note}>O conteúdo denunciado já não existe.</p>
  return (
    <p style={{ marginTop: 12, fontSize: '0.9rem', display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
      {links.map(([href, label]) => <a key={href} href={href}>{label}</a>)}
    </p>
  )
}

export default async function Denuncias({
  searchParams,
}: { searchParams: Promise<{ erro?: string }> }) {
  const { erro } = await searchParams
  const profile = await adminProfile()
  const [counts, reports] = await Promise.all([queueCounts(profile.id), reportQueue(profile.id)])

  return (
    <main>
      <Chrome title="Denúncias" active="denuncias" counts={counts} />
      <div className={styles.wrap}>
        {erro === 'ja_decidida' ? <p className={styles.alert} role="status">Esta denúncia já tinha sido decidida por outro administrador.</p> : null}
        {reports.length === 0 ? (
          <p className={styles.empty}>Nenhuma denúncia aberta.</p>
        ) : (
          reports.map((r) => (
            <div className={styles.card} key={r.id}>
              <h2>{reasonLabel(r.reason)}</h2>
              <p className={styles.note}>
                {TARGET_KIND[r.targetType]}
                {r.providerName ? <> · {r.providerName}</> : null} ·{' '}
                {reporterLine(r)} ·{' '}
                {new Date(r.createdAt).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}
              </p>
              {r.reviewComment ? (
                <blockquote style={{ margin: '0 0 12px', padding: '8px 12px', borderLeft: '3px solid var(--linha)',
                                     fontSize: '0.9rem', color: 'var(--tinta-2)' }}>
                  {r.reviewComment}
                </blockquote>
              ) : null}
              {r.detail ? (
                <p style={{ fontSize: '0.94rem', color: 'var(--tinta-2)' }}>{r.detail}</p>
              ) : null}
              <div className={styles.actions}>
                <form action={doResolveReport}>
                  <input type="hidden" name="reportId" value={r.id} />
                  <input type="hidden" name="outcome" value="upheld" />
                  <input className={styles.input} name="note" placeholder="O que foi feito" />
                  <button className={`${styles.btn} ${styles.no}`} type="submit">
                    Confirmar denúncia
                  </button>
                </form>
                <form action={doResolveReport}>
                  <input type="hidden" name="reportId" value={r.id} />
                  <input type="hidden" name="outcome" value="dismissed" />
                  <button className={`${styles.btn} ${styles.mute}`} type="submit">
                    Arquivar
                  </button>
                </form>
              </div>
              <TargetLinks r={r} />
            </div>
          ))
        )}
      </div>
    </main>
  )
}
