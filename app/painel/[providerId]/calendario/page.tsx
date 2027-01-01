import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { providerDays, type CalendarDay } from '@/lib/calendar'
import { DAY_STATE_LABEL } from '@/lib/calendar-days'
import { clampMonth, monthGrid, providerStatusLabel, slotSpan, TRANSITION_ERROR } from '@/lib/booking-labels'
import { formatYmd } from '@/lib/project-math'
import { calendarDate, todayInLuanda } from '@/lib/safe'
import { ownedProvider, ownedResources, ownedServices } from '@/lib/painel'
import { doBlockDate, doUnblock } from '@/app/booking-actions'
import { bandDate, day } from '@/app/dash/Day'
import { PageHead, dash } from '@/app/dash/parts'

export const metadata: Metadata = { title: 'Calendário', robots: { index: false } }
export const dynamic = 'force-dynamic'

const WEEK = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo']
const DONE: Record<string, string> = {
  bloqueado: 'Dia bloqueado. Já não pode ser pedido na NGUEZA.',
  ocupado: 'Horário marcado como ocupado.',
  livre: 'Dia livre outra vez. Já pode ser pedido.',
}

/**
 * A month of one space (slice 92): each day livre, pedido, reservado or
 * bloqueado. A day with one booking opens it; any other opens its panel,
 * where a free day is blocked with one button. Links and forms only.
 */
