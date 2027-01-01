import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { formatMinor, formatMinorShort } from '@/lib/money'
import { dashboardCounts, ownedDocuments, ownedProvider, ownedResources, ownedServices } from '@/lib/painel'
import { offeringKindLines } from '@/lib/painel-labels'
import { ownedPhotos } from '@/lib/photos'
import { documentKinds, requiredKinds } from '@/lib/documents'
import { badgeState, checklist, outstanding } from '@/lib/document-checklist'
import { providerAttention, supplierOverview } from '@/lib/dashboard'
import { providerDays, type CalendarDay } from '@/lib/calendar'
import { businessDay, saturdays } from '@/lib/calendar-days'
import { setupSteps } from '@/lib/setup-steps'
import { openingHours } from '@/lib/schedule'
import { providerBookings, type BookingSummary } from '@/lib/booking'
import { cancellationSummary } from '@/lib/cancellations'
import { appointmentWhen, byResponseDeadline, cancellationTally, dateTile, responseDeadline, slotSpan } from '@/lib/booking-labels'
import { daysBetween, formatYmd, luandaToday, monthLabels } from '@/lib/project-math'
import { bandDate, day, Ask, DayBand } from '@/app/dash/Day'
import { Card, Columns, Empty, Grid, Pill, Ranked, dash } from '@/app/dash/parts'
import { subscriptionState } from '@/lib/subscriptions'
import { subscriptionLine } from '@/lib/subscription-labels'
import { hiddenForProvider } from '@/lib/moderation'
import { APPEAL_PATH, hiddenExplanation } from '@/lib/moderation-labels'

export const metadata: Metadata = { title: 'Gerir negócio', robots: { index: false } }
export const dynamic = 'force-dynamic'

/** The strip on the band, and how far ahead the free Saturdays go. */
const STRIP_DAYS = 14
const WEEKENDS = 13

const luandaDay = (iso: string | Date) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' })
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** When, how many and for how much, as the client asked. */
function asked(b: BookingSummary, dated = true): string {
  return [
    b.appointment ? `Marcação${b.serviceName ? ` · ${b.serviceName}` : ''} · ${appointmentWhen(b.startsAt, b.endsAt)}`
      : `${dated ? `${formatYmd(luandaDay(b.startsAt))}, ` : ''}${slotSpan(b.startsAt, b.endsAt)}`,
    b.partySize ? `${b.partySize} pessoas` : null,
    b.totalMinor !== null ? formatMinor(BigInt(b.totalMinor), { compact: true }) : null,
  ].filter(Boolean).join(' · ')
}

/**
 * The parceiro's first screen (slice 92): today, the fourteen days ahead,
 * and the request that expires first with its answer. Under it only what
 * needs them or what is coming; what they set up has pages of its own.
 */
