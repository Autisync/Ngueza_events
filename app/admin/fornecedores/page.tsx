import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts, verificationQueue } from '@/lib/admin'
import { Chrome } from '../Chrome'
import { paginate } from '@/app/ui/paginate'
import { Pager } from '@/app/ui/Pager'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Parceiros', robots: { index: false } }
export const dynamic = 'force-dynamic'

const FILTERS = [
  { key: 'pending', label: 'Em análise' },
  { key: 'verified', label: 'Verificados' },
  { key: 'rejected', label: 'Rejeitados' },
  { key: 'suspended', label: 'Suspensos' },
  { key: 'unverified', label: 'Por submeter' },
  // «Verificado» needs every required paper (0068, slice 54a).
  { key: 'sem_selo', label: 'Sem selo' },
  { key: 'tolerancia', label: 'Em tolerância' },
  { key: 'all', label: 'Todos' },
]

/** The queue is already sorted oldest-first (verificationQueue's own
 *  `order by p.updated_at asc`) — this just makes that age visible, so
 *  working top-to-bottom is the obvious thing to do, not something an
 *  admin has to remember on their own. */
function daysWaiting(updatedAt: string): string {
  const ms = Date.now() - new Date(updatedAt).getTime()
  const days = Math.floor(ms / 86_400_000)
  if (days <= 0) return 'Hoje'
  if (days === 1) return '1 dia em análise'
  return `${days} dias em análise`
}

export default async function Fornecedores({
  searchParams,
}: { searchParams: Promise<{ estado?: string; pagina?: string }> }) {
  const profile = await adminProfile()
  const { estado, pagina } = await searchParams
  const status = FILTERS.some((f) => f.key === estado) ? estado! : 'pending'

  const [counts, queue] = await Promise.all([
    queueCounts(profile.id),
    verificationQueue(profile.id, status),
  ])

  const page = paginate(queue, pagina)

  return (
    <main>
      <Chrome title="Parceiros" active="fornecedores" counts={counts} />
      <div className={styles.wrap}>
        <nav className={styles.filterRow} aria-label="Estado da verificação">
          {FILTERS.map((f) => (
            <a key={f.key} className={styles.filterChip} href={`/admin/fornecedores?estado=${f.key}`}
               aria-current={f.key === status ? 'page' : undefined}>
              {f.label}
            </a>
          ))}
        </nav>

        {queue.length === 0 ? (
          <p className={styles.empty}>
            {status === 'pending' ? 'Nada à espera. Bom sinal.' : 'Nenhum parceiro neste estado.'}
          </p>
        ) : (
          page.items.map((p) => (
            <a className={styles.item} key={p.id} href={`/admin/fornecedores/${p.id}`}>
              <strong>{p.name}</strong>
              <span className={styles.meta}>
                {p.categoryName} · {p.locationName} · {p.ownerEmail}
              </span>
              <span>
                <span className={`${styles.pill} ${
                  p.verificationStatus === 'verified' ? styles.ok
                  : p.verificationStatus === 'pending' ? styles.wait
                  : p.verificationStatus === 'unverified' ? styles.off : styles.bad}`}>
                  {p.verificationStatus === 'verified' ? 'Verificado'
                    : p.verificationStatus === 'pending' ? 'Em análise'
                    : p.verificationStatus === 'rejected' ? 'Rejeitado'
                    : p.verificationStatus === 'suspended' ? 'Suspenso' : 'Por submeter'}
                </span>
                <span className={`${styles.pill} ${styles.off}`}>
                  {p.documentCount} {p.documentCount === 1 ? 'documento' : 'documentos'}
                </span>
                <span className={`${styles.pill} ${styles.off}`}>
                  {p.serviceCount} {p.serviceCount === 1 ? 'serviço' : 'serviços'}
                </span>
                {p.isPublished ? <span className={`${styles.pill} ${styles.ok}`}>Visível</span> : null}
                {status === 'pending' ? (
                  <span className={`${styles.pill} ${styles.wait}`}>{daysWaiting(p.submittedAt)}</span>
                ) : null}
              </span>
            </a>
          ))
        )}
        <Pager page={page} path="/admin/fornecedores" params={{ estado: status }} label="Páginas de parceiros" />
      </div>
    </main>
  )
}
