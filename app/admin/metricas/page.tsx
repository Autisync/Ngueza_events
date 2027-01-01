import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { dashboardMetrics, providerHealthReport, type PeriodCounts } from '@/lib/analytics'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Métricas', robots: { index: false } }
export const dynamic = 'force-dynamic'

const nf = new Intl.NumberFormat('pt-AO')

/** This month against the same days of the last, in words: the sign alone
 *  says nothing when last month had none. */
function against(now: number, before: number): string {
  if (before === 0) return now === 0 ? 'Nenhum também no mês passado' : 'No mês passado, até este dia, nenhum'
  const diff = Math.round(((now - before) / before) * 100)
  return `${diff === 0 ? 'O mesmo que' : `${nf.format(Math.abs(diff))}% ${diff > 0 ? 'acima de' : 'abaixo de'}`} ${nf.format(before)} no mês passado, até este dia`
}

export default async function Metricas() {
  const profile = await adminProfile()
  const [counts, metrics, health] = await Promise.all([
    queueCounts(profile.id),
    dashboardMetrics(profile.id),
    providerHealthReport(profile.id),
  ])

  const stale = health.filter((h) => h.isStale)
  const { month, previous } = metrics
  const steps = [
    { label: 'Pesquisas', now: month.searches, before: previous.searches },
    { label: 'Perfis vistos', now: month.providerViews, before: previous.providerViews },
    { label: 'Pedidos de reserva', now: month.bookingRequests, before: previous.bookingRequests },
    { label: 'Reservas confirmadas', now: metrics.confirmed, before: metrics.previousConfirmed },
  ]
  const widest = Math.max(1, ...steps.map((x) => x.now))
  const figures: [string, keyof PeriodCounts][] = [
    ['Pesquisas', 'searches'], ['Pesquisas sem resultados', 'zeroResults'], ['Perfis vistos', 'providerViews'],
    ['Contactos revelados', 'contactReveals'], ['Pedidos de reserva', 'bookingRequests'], ['Inscrições na newsletter', 'newsletterSignups'],
  ]

  return (
    <main>
      <Chrome title="Métricas" active="metricas" counts={counts} />
      <div className={styles.wrap}>
        <div className={styles.card}>
          <h2>Da pesquisa à reserva, este mês</h2>
          <p className={styles.note}>
            Cada barra é comparada com a maior. Uma pessoa pode pesquisar e abrir perfis várias vezes.
          </p>
          <ol className={styles.funnel}>
            {steps.map((x) => (
              <li key={x.label}>
                <strong>{x.label}</strong><b>{nf.format(x.now)}</b>
                <i style={{ width: `${(x.now / widest) * 100}%` }} aria-hidden="true" />
                <small>{against(x.now, x.before)}</small>
              </li>
            ))}
          </ol>
        </div>

        <div className={styles.card}>
          <h2>Os números todos</h2>
          <table className={styles.table}>
            <thead>
              <tr><th scope="col">O quê</th><th scope="col" className={styles.num}>Hoje</th><th scope="col" className={styles.num}>Este mês</th><th scope="col" className={styles.num}>Mês passado, até este dia</th></tr>
            </thead>
            <tbody>
              {figures.map(([label, key]) => (
                <tr key={key}>
                  <td><strong>{label}</strong></td>
                  <td className={styles.num} data-nome="Hoje">{nf.format(metrics.today[key])}</td>
                  <td className={styles.num} data-nome="Este mês">{nf.format(metrics.month[key])}</td>
                  <td className={styles.num} data-nome="Mês passado, até este dia">{nf.format(metrics.previous[key])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className={styles.card}>
          <h2>Conversão</h2>
          <p className={styles.note}>
            Cada contacto revelado sem um pedido de reserva é uma reserva potencialmente
            combinada fora da plataforma.
          </p>
          <div className={styles.row}>
            <span>Contactos revelados, no total de contactos e pedidos deste mês</span>
            <span>
              <strong>{metrics.leakageRatioPct === null ? 'Ainda sem dados' : `${metrics.leakageRatioPct}%`}</strong>
            </span>
          </div>
          <div className={styles.row}>
            <span>Pesquisas sem resultado, este mês</span>
            <span>
              <strong>{metrics.zeroResultRatePct === null ? 'Ainda sem dados' : `${metrics.zeroResultRatePct}%`}</strong>
            </span>
          </div>
          <div className={styles.row}>
            <span>Pedidos deste mês já pagos ou concluídos</span>
            <span>
              <strong>
                {metrics.requestToConfirmedPct === null ? 'Ainda sem dados' : `${metrics.requestToConfirmedPct}%`}
              </strong>
            </span>
          </div>
        </div>

        <div className={styles.card}>
          <h2>Saúde dos parceiros</h2>
          <p className={styles.note}>
            Um parceiro sem pedidos deixa de manter o calendário; um calendário desactualizado
            dá uma resposta de disponibilidade errada.
          </p>
          {stale.length === 0 ? (
            <p className={styles.empty}>Nenhum parceiro inactivo há mais de 30 dias.</p>
          ) : (
            stale.map((h) => (
              <div className={styles.row} key={h.providerId}>
                <span>{h.name}</span>
                <span>
                  <span className={`${styles.pill} ${styles.bad}`}>Inactivo</span>
                  {h.expiryRatePct !== null ? (
                    <span className={`${styles.pill} ${styles.wait}`}>
                      {h.expiryRatePct}% de pedidos expiram
                    </span>
                  ) : null}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </main>
  )
}
