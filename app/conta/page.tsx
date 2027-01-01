import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { clientBookings } from '@/lib/booking'
import { groupClientBookings, listHint, luandaClock } from '@/lib/booking-labels'
import { myPlans, nextNeeds, planDetail, templatesWithSupply } from '@/lib/projects'
import {
  budgetSummary, daysLeftLabel, daysUntil, formatYmd, ITEM_STATUS_LABEL, itemTiming, luandaToday, preparation,
} from '@/lib/project-math'
import { formatMinor, formatMinorShort } from '@/lib/money'
import { myQuoteRequests } from '@/lib/quotes'
import { bandDate, day, DayBand, type Leaf } from '@/app/dash/Day'
import { BookingPhoto } from '@/app/dash/BookingPhoto'
import { Card, Empty, Grid, Pill, dash } from '@/app/dash/parts'
import { PlanCard } from './projectos/PlanCard'

export const metadata: Metadata = { title: 'O meu painel', robots: { index: false } }
export const dynamic = 'force-dynamic'

/** Dates on the way to the event, in the strip under it, besides the event. */
const MILESTONES = 7

type Step = { text: React.ReactNode; label: string; href: string }

const luandaDay = (iso: string | Date) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' })
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * The client's overview (slice 92): the next date of theirs as the page, how
 * long is left and the one thing to do next, with the dates on the way to
 * it. Everything else is a list below.
 */
