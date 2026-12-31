import type { Metadata } from 'next'
import { BackLink } from '@/app/dash/parts'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { providerBookings } from '@/lib/booking'
import {
  appointmentWhen, byResponseDeadline, formatWhen, providerStatusLabel, responseDeadline, STATUS_CLASS, TRANSITION_ERROR,
} from '@/lib/booking-labels'

// painel.module.css names its pill modifiers .pillWait/.pillOk/.pillBad/
// .pillOff (combined with a base .pill), not the bare names STATUS_CLASS
// returns — this maps one to the other rather than adding a second,
// inconsistent naming convention to that stylesheet.
const PILL_CLASS = { wait: 'pillWait', ok: 'pillOk', bad: 'pillBad', off: 'pillOff' } as const
import { ownedProvider, ownedResources, ownedServices } from '@/lib/painel'
import { doBlockDate } from '@/app/booking-actions'
import { paginate } from '@/app/ui/paginate'
import { Pager } from '@/app/ui/Pager'
import styles from '../../painel.module.css'
import { todayInLuanda } from '@/lib/safe'

export const metadata: Metadata = { title: 'Reservas', robots: { index: false } }
export const dynamic = 'force-dynamic'

export default async function ReservasFornecedor({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ erro?: string; bloqueado?: string; ocupado?: string; pagina?: string }>
}) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')

  const { providerId } = await params
  const provider = await ownedProvider(profile.id, providerId)
  if (!provider) redirect('/painel')

  const [bookings, resources, services, flags] = await Promise.all([
    providerBookings(profile.id, providerId),
    ownedResources(profile.id, providerId),
    ownedServices(profile.id, providerId),
    searchParams,
  ])
  // Occupied time (slice 59b, D8): one unit of a time-slot offering taken
  // off the platform, for a parceiro whose bookings take no space (active
  // offerings only: ownedServices lists those).
  const timeSlotServices = services.filter((sv) => sv.fulfilmentModel === 'capacity_slot')
  // Requests first, the nearest deadline on top (slice 43c, P1): a
  // request left unanswered expires, everything else can wait its turn.
  const pending = bookings.filter((b) => b.status === 'requested')
    .sort(byResponseDeadline)
  const ordered = [...pending, ...bookings.filter((b) => b.status !== 'requested')]
  const page = paginate(ordered, flags.pagina)

  return (
    <main>
      <section className={styles.top}>
        <div className={styles.wrap}>
          <BackLink href={`/painel/${providerId}`} label={provider.name} />
          <h1 className={styles.title}>Reservas</h1>
        </div>
      </section>
      <div className={styles.wrap}>
        {flags.bloqueado ? <p className={`${styles.alert} ${styles.ok}`}>Data bloqueada.</p> : null}
        {flags.ocupado ? <p className={`${styles.alert} ${styles.ok}`}>Horário marcado como ocupado.</p> : null}
        {flags.erro ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            {TRANSITION_ERROR[flags.erro] ?? TRANSITION_ERROR.dados}
          </p>
        ) : null}

        <div className={styles.card} id="lista">
          <h2>Pedidos e reservas</h2>
          {bookings.length === 0 ? (
            <p className={styles.empty}>Ainda sem reservas.</p>
          ) : (
            page.items.map((b) => {
              const deadline = b.status === 'requested' ? responseDeadline(b.expiresAt) : null
              return (
              <a className={styles.link} key={b.id} href={`/painel/${providerId}/reservas/${b.id}`}>
                <strong>{b.clientName ?? b.clientEmail ?? (b.appointment ? 'Horário ocupado' : 'Bloqueio manual')}</strong>
                {b.appointment && b.serviceName ? <span className={styles.note} style={{ margin: '2px 0 0' }}>Marcação · {b.serviceName}</span> : null}
                <span className={styles.state} style={{ marginTop: 8, marginBottom: 0 }}>
                  <span className={`${styles.pill} ${styles[PILL_CLASS[STATUS_CLASS[b.status]]]}`}>
                    {providerStatusLabel(b.status, b.appointment)}
                  </span>
                  <span className={`${styles.pill} ${styles.pillOff}`}>
                    {b.appointment ? appointmentWhen(b.startsAt, b.endsAt) : formatWhen(b.startsAt)}
                  </span>
                </span>
                {deadline ? (
                  <span className={`${styles.deadline} ${deadline.urgent ? styles.deadlineUrgent : ''}`}>
                    {deadline.overdue ? 'O prazo para responder terminou' : <>Responda até {deadline.at} · {deadline.left}</>}
                  </span>
                ) : null}
              </a>
              )
            })
          )}
          <Pager page={page} path={`/painel/${providerId}/reservas`} anchor="lista" label="Páginas das reservas" />
        </div>

        {provider.supplierType === 'venue' && resources.length > 0 ? (
          <div className={styles.card} id="bloquear">
            <h2>Bloquear uma data</h2>
            <p className={styles.note}>
              Para quando aceitar uma reserva fora da NGUEZA em pessoa — impede que a mesma
              data seja pedida aqui.
            </p>
            <form action={doBlockDate}>
              <input type="hidden" name="providerId" value={providerId} />
              <div className={styles.two}>
                <label className={styles.field}>
                  <span className={styles.label}>Espaço</span>
                  <select className={styles.select} name="resourceId" required defaultValue={resources[0]?.id}>
                    {resources.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </label>
                <label className={styles.field}>
                  <span className={styles.label}>Data</span>
                  <input className={styles.input} type="date" name="date" required
                         min={todayInLuanda()} />
                </label>
              </div>
              <div className={styles.two}>
                <label className={styles.field}>
                  <span className={styles.label}>Das</span>
                  <input className={styles.input} type="time" name="startTime" defaultValue="00:00" />
                </label>
                <label className={styles.field}>
                  <span className={styles.label}>Até</span>
                  <input className={styles.input} type="time" name="endTime" defaultValue="23:59" />
                </label>
              </div>
              <button className={`${styles.submit} ${styles.ghost}`} type="submit">Bloquear</button>
            </form>
          </div>
        ) : null}

        {timeSlotServices.length > 0 ? (
          <div className={styles.card} id="ocupado">
            <h2>Marcar horário ocupado</h2>
            <p className={styles.note}>
              Para um cliente que marcou fora da NGUEZA (ao balcão, por telefone): ocupa uma vaga
              desse serviço nesse horário, e a hora deixa de aparecer livre se não houver outra vaga.
            </p>
            <form action={doBlockDate}>
              <input type="hidden" name="providerId" value={providerId} />
              <label className={styles.field}>
                <span className={styles.label}>Serviço</span>
                <select className={styles.select} name="serviceId" required defaultValue={timeSlotServices[0]?.id}>
                  {timeSlotServices.map((sv) => <option key={sv.id} value={sv.id}>{sv.name}</option>)}
                </select>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Data</span>
                <input className={styles.input} type="date" name="date" required min={todayInLuanda()} />
              </label>
              <div className={styles.two}>
                <label className={styles.field}>
                  <span className={styles.label}>Das</span>
                  <input className={styles.input} type="time" name="startTime" required step={300} />
                </label>
                <label className={styles.field}>
                  <span className={styles.label}>Até</span>
                  <input className={styles.input} type="time" name="endTime" required step={300} />
                </label>
              </div>
              <button className={`${styles.submit} ${styles.ghost}`} type="submit">Marcar como ocupado</button>
            </form>
          </div>
        ) : null}
      </div>
    </main>
  )
}
