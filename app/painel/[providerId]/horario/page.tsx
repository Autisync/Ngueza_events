import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { BackLink } from '@/app/dash/parts'
import { currentProfile } from '@/lib/auth'
import { ownedProvider, ownedServices } from '@/lib/painel'
import { openingHours, ownHoursCount, timeOffPage } from '@/lib/schedule'
import {
  INTERVALS_PER_DAY, WEEKDAYS, cursorOf, intervalLabel, overlapNotice, parseCursor, timeOffLabel,
  type Interval,
} from '@/lib/schedule-input'
import { PROVIDER_STATUS_LABEL, formatWhen } from '@/lib/booking-labels'
import { isUuid } from '@/lib/safe'
import { doAddTimeOff, doRemoveTimeOff, doSaveWeek } from '../../schedule-actions'
import styles from '../../painel.module.css'

export const metadata: Metadata = { title: 'Horário e ausências', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERROR: Record<string, string> = {
  semana_hora: 'Indique as horas no formato 08:00.',
  semana_minutos: 'Use horas de 5 em 5 minutos, por exemplo 08:00 ou 08:05.',
  semana_ordem: 'A hora de fecho tem de ser depois da hora de abertura.',
  semana_sobreposto: 'Dois intervalos do mesmo dia sobrepõem-se.',
  semana_dados: 'Não foi possível guardar o horário. Verifique os intervalos e tente de novo.',
  ausencia_ordem: 'A ausência tem de terminar depois de começar.',
  ausencia_dados: 'Verifique as datas da ausência.',
  ausencia_past: 'Essa ausência já terminou. Indique datas a partir de hoje.',
  ausencia_limit: 'Já tem 200 ausências por terminar. Remova algumas antes de adicionar outra.',
  ausencia_invalid: 'Uma ausência pode durar até 366 dias. Verifique as datas.',
}

const DONE: Record<string, string> = {
  semana: 'Horário guardado.',
  ausencia: 'Ausência adicionada.',
  ausencia_removida: 'Ausência removida.',
}

/** What a new parceiro sees before saving anything: a suggestion, not saved. */
const SUGGESTED: Interval[] = [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: '08:00', closes: '18:00' }))

/** An <input type="time"> cannot hold 24:00; 00:00 as an end means midnight. */
const timeValue = (t: string) => (t === '24:00' ? '00:00' : t)

/**
 * «Horário e ausências» (slice 59a): the weekly hours of the parceiro, or
 * of one time-slot offering, and the periods it takes no requests. Server
 * rendered, plain forms: no client JavaScript.
 */