export default async function Conta() {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/conta')

  const [plans, needs, bookings, quotes] = await Promise.all([
    myPlans(profile.id), nextNeeds(profile.id, 6), clientBookings(profile.id), myQuoteRequests(profile.id),
  ])

  const now = new Date()
  const today = luandaToday(now)
  const upcomingPlans = plans.filter((p) => !p.eventDate || daysUntil(p.eventDate, now) >= 0)
  const plan = upcomingPlans.filter((p) => p.eventDate).sort((a, b) => a.eventDate!.localeCompare(b.eventDate!))[0] ?? upcomingPlans[0] ?? null
  const [detail, types] = await Promise.all([
    plan ? planDetail(profile.id, plan.id) : Promise.resolve(null),
    plans.length === 0 ? templatesWithSupply(profile.id) : Promise.resolve([]),
  ])
  const prep = detail ? preparation(detail.items) : null
  const money = detail ? budgetSummary(detail.budgetMinor, detail.items) : null

  const groups = groupClientBookings(bookings, now)
  const live = [...groups.action, ...groups.upcoming].sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
  const offers = quotes.filter((q) => q.status === 'open' && q.offerCount > 0)
  // Without a dated project, the nearest booking is the day to open on.
  const booking = plan?.eventDate ? null : live[0] ?? null
  const date = plan?.eventDate ?? (booking ? luandaDay(booking.startsAt) : null)

  // The one thing to do next: what loses a date first, then answers
  // waiting, then the list in the order it falls due.
  const pay = groups.action[0]
  const planNeeds = plan ? needs.filter((n) => n.planId === plan.id) : needs
  const need = planNeeds[0] ?? needs[0]
  const offer = offers[0]
  const step: Step | null =
    pay ? { text: <>Pague a <strong>{pay.providerName}</strong> e envie o comprovativo{pay.expiresAt ? <>, até {formatYmd(luandaDay(pay.expiresAt), { year: false })} às {luandaClock(pay.expiresAt)}</> : null}. Sem isso, perde a data.</>, label: 'Enviar o comprovativo', href: `/reservas/${pay.id}#pagamento` }
    : offer ? { text: <>Recebeu {plural(offer.offerCount, 'proposta', 'propostas')} para <strong>{offer.categoryName.toLowerCase()}</strong>.</>, label: offer.offerCount === 1 ? 'Ver a proposta' : 'Comparar as propostas', href: '/conta/pedidos' }
    : need ? { text: <>A seguir: <strong>{need.name}</strong>{need.dueDate ? (need.dueDate < today ? <>. Devia estar tratado desde {formatYmd(need.dueDate, { year: false })}</> : <>, até {formatYmd(need.dueDate, { year: false })}</>) : null}.</>, label: 'Tratar disto', href: `/conta/projectos/${need.planId}#necessidade-${need.itemId}` }
    : plan && !plan.eventDate ? { text: 'Quando marcar a data, dizemos-lhe até quando tratar de cada coisa.', label: 'Marcar a data', href: `/conta/projectos/${plan.id}` }
    : plan && prep && prep.total === 0 ? { text: 'A lista ainda está vazia.', label: 'Acrescentar o que é preciso', href: `/conta/projectos/${plan.id}` }
    : booking ? { text: <>{listHint(booking, now) ?? 'Está tudo tratado.'}{booking.status === 'confirmed' ? `. Começa às ${luandaClock(booking.startsAt)}.` : '.'}</>, label: 'Ver a reserva', href: `/reservas/${booking.id}` }
    : plan ? { text: 'Está tudo tratado.', label: 'Abrir o projecto', href: `/conta/projectos/${plan.id}` }
    : null

  // The dates between today and the event: what falls due, and bookings.
  const marks: (Leaf & { date: string })[] = plan?.eventDate && detail ? [
    ...detail.items.filter((i) => i.status !== 'done' && i.status !== 'skipped' && i.dueDate && i.dueDate >= today && i.dueDate < plan.eventDate!)
      .map((i) => ({ key: i.id, date: i.dueDate!, note: i.name, href: `/conta/projectos/${plan.id}#necessidade-${i.id}` })),
    ...live.filter((b) => luandaDay(b.startsAt) < plan.eventDate!)
      .map((b) => ({ key: b.id, date: luandaDay(b.startsAt), note: b.providerName, href: `/reservas/${b.id}` })),
  ].sort((a, b) => a.date.localeCompare(b.date)).slice(0, MILESTONES)
    .map((m) => ({ ...m, top: bandDate(m.date).month.slice(0, 3), figure: bandDate(m.date).day })) : []
  const strip = marks.length && plan?.eventDate ? {
    label: 'Até quando tratar de cada coisa',
    leaves: [...marks, { key: 'dia', top: bandDate(plan.eventDate).month.slice(0, 3), figure: bandDate(plan.eventDate).day, note: 'O dia', now: true, href: `/conta/projectos/${plan.id}` }],
  } : undefined

  const firstName = profile.fullName?.trim().split(/\s+/)[0]
  const title = booking ? booking.providerName : plan ? plan.title : firstName ? `${firstName}, o que vai organizar?` : 'O que vai organizar?'
  const facts = booking ? [daysLeftLabel(date, now), `às ${luandaClock(booking.startsAt)}`]
    : plan ? [plan.eventDate ? daysLeftLabel(plan.eventDate, now) : 'Ainda sem data', plan.guestCount ? `${plan.guestCount} convidados` : null, plan.locationName]
    : []

  const waiting: { text: string; meta?: string; href: string }[] = [
    ...groups.action.slice(1).map((b) => ({ text: `Pague a ${b.providerName} e envie o comprovativo`, meta: formatYmd(luandaDay(b.startsAt)) ?? undefined, href: `/reservas/${b.id}` })),
    ...(pay ? offers : offers.slice(1)).map((q) => ({ text: `${plural(q.offerCount, 'proposta', 'propostas')} para ${q.categoryName.toLowerCase()}`, meta: q.locationName, href: '/conta/pedidos' })),
  ]
  const todo = needs.filter((n) => pay || offer || n.itemId !== need?.itemId)
  const others = upcomingPlans.filter((p) => p.id !== plan?.id)

  return (
    <>
      <DayBand date={bandDate(date ?? today)} title={title} strip={strip}
               actions={step ? (
                 <>
                   <a className={day.go} href={step.href}>{step.label}</a>
                   {booking ? (step.label !== 'Ver a reserva' ? <a className={day.also} href={`/reservas/${booking.id}`}>Ver a reserva</a> : null)
                     : plan && step.label !== 'Abrir o projecto' ? <a className={day.also} href={`/conta/projectos/${plan.id}`}>Abrir o projecto</a> : null}
                 </>
               ) : (
                 <>
                   {types.filter((t) => !t.isGroup).slice(0, 4).map((t) => (
                     <a key={t.id} className={day.go} href={`/conta/projectos/novo?tipo=${t.slug}`}>{t.name}</a>
                   ))}
                   <a className={day.also} href="/conta/projectos/novo">Outra coisa</a>
                 </>
               )}>
        {facts.length ? <p className={day.text}><strong>{facts.filter(Boolean).join(' · ')}</strong></p> : null}
        <p className={day.text}>{step ? step.text : 'Escolha, e a NGUEZA prepara a lista do que é preciso, quanto custa cada coisa e até quando a reservar.'}</p>
      </DayBand>

      {waiting.length > 0 ? (
        <Grid kind="one">
          <Card title="Também à espera de si">
            <ul className={dash.rows}>
              {waiting.map((a, i) => (
                <li className={dash.row} key={i}>
                  <span className={dash.rowMain}>
                    <a className={dash.rowTitle} href={a.href}>{a.text}</a>
                    {a.meta ? <span className={dash.rowMeta}>{a.meta}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </Grid>
      ) : null}

      <Grid kind={todo.length > 0 ? 'halves' : 'one'}>
        {todo.length > 0 ? (
          <Card title="Depois disso" action={plan ? { href: `/conta/projectos/${plan.id}`, label: 'Ver a lista toda' } : undefined}>
            <ul className={dash.rows}>
              {todo.slice(0, 5).map((n) => {
                const late = itemTiming(n, today) === 'late'
                return (
                  <li className={dash.row} key={n.itemId}>
                    <span className={dash.rowMain}>
                      <a className={dash.rowTitle} href={`/conta/projectos/${n.planId}#necessidade-${n.itemId}`}>{n.name}</a>
                      <span className={dash.rowMeta}>{[n.status === 'todo' ? null : ITEM_STATUS_LABEL[n.status], others.length ? n.planTitle : null].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span className={dash.rowSide}>
                      {n.dueDate ? (late ? <Pill tone="bad">Atrasado · {formatYmd(n.dueDate, { year: false })}</Pill> : <>até {formatYmd(n.dueDate, { year: false })}</>)
                        : n.categorySlug ? <a className={dash.seeAll} href={`/procurar?categoria=${n.categorySlug}`} aria-label={`Procurar ${n.name}`}>Procurar</a> : null}
                    </span>
                  </li>
                )
              })}
            </ul>
          </Card>
        ) : null}

        <Card title="As suas reservas" action={bookings.length ? { href: '/reservas', label: 'Ver todas' } : undefined}>
          {live.length === 0 ? (
            <Empty icon="calendar">
              <p style={{ margin: 0 }}>{bookings.length ? 'Nenhuma marcada daqui para a frente.' : 'Ainda não pediu nenhuma.'} <a href="/procurar">Procurar quem está livre</a></p>
            </Empty>
          ) : (
            <ul className={dash.rows}>
              {live.slice(0, 5).map((b) => (
                <li className={dash.row} key={b.id}>
                  <BookingPhoto booking={b} />
                  <span className={dash.rowMain}>
                    <a className={dash.rowTitle} href={`/reservas/${b.id}`}>{b.providerName}</a>
                    <span className={dash.rowMeta}>{formatYmd(luandaDay(b.startsAt))}{listHint(b, now) ? ` · ${listHint(b, now)}` : ''}</span>
                  </span>
                  <span className={dash.rowSide}>
                    {b.status === 'awaiting_payment' ? <Pill tone="warn">Por pagar</Pill>
                      : b.status === 'confirmed' ? <Pill tone="good">Confirmada</Pill>
                      : b.status === 'requested' ? <Pill>Pedido</Pill> : <Pill tone="info">Aceite</Pill>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </Grid>

      {plan && prep && money ? (
        <dl className={day.facts}>
          <div>
            <dt>Tratado</dt>
            <dd>{prep.total > 0 ? `${prep.done} de ${prep.total}` : 'Nada na lista'}</dd>
            <dd className={day.small}><a href={`/conta/projectos/${plan.id}#necessidades`}>{prep.total > 0 ? 'Ver o que falta' : 'Acrescentar'}</a></dd>
          </div>
          <div>
            <dt>{money.over ? 'Gasto, acima do orçamento' : 'Gasto'}</dt>
            <dd>{formatMinorShort(money.spent)}</dd>
            <dd className={day.small}>{money.budget ? <>de {formatMinor(money.budget, { compact: true })}</> : <a href={`/conta/projectos/${plan.id}`}>Diga quanto quer gastar</a>}</dd>
          </div>
          <div>
            <dt>As suas reservas</dt>
            <dd>{plural(live.filter((b) => b.status === 'confirmed').length, 'confirmada', 'confirmadas')}</dd>
            <dd className={day.small}>{plural(live.length, 'reserva em curso', 'reservas em curso')}</dd>
          </div>
        </dl>
      ) : null}

      {others.length > 0 ? (
        <Grid kind="one">
          <Card title="Outros projectos" action={{ href: '/conta/projectos', label: 'Ver todos' }}>
            <div className={dash.events}>{others.slice(0, 3).map((p) => <PlanCard key={p.id} plan={p} />)}</div>
          </Card>
        </Grid>
      ) : null}
    </>
  )
}
