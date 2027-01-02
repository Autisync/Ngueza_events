import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts, paymentQueue } from '@/lib/admin'
import { formatMinor } from '@/lib/money'
import { doDecidePayment } from '../actions'
import { Chrome } from '../Chrome'
import { paginate } from '@/app/ui/paginate'
import { Pager } from '@/app/ui/Pager'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Pagamentos', robots: { index: false } }
export const dynamic = 'force-dynamic'

export default async function Pagamentos({
  searchParams,
}: { searchParams: Promise<{ erro?: string; pagina?: string }> }) {
  const { erro, pagina } = await searchParams
  const profile = await adminProfile()
  const [counts, payments] = await Promise.all([queueCounts(profile.id), paymentQueue(profile.id)])

  const page = paginate(payments, pagina)

  return (
    <main>
      <Chrome title="Pagamentos" active="pagamentos" counts={counts} />
      <div className={styles.wrap}>
        {erro === 'ja_decidido' ? <p className={styles.alert} role="status">Este comprovativo já tinha sido decidido por outro administrador.</p> : null}
        <p className={styles.note} style={{ marginBottom: 16 }}>
          O pagamento acontece directamente entre cliente e parceiro — a NGUEZA nunca recebe
          nem transfere dinheiro. Isto confirma apenas que o comprovativo é legível e plausível;
          o parceiro continua a decidir, no seu próprio ecrã, quando a reserva fica confirmada.
        </p>
        {payments.length === 0 ? (
          <p className={styles.empty}>Nenhum comprovativo por rever.</p>
        ) : (
          page.items.map((p) => (
            <div className={styles.card} key={p.id} id={`pagamento-${p.id}`}>
              <h2>{formatMinor(BigInt(p.amountMinor))}</h2>
              <p className={styles.note}>
                {p.providerName} · {p.clientName ?? p.clientEmail ?? 'cliente'} ·{' '}
                {new Date(p.createdAt).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}
              </p>
              {p.reference ? (
                <p style={{ fontSize: 'var(--texto-sm)', color: 'var(--tinta-2)', margin: '0 0 10px' }}>
                  Referência: {p.reference}
                </p>
              ) : null}
              {p.documentId ? (
                <p style={{ marginBottom: 12 }}>
                  <a className={styles.tap} href={`/api/admin/comprovativo?id=${p.documentId}`} target="_blank" rel="noopener">
                    Ver comprovativo →
                  </a>
                </p>
              ) : null}
              <div className={styles.actions}>
                <form action={doDecidePayment}>
                  <input type="hidden" name="paymentId" value={p.id} />
                  <input type="hidden" name="decision" value="confirmed" />
                  <button className={`${styles.btn} ${styles.go}`} type="submit">Plausível</button>
                </form>
                <form action={doDecidePayment}>
                  <input type="hidden" name="paymentId" value={p.id} />
                  <input type="hidden" name="decision" value="failed" />
                  <button className={`${styles.btn} ${styles.no}`} type="submit">Rejeitar</button>
                </form>
              </div>
            </div>
          ))
        )}
        <Pager page={page} path="/admin/pagamentos" label="Páginas de comprovativos" />
      </div>
    </main>
  )
}