export default async function Horario({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ servico?: string; erro?: string; dia?: string; feito?: string; depois?: string; nova?: string }>
}) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')

  const { providerId } = await params
  const provider = await ownedProvider(profile.id, providerId)
  if (!provider) notFound()
  const flags = await searchParams

  const services = (await ownedServices(profile.id, providerId)).filter((s) => s.fulfilmentModel === 'capacity_slot')
  const scope = services.find((s) => s.id === flags.servico) ?? null
  const after = parseCursor(flags.depois)

  const [own, business, counts, offs] = await Promise.all([
    scope ? openingHours(profile.id, providerId, scope.id) : Promise.resolve(null),
    openingHours(profile.id, providerId, null),
    ownHoursCount(profile.id, providerId),
    timeOffPage(profile.id, providerId, after),
  ])
  const saved = scope ? own! : business
  // What the form shows: the saved week; for an offering without its own,
  // the business's; for a business without any, a suggestion to confirm.
  const shown = saved.length > 0 ? saved : scope ? business : SUGGESTED
  const suggesting = !scope && business.length === 0
  const base = `/painel/${provider.id}`
  const dayLabel = (n: string | undefined) => WEEKDAYS.find((d) => String(d.day) === n)?.label
  const newId = isUuid(flags.nova ?? '') ? flags.nova : undefined

  return (
    <main>
      <section className={styles.top}>
        <div className={styles.wrap}>
          <BackLink href={base} label={provider.name} />
          <h1 className={styles.title}>Horário e ausências</h1>
        </div>
      </section>
      <div className={styles.wrap}>
        {/* ---- the week ---- */}
        <div className={styles.card} id="semana">
          <h2>Horário semanal</h2>
          {/* Inside the card each action returns to (#semana, #ausencias),
              so the result is on screen after the jump, on a phone too. */}
          <Feedback flags={flags} section="semana" dayLabel={dayLabel(flags.dia)} />
          <p className={styles.note}>
            Horas de Luanda. Os serviços com duração vão poder ser marcados só dentro deste horário.
            Para um dia com pausa ao almoço, use dois intervalos.
          </p>

          {services.length > 0 ? (
            <ul className={styles.scopes} aria-label="Horário de">
              <li>
                <a href={`${base}/horario#semana`} aria-current={scope ? undefined : 'page'}>Todo o negócio</a>
              </li>
              {services.map((s) => (
                <li key={s.id}>
                  <a href={`${base}/horario?servico=${s.id}#semana`} aria-current={scope?.id === s.id ? 'page' : undefined}>
                    {s.name}{counts.get(s.id) ? ' · horário próprio' : ''}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}

          {scope ? (
            <p className={styles.hint} style={{ marginTop: 0, marginBottom: 12 }}>
              {saved.length > 0
                ? `«${scope.name}» tem horário próprio: usa só estas horas. Para voltar ao horário do negócio, marque todos os dias como fechados e guarde.`
                : `«${scope.name}» usa o horário do negócio. Guarde um horário aqui só se este serviço tiver horas diferentes, por exemplo ao domicílio só ao sábado.`}
            </p>
          ) : suggesting ? (
            <p className={styles.hint} style={{ marginTop: 0, marginBottom: 12 }}>
              Ainda não definiu o horário. Sugerimos segunda a sábado, das 08:00 às 18:00: ajuste e guarde.
            </p>
          ) : null}

          {saved.length > 0 ? (
            <ul className={styles.summary} aria-label="Horário guardado">
              {WEEKDAYS.map((d) => {
                const today = saved.filter((i) => i.weekday === d.day)
                return (
                  <li key={d.day}>
                    <span>{d.label}</span>
                    <span>{today.length ? today.map(intervalLabel).join(', ') : 'Fechado'}</span>
                  </li>
                )
              })}
            </ul>
          ) : null}

          <form action={doSaveWeek}>
            <input type="hidden" name="providerId" value={provider.id} />
            {scope ? <input type="hidden" name="serviceId" value={scope.id} /> : null}
            <div className={styles.week}>
              {WEEKDAYS.map((d) => {
                const today = shown.filter((i) => i.weekday === d.day)
                return (
                  <fieldset className={styles.day} key={d.day}>
                    <legend>{d.label}</legend>
                    <label className={styles.closed}>
                      <input type="checkbox" name={`d${d.day}_fechado`} defaultChecked={today.length === 0} />
                      Fechado
                    </label>
                    <div className={styles.slots}>
                      {Array.from({ length: INTERVALS_PER_DAY }, (_, i) => (
                        <IntervalInputs key={i} day={d.day} index={i} dayLabel={d.label} value={today[i]} />
                      ))}
                    </div>
                  </fieldset>
                )
              })}
            </div>
            <p className={styles.hint} style={{ marginTop: -6, marginBottom: 12 }}>
              Um dia marcado «Fechado» fica fechado, mesmo com horas escritas. Deixe vazios os intervalos que não usa.
              «Até 00:00» é até à meia-noite; de 00:00 até 00:00 é o dia inteiro.
            </p>
            <button className={styles.submit} type="submit">Guardar horário</button>
          </form>
        </div>

        {/* ---- time off ---- */}
        <div className={styles.card} id="ausencias">
          <h2>Ausências</h2>
          <Feedback flags={flags} section="ausencia" />
          <p className={styles.note}>
            Férias, feriados ou dias em que não atende. Uma ausência não cancela pedidos nem reservas já feitos:
            mostramos os que coincidem, para decidir cada um.
          </p>

          <form action={doAddTimeOff}>
            <input type="hidden" name="providerId" value={provider.id} />
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>De</span>
                <input className={styles.input} type="date" name="fromDate" required />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Hora de início <span className={styles.when}>(opcional)</span></span>
                <input className={styles.input} type="time" name="fromTime" step={300} />
              </label>
            </div>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Até</span>
                <input className={styles.input} type="date" name="toDate" required />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Hora de fim <span className={styles.when}>(opcional)</span></span>
                <input className={styles.input} type="time" name="toTime" step={300} />
              </label>
            </div>
            <p className={styles.hint} style={{ marginTop: -8, marginBottom: 14 }}>
              Sem horas, os dias contam inteiros, do primeiro ao último.
            </p>
            {services.length > 0 ? (
              <label className={styles.field}>
                <span className={styles.label}>Aplica-se a</span>
                <select className={styles.select} name="serviceId" defaultValue="">
                  <option value="">Todo o negócio</option>
                  {services.map((s) => <option key={s.id} value={s.id}>Só «{s.name}»</option>)}
                </select>
              </label>
            ) : null}
            <label className={styles.field}>
              <span className={styles.label}>Nota <span className={styles.when}>(opcional)</span></span>
              <input className={styles.input} name="note" maxLength={300} placeholder="Férias da equipa" />
              <span className={styles.hint}>Só você vê esta nota. Os clientes vêem apenas que não há horas livres.</span>
            </label>
            <button className={`${styles.submit} ${styles.ghost}`} type="submit">Adicionar ausência</button>
          </form>

          <h3 style={{ fontSize: 'var(--texto-base)', margin: '20px 0 10px' }}>Ausências marcadas</h3>
          {offs.items.length === 0 ? (
            <p className={styles.empty}>{after ? 'Não há mais ausências.' : 'Não tem ausências marcadas.'}</p>
          ) : (
            <div className={styles.list}>
              {offs.items.map((t) => (
                <div className={styles.item} key={t.id} id={`ausencia-${t.id}`} style={{ display: 'block' }}
                     aria-current={t.id === newId ? 'true' : undefined}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' }}>
                    <div style={{ minWidth: 0 }}>
                      <strong>{timeOffLabel(t.startsAt, t.endsAt)}</strong>
                      <span className={styles.meta}>
                        {t.serviceName ? `Só «${t.serviceName}»` : 'Todo o negócio'}
                        {t.note ? ` · ${t.note}` : ''}
                      </span>
                    </div>
                    <form action={doRemoveTimeOff}>
                      <input type="hidden" name="providerId" value={provider.id} />
                      <input type="hidden" name="timeOffId" value={t.id} />
                      <button className={`${styles.mini} ${styles.danger}`} type="submit">Remover</button>
                    </form>
                  </div>
                  {t.overlapCount > 0 ? (
                    <div style={{ marginTop: 8 }}>
                      <p className={styles.hint} style={{ marginTop: 0, color: 'var(--aviso)', fontWeight: 600 }}>
                        {overlapNotice(t.overlapCount)}
                      </p>
                      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 'var(--texto-sm)' }}>
                        {t.overlapping.map((b) => (
                          <li key={b.id}>
                            <a href={`${base}/reservas/${b.id}`}>
                              {formatWhen(b.startsAt)}{b.serviceName ? ` · ${b.serviceName}` : ''}
                            </a>
                            {` · ${PROVIDER_STATUS_LABEL[b.status as keyof typeof PROVIDER_STATUS_LABEL] ?? b.status}`}
                          </li>
                        ))}
                      </ul>
                      {t.overlapCount > t.overlapping.length ? (
                        <p className={styles.hint}>
                          E mais {t.overlapCount - t.overlapping.length}: veja <a href={`${base}/reservas`}>Reservas</a>.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
          <div className={styles.actions}>
            {after ? <a className={styles.mini} href={`${base}/horario#ausencias`}>Voltar ao início</a> : null}
            {offs.more ? (
              <a className={styles.mini} href={`${base}/horario?depois=${encodeURIComponent(cursorOf(offs.items[offs.items.length - 1]!))}#ausencias`}>
                Ver mais
              </a>
            ) : null}
          </div>
        </div>
      </div>
    </main>
  )
}

/** The result of the last action of one section: its `feito` or `erro`. */
function Feedback({
  flags, section, dayLabel,
}: { flags: { feito?: string; erro?: string }; section: 'semana' | 'ausencia'; dayLabel?: string }) {
  const mine = (v: string | undefined) => v !== undefined && (v === section || v.startsWith(`${section}_`))
  if (mine(flags.feito) && DONE[flags.feito!]) {
    return <p className={`${styles.alert} ${styles.ok}`} role="status">{DONE[flags.feito!]}</p>
  }
  if (mine(flags.erro)) {
    return (
      <p className={styles.alert} role="alert">
        {section === 'semana' && dayLabel ? `${dayLabel}: ` : ''}
        {ERROR[flags.erro!] ?? (section === 'semana' ? ERROR.semana_dados : ERROR.ausencia_dados)}
      </p>
    )
  }
  return null
}

function IntervalInputs({
  day, index, dayLabel, value,
}: { day: number; index: number; dayLabel: string; value: Interval | undefined }) {
  const n = index + 1
  return (
    <>
      <label>
        <span className={styles.slotLabel}>{index === 0 ? 'De' : `De (${n}.º)`}</span>
        <input className={styles.input} type="time" step={300} name={`d${day}_${index}_de`}
               defaultValue={value?.opens ?? ''} aria-label={`${dayLabel}, intervalo ${n}, de`} />
      </label>
      <label>
        <span className={styles.slotLabel}>{index === 0 ? 'Até' : `Até (${n}.º)`}</span>
        <input className={styles.input} type="time" step={300} name={`d${day}_${index}_ate`}
               defaultValue={value ? timeValue(value.closes) : ''} aria-label={`${dayLabel}, intervalo ${n}, até`} />
      </label>
    </>
  )
}