export default async function Calendario({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ mes?: string; dia?: string; espaco?: string; erro?: string; bloqueado?: string; ocupado?: string; livre?: string }>
}) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')
  const { providerId } = await params
  const provider = await ownedProvider(profile.id, providerId)
  if (!provider) notFound()

  const flags = await searchParams
  const today = todayInLuanda()
  const picked = calendarDate(flags.dia)
  const month = clampMonth(flags.mes ?? picked?.slice(0, 7), today.slice(0, 7))
  const grid = monthGrid(month)
  const [days, resources, services] = await Promise.all([
    providerDays(profile.id, providerId, grid.first, grid.days),
    ownedResources(profile.id, providerId),
    ownedServices(profile.id, providerId),
  ])
  const timeSlots = services.filter((s) => s.fulfilmentModel === 'capacity_slot')
  // What a venue also does by the hour takes no space: its own tab.
  const byHour = days.some((d) => d.resourceId === null) && resources.length > 0
  const space = flags.espaco === 'horas' && byHour ? null
    : resources.find((r) => r.id === flags.espaco) ?? resources[0] ?? null
  const mine = days.filter((d) => d.resourceId === (space?.id ?? null))

  const href = (o: { mes?: string; dia?: string; espaco?: string }) => {
    const q = new URLSearchParams()
    const s = o.espaco ?? (space ? (resources.length > 1 || byHour ? space.id : undefined) : byHour ? 'horas' : undefined)
    if (s) q.set('espaco', s)
    q.set('mes', o.mes ?? month)
    if (o.dia) q.set('dia', o.dia)
    return `/painel/${providerId}/calendario?${q}${o.dia ? '#dia' : ''}`
  }
  const open = mine.find((d) => d.date === picked) ?? null
  const done = (['bloqueado', 'ocupado', 'livre'] as const).find((k) => flags[k])
  const free = mine.filter((d) => d.date >= today && d.state === 'livre').length

  const cells: (CalendarDay | null)[] = [...Array<null>(grid.leading).fill(null), ...mine]
  while (cells.length % 7) cells.push(null)
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7))

  return (
    <>
      <PageHead title="Calendário"
                sub={space
                  ? 'Toque num dia livre para o bloquear. Só uma reserva com pagamento pedido ou confirmada, ou um bloqueio seu, ocupa o dia.'
                  : 'As marcações de cada dia. Toque num dia para ver quem vem ou marcar um horário ocupado.'} />

      {resources.length > 1 || byHour ? (
        <ul className={day.tabs} aria-label="Espaço">
          {resources.map((r) => (
            <li key={r.id}><a href={href({ espaco: r.id, dia: picked })} aria-current={space?.id === r.id ? 'page' : undefined}>{r.name}</a></li>
          ))}
          {byHour ? <li><a href={href({ espaco: 'horas', dia: picked })} aria-current={space ? undefined : 'page'}>Serviços por horário</a></li> : null}
        </ul>
      ) : null}

      <div className={day.calendar}>
        <div>
          <div className={day.monthHead}>
            <h2 className={day.monthName}>{grid.label}</h2>
            <nav className={day.turn} aria-label="Mês">
              {month > today.slice(0, 7) ? <a href={href({ mes: grid.prev })} rel="prev">Anterior</a> : <span aria-hidden="true">Anterior</span>}
              <a href={href({ mes: grid.next })} rel="next">Seguinte</a>
            </nav>
          </div>
          <table className={day.month}>
            <caption className={dash.srOnly}>{space ? `${space.name}, ${grid.label}` : grid.label}</caption>
            <thead><tr>{WEEK.map((w) => <th key={w} scope="col"><abbr title={w} style={{ textDecoration: 'none' }}>{w.slice(0, 3)}</abbr></th>)}</tr></thead>
            <tbody>
              {weeks.map((week, i) => (
                <tr key={i}>
                  {week.map((d, j) => d ? <td key={d.date}><Cell d={d} today={today} picked={d.date === picked} providerId={providerId} href={href({ dia: d.date })} /></td> : <td key={`v${j}`} className={day.out} />)}
                </tr>
              ))}
            </tbody>
          </table>
          {space ? <p className={dash.note} style={{ margin: '12px 0 0' }}>{free === 1 ? '1 dia livre' : `${free} dias livres`} de hoje até ao fim do mês.</p> : null}
        </div>

        <section className={day.panel} id="dia" aria-labelledby="dia-nome">
          {flags.erro ? <p className={dash.alert} role="alert">{TRANSITION_ERROR[flags.erro] ?? TRANSITION_ERROR.dados}</p> : null}
          {done ? <p className={`${dash.alert} ${dash.alertOk}`} role="status">{DONE[done]}</p> : null}
          {open ? (
            <Panel d={open} today={today} providerId={providerId} resourceId={space?.id ?? null} services={timeSlots} />
          ) : (
            <>
              <h2 id="dia-nome">Escolha um dia</h2>
              <p>{space
                ? 'Aceitou uma reserva por telefone ou em pessoa? Bloqueie esse dia, para que ninguém o peça aqui.'
                : 'Um cliente marcou por telefone ou ao balcão? Escolha o dia e marque esse horário como ocupado.'}</p>
            </>
          )}
        </section>
      </div>
    </>
  )
}

function Cell({ d, today, picked, providerId, href }: { d: CalendarDay; today: string; picked: boolean; providerId: string; href: string }) {
  const gone = d.date < today
  const only = d.entries.length === 1 ? d.entries[0]! : null
  const who = only ? (only.status === 'blocked' ? null : only.clientName ?? 'Cliente') : d.entries.length > 1 ? `${d.entries.length} no mesmo dia` : null
  const cls = [day.cell, day[d.state], gone && day.gone, d.date === today && day.today, picked && day.picked].filter(Boolean).join(' ')
  const body = (
    <>
      <b>{Number(d.date.slice(8))}</b>{' '}
      <span>{gone && (d.state === 'livre' || d.state === 'vazio') ? '' : d.state === 'vazio' ? 'vazio' : DAY_STATE_LABEL[d.state]}</span>{' '}
      {who ? <span className={day.who}>{who}</span> : null}
    </>
  )
  // One client's day goes straight to their booking; a day gone by with nobody on it goes nowhere.
  if (gone && !d.entries.length) return <span className={cls}>{body}</span>
  const to = only && only.status !== 'blocked' ? `/painel/${providerId}/reservas/${only.id}` : href
  return <a className={cls} href={to} aria-current={d.date === today ? 'date' : undefined}>{body}</a>
}

