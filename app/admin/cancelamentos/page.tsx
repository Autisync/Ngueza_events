import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { cancellationFlagQueue } from '@/lib/cancellations'
import { CANCELLATION_BOUNDS, cancellationSettings } from '@/lib/settings'
import { bookingRef, cancellationTally, eventDay } from '@/lib/booking-labels'
import { formatLuanda } from '@/lib/notify'
import { Chrome } from '../Chrome'
import { doReviewCancellationFlag, doSetCancellationSettings } from '../actions'
import { KeysetPager } from '@/app/ui/Pager'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Cancelamentos', robots: { index: false } }
export const dynamic = 'force-dynamic'

/**
 * Parceiros flagged for repeated cancellations (slice 47b, 0069). A flag
 * is raised by the database, once per crossing: so many cancellations of
 * confirmed bookings, by the parceiro, inside the window. There is no
 * money penalty; what to do (a conversation, a suspension) is the
 * administrator's call, made on the supplier's page.
 */
export default async function Cancelamentos({
  searchParams,
}: { searchParams: Promise<{ feito?: string; erro?: string; depois?: string }> }) {
  const profile = await adminProfile()
  const flags = await searchParams
  const [counts, queue, settings] = await Promise.all([
    queueCounts(profile.id),
    cancellationFlagQueue(profile.id, { after: flags.depois }),
    cancellationSettings(profile.id),
  ])

  return (
    <main>
      <Chrome title="Cancelamentos" active="cancelamentos" counts={counts} />
      <div className={styles.wrap}>
        <div className={styles.card}>
          <h2>Cancelamentos repetidos por rever</h2>
          {flags.feito === 'revisto' ? <p className={styles.alert} role="status">Marcado como revisto.</p> : null}
          {flags.erro === 'revisto' ? (
            <p className={`${styles.alert} ${styles.alertBad}`} role="alert">
              Este alerta já tinha sido revisto, talvez por outra pessoa da equipa.
            </p>
          ) : null}
          <p className={styles.note}>
            Um parceiro aparece aqui quando cancela reservas já confirmadas vezes demais num período curto.
            Cancelamentos do cliente, da equipa NGUEZA, pedidos que expiram e pedidos recusados não contam.
            Não há penalização automática: decida o que fazer na página do parceiro.
          </p>
          {queue.flags.length === 0 ? (
            <p className={styles.empty}>Nada por rever.</p>
          ) : (
            queue.flags.map((f) => (
              <div className={styles.audit} key={f.id} id={`aviso-${f.id}`} style={{ fontFamily: 'inherit', fontSize: 'var(--texto-base)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <span>
                    <a href={`/admin/fornecedores/${f.providerId}`}><b>{f.providerName}</b></a>
                    {' · '}
                    {f.cancellations.length} {f.cancellations.length === 1 ? 'cancelamento' : 'cancelamentos'} em{' '}
                    {f.windowDays} dias (limite: {f.threshold})
                  </span>
                  <span className={styles.when}>{formatLuanda(f.createdAt)}</span>
                </div>
                <p style={{ margin: '6px 0', color: 'var(--tinta-2)' }}>
                  No total: {cancellationTally(f.totalCancellations, f.totalBookings)}.
                </p>
                <ul style={{ margin: '0 0 10px', paddingLeft: 18 }}>
                  {f.cancellations.map((x) => (
                    <li key={x.bookingId} style={{ margin: '4px 0' }}>
                      <a href={`/admin/consola/reserva/${x.bookingId}#cronologia`}>Reserva {bookingRef(x.bookingId)}</a>
                      {' '}para {eventDay(x.startsAt)}, cancelada a {eventDay(x.cancelledAt)}
                      {x.reason ? <>: <q>{x.reason}</q></> : null}
                    </li>
                  ))}
                </ul>
                <form action={doReviewCancellationFlag} className={styles.actions} style={{ alignItems: 'center' }}>
                  <input type="hidden" name="flagId" value={f.id} />
                  <label htmlFor={`nota-${f.id}`} className={styles.note} style={{ margin: 0 }}>Nota interna</label>
                  <input className={styles.input} id={`nota-${f.id}`} name="note" maxLength={1000}
                         placeholder="Opcional: o que decidiu" style={{ flex: '1 1 220px', width: 'auto' }} />
                  <button className={`${styles.btn} ${styles.mute}`} type="submit">Marcar como revisto</button>
                </form>
              </div>
            ))
          )}
          <KeysetPager first={flags.depois ? '/admin/cancelamentos' : undefined} firstLabel="Dos primeiros"
                       next={queue.next ? `/admin/cancelamentos?depois=${encodeURIComponent(queue.next)}` : undefined} label="Páginas de alertas" />
        </div>

        {settings ? (
          <div className={styles.card} id="regras">
            <h2>Regras</h2>
            {flags.feito === 'regras' ? <p className={styles.alert} role="status">Regras guardadas.</p> : null}
            {flags.erro === 'regras' ? (
              <p className={`${styles.alert} ${styles.alertBad}`} role="alert">
                Use números inteiros: limite entre {CANCELLATION_BOUNDS.threshold.min} e {CANCELLATION_BOUNDS.threshold.max},
                período entre {CANCELLATION_BOUNDS.windowDays.min} e {CANCELLATION_BOUNDS.windowDays.max} dias,
                mínimo de reservas entre {CANCELLATION_BOUNDS.publicMinBookings.min} e {CANCELLATION_BOUNDS.publicMinBookings.max}.
              </p>
            ) : null}
            <p className={styles.note}>
              As alterações valem a partir do próximo cancelamento; os alertas já abertos mantêm as regras com
              que foram criados. Cada alteração fica no registo, com o seu nome.
            </p>
            <form action={doSetCancellationSettings}>
              <div className={styles.row}>
                <label htmlFor="regras-limite">Alertar a partir de quantos cancelamentos</label>
                <input className={styles.input} id="regras-limite" name="threshold" type="number" inputMode="numeric"
                       min={CANCELLATION_BOUNDS.threshold.min} max={CANCELLATION_BOUNDS.threshold.max} step={1} required
                       defaultValue={settings.threshold} style={{ width: '7rem', flex: '0 0 7rem' }} />
              </div>
              <div className={styles.row}>
                <label htmlFor="regras-dias">Em quantos dias</label>
                <input className={styles.input} id="regras-dias" name="windowDays" type="number" inputMode="numeric"
                       min={CANCELLATION_BOUNDS.windowDays.min} max={CANCELLATION_BOUNDS.windowDays.max} step={1} required
                       defaultValue={settings.windowDays} style={{ width: '7rem', flex: '0 0 7rem' }} />
              </div>
              <div className={styles.row}>
                <label htmlFor="regras-minimo">Mostrar aos clientes a partir de quantas reservas confirmadas</label>
                <input className={styles.input} id="regras-minimo" name="publicMinBookings" type="number" inputMode="numeric"
                       min={CANCELLATION_BOUNDS.publicMinBookings.min} max={CANCELLATION_BOUNDS.publicMinBookings.max} step={1} required
                       defaultValue={settings.publicMinBookings} style={{ width: '7rem', flex: '0 0 7rem' }} />
              </div>
              <div className={styles.actions}>
                <button className={styles.btn} type="submit">Guardar</button>
              </div>
            </form>
          </div>
        ) : null}
      </div>
    </main>
  )
}
