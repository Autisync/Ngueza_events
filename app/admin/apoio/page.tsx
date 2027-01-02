import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { isOverdue, supportQueue, TOPICS } from '@/lib/support'
import { DISPUTE_HOURS_MAX, DISPUTE_HOURS_MIN, platformSettings } from '@/lib/settings'
import { formatLuanda } from '@/lib/notify'
import { Chrome } from '../Chrome'
import { doResolveSupport, doSetDisputeHours } from '../actions'
import { paginate } from '@/app/ui/paginate'
import { Pager } from '@/app/ui/Pager'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Apoio', robots: { index: false } }
export const dynamic = 'force-dynamic'

/**
 * The help inbox (slice 35): oldest first, so nobody waits longest.
 * Fraud first, then anything past its deadline (the query's order,
 * lib/support supportQueue). A request opened by a
 * client's refund dispute (slice 35b, 0067) shows its deadline, in
 * Luanda time, and links to the booking where both statements are.
 */
export default async function Apoio({
  searchParams,
}: { searchParams: Promise<{ feito?: string; erro?: string; pagina?: string }> }) {
  const profile = await adminProfile()
  const flags = await searchParams
  const [counts, open, settings] = await Promise.all([
    queueCounts(profile.id), supportQueue(profile.id, 'open'), platformSettings(profile.id),
  ])
  const now = new Date()

  const page = paginate(open, flags.pagina)

  return (
    <main>
      <Chrome title="Apoio" active="apoio" counts={counts} />
      <div className={styles.wrap}>
        <div className={styles.card}>
          <h2>Pedidos de ajuda por responder</h2>
          <p className={styles.note}>
            Responda por email ao endereço indicado e marque como resolvido. Pedidos sobre burlas primeiro,
            depois os que passaram do prazo.
          </p>
          {open.length === 0 ? (
            <p className={styles.empty}>Nada por responder.</p>
          ) : (
            page.items.map((r) => {
              const late = isOverdue(r, now)
              return (
                <div className={styles.audit} key={r.id} id={`apoio-${r.id}`} style={{ fontFamily: 'inherit', fontSize: 'var(--texto-base)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <span>
                      <b>{r.dispute ? 'Disputa de devolução' : TOPICS[r.topic]}</b>
                      {r.bookingRef ? <> · reserva <b>{r.bookingRef}</b></> : null} ·{' '}
                      <a href={`mailto:${r.email}?subject=${encodeURIComponent(`NGUEZA — ${TOPICS[r.topic]}`)}`}>{r.email}</a>
                    </span>
                    <span className={styles.when}>
                      {new Date(r.createdAt).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}
                    </span>
                  </div>
                  {r.respondBy ? (
                    <p style={{ margin: '8px 0 0' }}>
                      <span className={`${styles.pill} ${late ? styles.bad : styles.wait}`} style={{ marginTop: 0 }}>
                        {late ? 'Prazo ultrapassado' : 'Responder até'}
                      </span>{' '}
                      {formatLuanda(r.respondBy)} (hora de Luanda)
                    </p>
                  ) : null}
                  <p style={{ whiteSpace: 'pre-line', margin: '8px 0', color: 'var(--tinta)' }}>{r.message}</p>
                  {r.dispute ? (
                    <p style={{ margin: '0 0 8px' }}>
                      <a href={`/admin/consola/reserva/${r.dispute.bookingId}#cronologia`}>
                        Ver a reserva, a devolução declarada e a resposta do cliente
                      </a>
                    </p>
                  ) : null}
                  <form action={doResolveSupport}>
                    <input type="hidden" name="requestId" value={r.id} />
                    <button className={`${styles.btn} ${styles.mute}`} type="submit">Marcar como resolvido</button>
                  </form>
                </div>
              )
            })
          )}
          <Pager page={page} path="/admin/apoio" label="Páginas de pedidos de ajuda" />
        </div>

        {settings ? (
          <div className={styles.card} id="prazo">
            <h2>Prazo para responder a uma disputa</h2>
            {flags.feito === 'prazo' ? <p className={styles.alert} role="status">Prazo guardado.</p> : null}
            {flags.erro === 'prazo' ? (
              <p className={`${styles.alert} ${styles.alertBad}`} role="alert">
                Indique um número inteiro de horas, entre {DISPUTE_HOURS_MIN} e {DISPUTE_HOURS_MAX}.
              </p>
            ) : null}
            <p className={styles.note}>
              Quando um cliente diz que não recebeu uma devolução, abre-se aqui um pedido de ajuda com este
              prazo. Mudar o prazo vale para as disputas seguintes; as já abertas mantêm o seu.
            </p>
            <form action={doSetDisputeHours} className={styles.actions} style={{ alignItems: 'center' }}>
              <label htmlFor="prazo-horas" className={styles.note} style={{ margin: 0 }}>Horas</label>
              <input className={styles.input} id="prazo-horas" name="hours" type="number" inputMode="numeric"
                     min={DISPUTE_HOURS_MIN} max={DISPUTE_HOURS_MAX} step={1} required
                     defaultValue={settings.disputeResponseHours} style={{ width: '7rem' }} />
              <button className={styles.btn} type="submit">Guardar</button>
            </form>
          </div>
        ) : null}
      </div>
    </main>
  )
}
