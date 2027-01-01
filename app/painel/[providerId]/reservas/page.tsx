import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { providerBookings, type BookingSummary } from '@/lib/booking'
import {
  appointmentWhen, dateTile, groupProviderBookings, providerStatusLabel, responseDeadline, slotSpan, STATUS_CLASS,
} from '@/lib/booking-labels'
import { formatMinor } from '@/lib/money'
import { ownedProvider } from '@/lib/painel'
import { paginate } from '@/app/ui/paginate'
import { Pager } from '@/app/ui/Pager'
import { Ask, day } from '@/app/dash/Day'
import { Card, Empty, PageHead, Pill, dash } from '@/app/dash/parts'

export const metadata: Metadata = { title: 'Reservas', robots: { index: false } }
export const dynamic = 'force-dynamic'

const TONE = { wait: 'warn', ok: 'good', bad: 'bad', off: 'neutral' } as const

/** What was asked, in one line: when, how many, and the price the client was shown. */
function what(b: BookingSummary): string {
  return [
    b.appointment ? `Marcação${b.serviceName ? ` · ${b.serviceName}` : ''} · ${appointmentWhen(b.startsAt, b.endsAt)}` : slotSpan(b.startsAt, b.endsAt),
    b.partySize ? `${b.partySize} pessoas` : null,
    b.totalMinor !== null ? formatMinor(BigInt(b.totalMinor), { compact: true }) : null,
  ].filter(Boolean).join(' · ')
}

/**
 * The business's bookings (slice 92): what waits for an answer, what is
 * coming, and what has passed, so an old booking is never on top. The
 * first two are always whole; the past grows without end and has pages.
 */
export default async function ReservasParceiro({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ pagina?: string }>
}) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')
  const { providerId } = await params
  const provider = await ownedProvider(profile.id, providerId)
  if (!provider) notFound()

  const [bookings, flags] = await Promise.all([providerBookings(profile.id, providerId), searchParams])
  const { answer, upcoming, past } = groupProviderBookings(bookings)
  const pastPage = paginate(past, flags.pagina)
  const base = `/painel/${providerId}`

  return (
    <>
      <PageHead title="Reservas"
                actions={<a className={`${dash.btn} ${dash.btnGhost}`} href={`${base}/calendario`}>Ver ou bloquear no calendário</a>} />
      {bookings.length === 0 ? (
        <Empty icon="calendar">
          <p style={{ margin: 0, maxWidth: '60ch' }}>
            Ainda sem reservas. Os pedidos dos clientes aparecem aqui, com o prazo para responder. Se já
            tem datas ocupadas, <a href={`${base}/calendario`}>bloqueie-as no calendário</a>.
          </p>
        </Empty>
      ) : null}

      {answer.length > 0 ? (
        <Card id="por-responder" title="Por responder" count={answer.length} note="Sem resposta dentro do prazo, o pedido expira e o cliente procura outro parceiro.">
          <ul className={day.queue}>
            {answer.map((b) => {
              const t = dateTile(b.startsAt)
              const d = responseDeadline(b.expiresAt)
              return (
                <Ask key={b.id} figure={t.day} under={t.month}
                     title={<a href={`${base}/reservas/${b.id}`} style={{ color: 'inherit' }}>{b.clientName ?? 'Cliente'}</a>}
                     action={<a className={`${dash.btn} ${dash.btnPrimary}`} href={`${base}/reservas/${b.id}#decisao`} aria-label={`Responder a ${b.clientName ?? 'cliente'}`}>Responder</a>}>
                  {what(b)}
                  {d ? <><br /><span className={`${day.left} ${d.urgent ? day.leftUrgent : ''}`}>{d.overdue ? 'O prazo terminou' : d.left}</span>{d.overdue ? '' : ` · até ${d.at}`}</> : null}
                </Ask>
              )
            })}
          </ul>
        </Card>
      ) : null}

      <List title="Próximas" items={upcoming} base={base} empty={bookings.length > 0 ? 'Nenhuma reserva marcada daqui para a frente.' : null} />
      <List title="Anteriores" items={pastPage.items} base={base} id="anteriores" muted />
      <Pager page={pastPage} path={`${base}/reservas`} anchor="anteriores" label="Páginas das reservas anteriores" />
    </>
  )
}

function List({ title, items, base, id, empty, muted }: {
  title: string; items: BookingSummary[]; base: string; id?: string; empty?: string | null; muted?: boolean
}) {
  if (items.length === 0 && !empty) return null
  return (
    <div style={{ marginTop: 32 }}>
      <Card title={title} id={id}>
        {items.length === 0 ? <p className={dash.note} style={{ margin: 0 }}>{empty}</p> : (
          <ul className={dash.rows}>
            {items.map((b) => {
              const t = dateTile(b.startsAt)
              const year = new Date(b.startsAt).toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' }).slice(0, 4)
              return (
                <li className={dash.row} key={b.id}>
                  <span className={day.askDay} style={{ width: 56, flex: 'none' }}><b>{t.day}</b>{t.month}{muted ? ` ${year}` : ''}</span>
                  <span className={dash.rowMain}>
                    <a className={dash.rowTitle} href={`${base}/reservas/${b.id}`}>
                      {b.clientName ?? b.clientEmail ?? (b.appointment ? 'Horário ocupado' : 'Dia bloqueado por si')}
                    </a>
                    <span className={dash.rowMeta}>{what(b)}</span>
                  </span>
                  <span className={dash.rowSide}>
                    <Pill tone={b.status === 'blocked' ? 'neutral' : TONE[STATUS_CLASS[b.status]]}>{providerStatusLabel(b.status, b.appointment)}</Pill>
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    </div>
  )
}