export default async function GerirNegocio({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ novo?: string; horario?: string }>
}) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')

  const { providerId } = await params
  const provider = await ownedProvider(profile.id, providerId)
  // RLS already hides other people's businesses, so nothing here is a 403.
  if (!provider) notFound()
  const venue = provider.supplierType === 'venue'
  const today = luandaToday()
  const sats = venue ? saturdays(today, WEEKENDS) : []
  const span = venue ? daysBetween(today, sats[sats.length - 1]!) + 1 : STRIP_DAYS

  const [photos, counts, services, resources, documents, flags, kinds, required, hidden, overview, subscription, cancellations, attention, days] = await Promise.all([
    ownedPhotos(profile.id, providerId),
    dashboardCounts(profile.id, providerId),
    ownedServices(profile.id, providerId),
    ownedResources(profile.id, providerId),
    ownedDocuments(profile.id, providerId),
    searchParams,
    documentKinds(),
    // What this parceiro owes is the database's answer (0068).
    requiredKinds(profile.id, providerId),
    hiddenForProvider(profile.id, providerId),
    supplierOverview(profile.id, providerId),
    subscriptionState(profile.id, providerId),
    cancellationSummary(profile.id, providerId),
    providerAttention(profile.id, providerId),
    providerDays(profile.id, providerId, today, Math.max(span, STRIP_DAYS)),
  ])
  const [bookings, hours] = await Promise.all([
    counts.pendingRequests > 0 ? providerBookings(profile.id, providerId) : Promise.resolve([]),
    !venue && !provider.isPublished ? openingHours(profile.id, providerId, null) : Promise.resolve([]),
  ])
  const base = `/painel/${provider.id}`

  // What the NGUEZA team hid after an upheld report (slice 58c).
  const listingHidden = hidden.find((h) => h.targetType === 'provider') ?? null
  const hiddenPhotos = hidden.filter((h) => h.targetType === 'media').length
  const items = checklist(kinds, documents.map((d) => ({
    kind: d.kind, status: d.status as 'submitted' | 'accepted' | 'rejected',
    reviewNote: d.review_note, createdAt: d.created_at.toISOString(), validUntil: d.valid_until,
  })), required, today)
  const missing = outstanding(items).map((i) => i.kind.name)

  // Requests first (slice 43c, P1): the nearest deadline on top.
  const requests = bookings.filter((b) => b.status === 'requested').sort(byResponseDeadline)
  const first = requests[0] ?? null
  const firstDeadline = first ? responseDeadline(first.expiresAt) : null

  const steps = setupSteps({
    venue, services: services.length, photos: photos.length, spaces: resources.length,
    spacesReady: resources.filter((r) => r.capacity).length, timeSlots: provider.timeSlotServiceCount > 0,
    hours: hours.length > 0, missing, status: provider.verificationStatus,
  })
  const left = steps.filter((s) => !s.done).length
  const settingUp = !provider.isPublished && !listingHidden

  const byDate = new Map<string, CalendarDay[]>()
  for (const d of days) byDate.set(d.date, [...(byDate.get(d.date) ?? []), d])
  const todays = (byDate.get(today) ?? []).flatMap((d) => d.entries).filter((e) => e.status === 'confirmed' || e.status === 'awaiting_payment')
  const next = overview.next.find((b) => luandaDay(b.startsAt) > today) ?? null

  const title = requests.length ? (requests.length === 1 ? 'Um pedido à espera de resposta' : `${requests.length} pedidos à espera de resposta`)
    : settingUp && left ? (left === 1 ? 'Falta um passo para a sua página aparecer' : `Faltam ${left} passos para a sua página aparecer`)
    : settingUp ? 'A sua página está em verificação'
    : todays.length ? (todays.length === 1 ? `Hoje recebe ${todays[0]!.clientName ?? 'um cliente'}` : `Hoje recebe ${todays.length} clientes`)
    : 'Hoje não tem reservas'

  // What is left to look at once requests have been said above.
  const alerts: { tone: 'warn' | 'info' | 'bad'; text: string; href: string }[] = [
    ...(hiddenPhotos ? [{ tone: 'bad' as const, text: `${plural(hiddenPhotos, 'fotografia escondida', 'fotografias escondidas')} pela equipa NGUEZA`, href: `${base}/fotos` }] : []),
    // Visible, so the setup steps are gone, but a paper is missing or the badge is at risk.
    ...(!settingUp && badgeState(provider) === 'grace' ? [{ tone: 'warn' as const, text: 'Envie os documentos que faltam para não perder «Verificado»', href: `${base}/documentos` }] : []),
    ...(!settingUp && badgeState(provider) === 'missing' ? [{ tone: 'warn' as const, text: 'A sua página aparece sem «Verificado»: veja os documentos', href: `${base}/documentos` }] : []),
    ...(!settingUp && services.length === 0 ? [{ tone: 'warn' as const, text: 'Ainda sem serviços nem preços', href: `${base}/servicos` }] : []),
    ...(!settingUp && photos.length === 0 ? [{ tone: 'warn' as const, text: 'Sem fotografias: é a primeira coisa que um cliente procura', href: `${base}/fotos` }] : []),
    ...(counts.awaitingPayment ? [{ tone: 'info' as const, text: plural(counts.awaitingPayment, 'reserva à espera do pagamento', 'reservas à espera do pagamento'), href: `${base}/reservas` }] : []),
    ...(counts.openQuotes ? [{ tone: 'info' as const, text: plural(counts.openQuotes, 'pedido de orçamento à espera da sua proposta', 'pedidos de orçamento à espera da sua proposta'), href: `${base}/pedidos` }] : []),
    ...(counts.unansweredReviews ? [{ tone: 'info' as const, text: plural(counts.unansweredReviews, 'avaliação sem a sua resposta', 'avaliações sem a sua resposta'), href: `${base}/avaliacoes` }] : []),
  ]
  const bookingsUnit = (n: number) => plural(n, 'reserva', 'reservas')
  const thisMonth = today.slice(0, 7)
  const year = today.slice(0, 4)
  const months = [...new Set(sats.map((s) => s.slice(0, 7)))]
  const satState = (s: string) => businessDay(byDate.get(s) ?? [])
  const freeSats = sats.filter((s) => ['livre', 'pedido'].includes(satState(s).state)).length

  return (
    <>
      <DayBand
        date={bandDate(today)} title={title}
        actions={
          first ? (
            <>
              <a className={day.go} href={`${base}/reservas/${first.id}#decisao`}>Responder</a>
              {requests.length > 1 ? <a className={day.also} href={`${base}/reservas`}>Ver os {requests.length} pedidos</a> : null}
            </>
          ) : settingUp && left ? <a className={day.go} href={`${base}/${steps.find((s) => !s.done)!.path}`}>{steps.find((s) => !s.done)!.title}</a>
            : <a className={day.go} href={`${base}/calendario`}>Abrir o calendário</a>
        }
        strip={{
          label: `Os próximos ${STRIP_DAYS} dias`,
          leaves: [...byDate.keys()].slice(0, STRIP_DAYS).map((date, i) => {
            const b = bandDate(date)
            const s = businessDay(byDate.get(date)!)
            return {
              key: date, top: i === 0 ? 'hoje' : b.weekday.slice(0, 3), figure: b.day, state: s.state, note: s.note, now: i === 0,
              href: `${base}/calendario?dia=${date}#dia`,
            }
          }),
        }}
      >
        {first ? (
          <p className={day.text}>
            {requests.length > 1 ? 'O primeiro a expirar: ' : ''}<a href={`${base}/reservas/${first.id}`} style={{ color: 'inherit' }}><strong>{first.clientName ?? 'Cliente'}</strong></a>, {asked(first)}.
            {firstDeadline ? <><br /><strong>{firstDeadline.overdue ? 'O prazo terminou.' : `${firstDeadline.left.charAt(0).toUpperCase()}${firstDeadline.left.slice(1)}.`}</strong></> : null}
          </p>
        ) : todays.length ? (
          <p className={day.text}>{todays.map((e) => `${e.clientName ?? 'Cliente'}, ${slotSpan(e.startsAt, e.endsAt)}${e.serviceName ? `, ${e.serviceName}` : ''}`).join(' · ')}</p>
        ) : settingUp ? (
          <p className={day.text}>Enquanto isso, já pode bloquear no calendário as datas que tem ocupadas.</p>
        ) : (
          <p className={day.text}>
            {next ? <>A próxima é de <a href={`${base}/reservas/${next.id}`} style={{ color: 'inherit' }}><strong>{next.clientName ?? 'um cliente'}</strong></a>, a {formatYmd(luandaDay(next.startsAt))}, daqui a {plural(daysBetween(today, luandaDay(next.startsAt)), 'dia', 'dias')}.</>
              : 'Ainda não há nenhuma marcada. Mantenha o calendário certo: é o que os clientes vêem.'}
          </p>
        )}
      </DayBand>

      {flags.novo ? (
        <p className={`${dash.alert} ${dash.alertOk}`} role="status">
          {/* One child: .alert is a flex row. Slice 59d: the hours
              registration pre-filled, to confirm. */}
          <span>
            Negócio registado.
            {flags.horario ? <> O horário ficou de segunda a sábado, das 08:00 às 18:00: <a href={`${base}/horario`}>confirme-o</a>.</> : null}
          </span>
        </p>
      ) : null}

      {listingHidden ? (
        <section className={dash.alert} id="moderacao" role="note">
          <div>
            <strong style={{ display: 'block', marginBottom: 4 }}>{hiddenExplanation('provider', listingHidden.reason).title}</strong>
            <span style={{ fontWeight: 400 }}>{hiddenExplanation('provider', listingHidden.reason).body}</span>{' '}
            <a href={APPEAL_PATH}>Pedir nova análise</a>
          </div>
        </section>
      ) : null}

      {/* The band holds the first; here the two after it, never a wall of them. */}
      {requests.length > 1 ? (
        <Grid kind="one">
          <Card id="pedidos-por-responder" title="A seguir" action={{ href: `${base}/reservas`, label: `Ver todos os ${requests.length}` }}>
            <ul className={day.queue}>
              {requests.slice(1, 3).map((b) => {
                const t = dateTile(b.startsAt)
                const d = responseDeadline(b.expiresAt)
                return (
                  <Ask key={b.id} figure={t.day} under={t.month}
                       title={<a href={`${base}/reservas/${b.id}`} style={{ color: 'inherit' }}>{b.clientName ?? 'Cliente'}</a>}
                       action={<a className={`${dash.btn} ${dash.btnGhost}`} href={`${base}/reservas/${b.id}#decisao`} aria-label={`Responder a ${b.clientName ?? 'cliente'}`}>Responder</a>}>
                    {asked(b, false)}
                    {d ? <> · <span className={`${day.left} ${d.urgent ? day.leftUrgent : ''}`}>{d.left}</span></> : null}
                  </Ask>
                )
              })}
            </ul>
          </Card>
        </Grid>
      ) : null}

      {settingUp ? (
        <Grid kind="one">
          <Card id="publicar" title="Até a sua página ficar visível">
            <ol className={day.steps}>
              {steps.map((s, i) => (
                <li key={s.key} className={s.done ? day.did : undefined}>
                  <b aria-hidden="true">{i + 1}</b>
                  <div>
                    {s.done ? <strong>{s.title} <Pill tone="good">Feito</Pill></strong> : <a href={`${base}/${s.path}`}>{s.title}</a>}
                    <p>{s.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        </Grid>
      ) : null}

      {alerts.length > 0 ? (
        <Grid kind="one">
          <Card title="Também precisa de si">
            <ul className={dash.rows}>
              {alerts.map((a) => (
                <li className={dash.row} key={a.text}>
                  <span className={`${dash.dot} ${a.tone === 'warn' ? dash.dotWarn : a.tone === 'bad' ? dash.dotBad : ''}`} aria-hidden="true" />
                  <span className={dash.rowMain}><a className={dash.rowTitle} href={a.href}>{a.text}</a></span>
                </li>
              ))}
            </ul>
          </Card>
        </Grid>
      ) : null}

      <Grid kind={venue ? 'halves' : 'one'}>
        <Card title="Próximas reservas" action={overview.next.length ? { href: `${base}/reservas`, label: 'Ver todas' } : undefined}>
          {overview.next.length === 0 ? (
            <Empty icon="calendar"><p style={{ margin: 0 }}>Nenhuma marcada. Quando aceitar um pedido, aparece aqui.</p></Empty>
          ) : (
            <ul className={dash.rows}>
              {overview.next.map((b) => {
                const t = dateTile(b.startsAt)
                return (
                  <li className={dash.row} key={b.id}>
                    <span className={day.askDay} style={{ width: 52, flex: 'none' }}><b>{t.day}</b>{t.month}</span>
                    <span className={dash.rowMain}>
                      <a className={dash.rowTitle} href={`${base}/reservas/${b.id}`}>{b.clientName ?? 'Cliente'}</a>
                      <span className={dash.rowMeta}>
                        {[b.partySize ? `${b.partySize} pessoas` : null, b.totalMinor !== null ? formatMinor(b.totalMinor, { compact: true }) : null].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className={dash.rowSide}>
                      {b.status === 'confirmed' ? <Pill tone="good">Confirmada</Pill>
                        : b.status === 'awaiting_payment' ? <Pill tone="info">Falta pagar</Pill> : <Pill tone="warn">Falta pedir o pagamento</Pill>}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>

        {venue ? (
          <Card title="Sábados livres" note={freeSats === 0 ? `Nenhum dos próximos ${WEEKENDS} sábados está livre.` : `${freeSats} dos próximos ${WEEKENDS} ainda estão livres.`}>
            <ul className={day.weekends}>
              {months.map((m) => (
                <li key={m}>
                  <h3>{monthLabels(m).long}</h3>
                  <ul className={day.sats}>
                    {sats.filter((s) => s.startsWith(m)).map((s) => {
                      const st = satState(s).state
                      return (
                        <li key={s}>
                          <a className={st === 'pedido' ? day.asked : st === 'livre' ? undefined : day.taken} href={`${base}/calendario?dia=${s}#dia`}>
                            <b>{Number(s.slice(8))}</b>{' '}{st === 'reservado' ? 'reserv.' : st === 'bloqueado' ? 'bloq.' : st}
                          </a>
                        </li>
                      )
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </Grid>

      {provider.isPublished || overview.ratingCount > 0 || overview.bookedThisYear > 0n ? (
        <dl className={day.facts}>
          <div>
            <dt>Reservado em {year}</dt>
            <dd>{formatMinorShort(overview.bookedThisYear)}</dd>
            <dd className={day.small}>{formatMinor(overview.bookedThisYear, { compact: true })}, pelo preço combinado</dd>
          </div>
          {attention && provider.isPublished ? (
            <div>
              <dt>Nos últimos 30 dias</dt>
              <dd>{attention.viewers === 0 && attention.requests === 0 ? 'Ninguém abriu a sua página'
                // A view with no session is not counted, so more may have asked than looked: then say only who asked.
                : attention.requests > attention.viewers ? `${plural(attention.requests, 'pedido', 'pedidos')} de reserva` : `${plural(attention.viewers, 'pessoa viu', 'pessoas viram')} a sua página, ${attention.requests === 0 ? 'ninguém pediu' : plural(attention.requests, 'pediu', 'pediram')}`}</dd>
              <dd className={day.small}>{attention.requests > attention.viewers ? 'Pedidos feitos na NGUEZA.' : attention.viewers > 0 && attention.requests === 0 ? 'Fotografias e um preço claro são o que mais falta a quem vê e não pede.' : 'Visitas contadas uma vez por pessoa.'}</dd>
            </div>
          ) : null}
          <div>
            <dt>Avaliação</dt>
            <dd>{overview.ratingAverage !== null ? `${overview.ratingAverage.toLocaleString('pt-PT')} em 5` : 'Sem avaliações'}</dd>
            <dd className={day.small}>{overview.ratingCount ? <a href={`${base}/avaliacoes`}>{plural(overview.ratingCount, 'avaliação', 'avaliações')}</a> : 'O cliente pode avaliar depois da data.'}</dd>
          </div>
        </dl>
      ) : null}

      <details className={day.more}>
        <summary>Como correu o ano, e como funciona a sua agenda</summary>
        <Grid kind="halves">
          <div>
            <h3>Reservas por mês</h3>
            {overview.months.every((m) => m.count === 0) ? <p className={dash.note} style={{ margin: 0 }}>Ainda sem reservas confirmadas.</p> : (
              <Columns
                caption={`Reservas confirmadas e concluídas por mês, de ${monthLabels(overview.months[0]!.month).long} a ${monthLabels(overview.months[overview.months.length - 1]!.month).long}`}
                unit={bookingsUnit}
                legend={{ solid: 'Até este mês', soft: 'Próximos meses' }}
                data={overview.months.map((m) => ({
                  label: monthLabels(m.month).short, long: monthLabels(m.month).long, value: m.count,
                  current: m.month === thisMonth, soft: m.month > thisMonth,
                }))}
              />
            )}
          </div>
          <div>
            <h3>O que aconteceu aos pedidos de {year}</h3>
            {overview.byStatus.every((s) => s.count === 0) ? <p className={dash.note} style={{ margin: 0 }}>Ainda sem pedidos este ano.</p> : (
              <Ranked data={overview.byStatus.map((s) => ({ key: s.key, label: s.label, value: s.count }))} unit={bookingsUnit} />
            )}
          </div>
          {/* Slice 47b (0069): the parceiro's own record, as clients will see it. */}
          {cancellations ? (
            <div>
              <h3>Os seus cancelamentos</h3>
              <p style={{ margin: 0 }}>
                {cancellations.bookings === 0 ? 'Ainda sem reservas confirmadas.' : `${cancellationTally(cancellations.cancellations, cancellations.bookings)}.`}{' '}
                {cancellations.recentCancellations} nos últimos {cancellations.windowDays} dias.
              </p>
              <p className={dash.note} style={{ margin: '8px 0 0' }}>
                Conta quando cancela uma reserva já confirmada.{' '}
                {cancellations.shownPublicly
                  ? 'Os clientes vêem este número no fundo do seu perfil público.'
                  : `Os clientes vêem este número no seu perfil a partir de ${cancellations.publicMinBookings} reservas confirmadas.`}
                {' '}Cancelamentos repetidos são revistos pela equipa NGUEZA.
              </p>
            </div>
          ) : null}
          <div>
            <h3>Como se reserva consigo</h3>
            {offeringKindLines(services, provider.supplierType).map((line) => <p key={line} style={{ margin: '0 0 6px' }}>{line}</p>)}
            {/* Slice 72: one calm line, never an alert. */}
            {subscription ? <p className={dash.note} style={{ margin: 0 }}>{subscriptionLine(subscription)}</p> : null}
          </div>
        </Grid>
      </details>
    </>
  )
}