function Panel({ d, today, providerId, resourceId, services }: {
  d: CalendarDay; today: string; providerId: string; resourceId: string | null; services: { id: string; name: string }[]
}) {
  const b = bandDate(d.date)
  const past = d.date < today
  const canBlock = !past && resourceId && d.state !== 'reservado' && d.state !== 'bloqueado'
  return (
    <>
      <h2 id="dia-nome">{b.weekday}, {formatYmd(d.date, { year: false })}</h2>
      {d.entries.length > 0 ? (
        <ul className={day.entries}>
          {d.entries.map((e) => (
            <li key={e.id}>
              {e.status === 'blocked' ? (
                <>
                  <span>{e.appointment ? 'Horário ocupado' : 'Bloqueado por si'} · {slotSpan(e.startsAt, e.endsAt)}{e.serviceName ? ` · ${e.serviceName}` : ''}</span>
                  {past ? null : (
                    <form action={doUnblock} style={{ marginTop: 8 }}>
                      <input type="hidden" name="providerId" value={providerId} />
                      <input type="hidden" name="bookingId" value={e.id} />
                      <input type="hidden" name="date" value={d.date} />
                      {resourceId ? <input type="hidden" name="resourceId" value={resourceId} /> : null}
                      <button type="submit" className={`${dash.btn} ${dash.btnGhost}`}>{e.appointment ? 'Libertar o horário' : 'Desbloquear'}</button>
                    </form>
                  )}
                </>
              ) : (
                <>
                  <a href={`/painel/${providerId}/reservas/${e.id}`}>{e.clientName ?? 'Cliente'}</a>
                  <span>{providerStatusLabel(e.status, e.appointment)} · {slotSpan(e.startsAt, e.endsAt)}{e.serviceName ? ` · ${e.serviceName}` : ''}{e.partySize ? ` · ${e.partySize} pessoas` : ''}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : <p>{past ? 'Nada neste dia.' : resourceId ? 'Livre. Qualquer cliente pode pedir este dia.' : 'Ainda sem marcações.'}</p>}

      {canBlock ? (
        <form action={doBlockDate}>
          <input type="hidden" name="providerId" value={providerId} />
          <input type="hidden" name="resourceId" value={resourceId} />
          <input type="hidden" name="date" value={d.date} />
          <button type="submit" className={`${dash.btn} ${dash.btnPrimary}`}>Bloquear este dia</button>
          <details className={dash.edit}>
            <summary>Só parte do dia</summary>
            <div className={dash.fields}>
              <label className={dash.field}><span className={dash.label}>Das</span><input className={dash.input} type="time" name="startTime" defaultValue="00:00" /></label>
              <label className={dash.field}><span className={dash.label}>Até</span><input className={dash.input} type="time" name="endTime" defaultValue="23:59" /></label>
            </div>
          </details>
        </form>
      ) : null}

      {!past && !resourceId && services.length > 0 ? (
        <form action={doBlockDate} className={dash.form}>
          <input type="hidden" name="providerId" value={providerId} />
          <input type="hidden" name="date" value={d.date} />
          <label className={dash.field}>
            <span className={dash.label}>Serviço</span>
            <select className={dash.input} name="serviceId" required defaultValue={services[0]!.id}>
              {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <div className={dash.fields}>
            <label className={dash.field}><span className={dash.label}>Das</span><input className={dash.input} type="time" name="startTime" required step={300} /></label>
            <label className={dash.field}><span className={dash.label}>Até</span><input className={dash.input} type="time" name="endTime" required step={300} /></label>
          </div>
          <button type="submit" className={`${dash.btn} ${dash.btnPrimary}`}>Marcar como ocupado</button>
        </form>
      ) : null}
    </>
  )
}
