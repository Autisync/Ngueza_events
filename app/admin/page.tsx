import type { Metadata } from 'next'
import { adminProfile } from './guard'
import { decisionQueue, queueCounts, recentAudit, type Decision, type DecisionKind } from '@/lib/admin'
import { switches } from '@/lib/switches'
import { siteHealth } from '@/lib/health'
import { CHECK_LABEL } from '@/lib/health-labels'
import { adminOverview } from '@/lib/dashboard'
import { formatYmd, luandaToday } from '@/lib/project-math'
import { reasonLabel } from '@/lib/report-labels'
import { TOPICS, type Topic } from '@/lib/support'
import { Ask, bandDate, day, DayBand } from '@/app/dash/Day'
import { Card, Columns, Grid, Ranked, dash } from '@/app/dash/parts'
import { Chrome } from './Chrome'
import styles from './admin.module.css'
import { AuditEntry, type AuditRow } from './AuditChanges'

export const metadata: Metadata = { title: 'Administração', robots: { index: false } }
export const dynamic = 'force-dynamic'

const PAUSED: Record<string, string> = {
  bookings_paused: 'Os novos pedidos de reserva estão suspensos.',
  signups_paused: 'A criação de contas está suspensa.',
}

/** The order of the strip, and where each kind is decided. */
const KINDS: { kind: DecisionKind; label: string; href: string }[] = [
  { kind: 'provider', label: 'Parceiros', href: '/admin/fornecedores' },
  { kind: 'document', label: 'Documentos', href: '/admin/fornecedores?estado=all' },
  { kind: 'payment', label: 'Pagamentos', href: '/admin/pagamentos' },
  { kind: 'support', label: 'Apoio', href: '/admin/apoio' },
  { kind: 'report', label: 'Denúncias', href: '/admin/denuncias' },
  { kind: 'flag', label: 'Cancelamentos', href: '/admin/cancelamentos' },
]

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** One queue row in words: what it is, and the page that decides it. */
function decision(d: Decision): { title: string; what: string; href: string; action: string } {
  switch (d.kind) {
    case 'provider': return { title: d.title, what: `Novo parceiro · ${d.detail}`, href: `/admin/fornecedores/${d.refId}`, action: 'Analisar' }
    case 'document': return { title: d.title, what: `${d.detail} por rever, de um parceiro já analisado`, href: `/admin/fornecedores/${d.refId}`, action: 'Rever' }
    case 'payment': return { title: d.title, what: `Comprovativo de pagamento${d.detail ? ` de ${d.detail}` : ''}`, href: `/admin/pagamentos#pagamento-${d.id}`, action: 'Confirmar' }
    case 'support': return { title: TOPICS[d.detail as Topic] ?? 'Pedido de apoio', what: `Pedido de apoio de ${d.title}`, href: `/admin/apoio#apoio-${d.id}`, action: 'Responder' }
    case 'report': return { title: reasonLabel(d.title), what: 'Denúncia', href: `/admin/denuncias#denuncia-${d.id}`, action: 'Decidir' }
    case 'flag': return { title: d.title, what: `${plural(Number.parseInt(d.detail ?? '0', 10), 'reserva cancelada', 'reservas canceladas')} pelo parceiro`, href: `/admin/cancelamentos#aviso-${d.id}`, action: 'Rever' }
  }
}

function waited(since: string | Date, now: Date): { figure: string; under: string; long: string; short: string } {
  const hours = Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 3_600_000))
  const days = Math.floor(hours / 24)
  if (days > 0) return { figure: String(days), under: days === 1 ? 'dia' : 'dias', long: plural(days, 'dia', 'dias'), short: `há ${plural(days, 'dia', 'dias')}` }
  if (hours > 0) return { figure: String(hours), under: hours === 1 ? 'hora' : 'horas', long: plural(hours, 'hora', 'horas'), short: `há ${plural(hours, 'hora', 'horas')}` }
  return { figure: '<1', under: 'hora', long: 'menos de uma hora', short: 'agora' }
}

/**
 * The administrator's first screen (slice 92): what waits on a decision, as
 * one queue with the longest wait first. Anything wrong with the site is a
 * red bar above it, and nothing at all when the site is well: the checks and
 * the switches live on /admin/estado.
 */
export default async function Admin() {
  const profile = await adminProfile()
  const [counts, queue, audit, health, overview, flips] = await Promise.all([
    queueCounts(profile.id), decisionQueue(profile.id), recentAudit(profile.id, 5), siteHealth(),
    adminOverview(profile.id), switches(),
  ])
  const now = new Date()
  const broken = health.filter((h) => !h.healthy)
  const trouble = [
    ...(broken.length ? [`${plural(broken.length, 'verificação falhou', 'verificações falharam')}: ${broken.map((h) => (CHECK_LABEL[h.check] ?? h.check).replace(/ \(.*\)$/, '')).join(', ')}.`] : []),
    ...flips.filter((s) => s.isOn && PAUSED[s.key]).map((s) => PAUSED[s.key]!),
  ]
  const first = queue.items[0]
  const top = first ? decision(first) : null
  const requestsUnit = (n: number) => plural(n, 'pedido', 'pedidos')
  const suppliersUnit = (n: number) => plural(n, 'parceiro', 'parceiros')

  return (
    <main>
      <Chrome title="Administração" active="inicio" counts={counts} bandBelow />
      <div className={styles.bleed}>
        {trouble.length > 0 ? (
          <div className={day.trouble} role="alert">
            <strong>{trouble.join(' ')}</strong>
            <a href="/admin/estado">Ver o estado do site</a>
          </div>
        ) : null}
        <DayBand
          date={bandDate(luandaToday(now))}
          title={queue.total === 0 ? 'Nada à espera' : plural(queue.total, 'decisão à espera', 'decisões à espera')}
          actions={top ? <a className={day.go} href={top.href}>Abrir a mais antiga</a> : undefined}
          strip={{
            label: 'À espera, por tipo',
            leaves: KINDS.map((k) => {
              const w = queue.byKind[k.kind]
              return { key: k.kind, top: k.label, figure: w?.count ?? 0, note: w ? waited(w.oldest, now).short : 'em dia', href: k.href }
            }),
          }}
        >
          <p className={day.text}>
            {first && top ? <>A mais antiga espera há <strong>{waited(first.since, now).long}</strong>: {top.title}.</> : 'Está tudo decidido. Os pedidos novos aparecem aqui, do mais antigo para o mais recente.'}
          </p>
        </DayBand>
      </div>

      <div className={styles.wrap}>
        {queue.items.length > 0 ? (
          <div className={styles.card}>
            <h2>Por decidir</h2>
            <p className={styles.note}>
              {queue.total > queue.items.length ? `As ${queue.items.length} que esperam há mais tempo, de ${queue.total}.` : 'Primeiro, quem espera há mais tempo.'}
            </p>
            <ul className={day.queue}>
              {queue.items.map((d) => {
                const row = decision(d)
                const w = waited(d.since, now)
                return (
                  <Ask key={`${d.kind}-${d.id}`} figure={w.figure} under={w.under} title={row.title}
                       action={<a className={`${dash.btn} ${dash.btnGhost}`} href={row.href} aria-label={`${row.action}: ${row.title}`}>{row.action}</a>}>
                    {row.what}
                  </Ask>
                )
              })}
            </ul>
          </div>
        ) : null}

        <Grid kind="wideNarrow">
          <Card title="Pedidos de reserva por semana" action={{ href: '/admin/metricas', label: 'Ver as métricas' }}>
            <Columns
              caption={`Pedidos de reserva por semana, de ${formatYmd(overview.weeks[0]!.week)} a ${formatYmd(overview.weeks[overview.weeks.length - 1]!.week)}`}
              unit={requestsUnit}
              data={overview.weeks.map((w, i) => ({
                label: formatYmd(w.week, { year: false })!, long: `Semana de ${formatYmd(w.week)}`,
                value: w.count, current: i === overview.weeks.length - 1,
              }))}
            />
          </Card>
          <Card title="Parceiros" note="Sem os perfis de exemplo.">
            <Ranked data={overview.suppliers.map((x) => ({ key: x.key, label: x.label, value: x.count }))} unit={suppliersUnit} />
          </Card>
        </Grid>

        <Card title="Últimas alterações" action={{ href: '/admin/registo#alteracoes', label: 'Ver o registo' }}>
          {audit.length === 0 ? <p className={styles.empty}>Ainda sem alterações registadas.</p>
            : audit.map((a: AuditRow) => <AuditEntry key={a.id} row={a} />)}
        </Card>
      </div>
    </main>
  )
}
