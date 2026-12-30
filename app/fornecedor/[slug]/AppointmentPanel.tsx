import { doRequestBooking } from '@/app/booking-actions'
import { freeDays, freeSlots, servedMunicipalities, type PublicInterval, type ServedMunicipality } from '@/lib/appointments'
import {
  APPOINTMENT_ERROR, clampMonth, durationLabel, monthGrid, PLACE_LABEL, slotLabel,
} from '@/lib/booking-labels'
import { formatYmd } from '@/lib/project-math'
import { priceParts, priceText } from '@/lib/money'
import type { PublicService } from '@/lib/provider'
import { calendarDate } from '@/lib/safe'
import { buttonClass } from '@/app/ui/Button'
import { Price } from '@/app/ui/Price'
import { homeVisitsOpen } from '@/lib/switches'
import { OpeningHours } from './OpeningHours'
import styles from './provider.module.css'

/**
 * Booking an appointment (slice 59b, D7): the chosen offering, a month of
 * free days, the free times of the chosen day as radios, and the request.
 * A server component with no client script (the profile route is near
 * both budgets): every step is a link or a plain form POST.
 *
 * Free days and times come from the database's definer functions (0078),
 * which answer for anyone without showing a booking; the request is judged
 * again by the database when it is sent.
 */

/** How far ahead free times are shown: appointment_horizon_days() (0078). */
const HORIZON_DAYS = 60

const addDays = (ymd: string, n: number): string => {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** The day asked for, when free times can be shown for it: from today to
 *  the horizon. The panel names the same day the times are shown for. */
export const appointmentDay = (data: string | undefined, today: string): string | undefined =>
  data && calendarDate(data) && data >= today && data <= addDays(today, HORIZON_DAYS) ? data : undefined

/** The refusals shown next to the free times, not above the form. */
export const FIELD_ERRORS = ['fora_do_horario', 'ausente', 'antecedencia', 'horario_cheio', 'hora', 'morada']

export async function AppointmentPanel({
  provider, service, hours, flags, profile, paused, policyName, today, policy,
}: {
  provider: { id: string; slug: string }
  service: PublicService
  hours: PublicInterval[]
  flags: { erro?: string; mes?: string; data?: string }
  profile: { phone: string | null } | null
  paused: string | null
  policyName: string | null
  today: string
  /** What cancelling costs, folded, under the chosen service. */
  policy: React.ReactNode
}) {
  const base = `/fornecedor/${provider.slug}?servico=${service.id}`
  const duration = service.durationMinutes ?? 0
  const own = hours.filter((h) => h.serviceId === service.id)
  const week = own.length > 0 ? own : hours.filter((h) => h.serviceId === null)

  const summary = (
    <>
      <div className={styles.chosen}>
        <p className={styles.chosenName}>{service.name}</p>
        <p className={styles.chosenMeta}>
          {[priceText(priceParts(service.price, { unit: service.priceUnitLabel })), durationLabel(duration),
            service.servicePlace ? PLACE_LABEL[service.servicePlace] : null].filter(Boolean).join(' · ')}
        </p>
        <a className={styles.chosenOther} href={`/fornecedor/${provider.slug}#reservar`}>Escolher outro serviço</a>
      </div>
      {policy}
    </>
  )

  // Home services open with platform_switches.home_visits_open, after the
  // Privacidade update (spec, Rollout 4). Until then the database refuses
  // them too (bookings_address_required).
  const atHome = service.servicePlace === 'at_client'
  const homeOpen = atHome ? await homeVisitsOpen() : false
  if (atHome && !homeOpen) {
    return (
      <>
        {summary}
        <p className={`${styles.p} ${styles.notice} ${styles.noticeWarn}`} role="status">
          Marcação em casa do cliente em breve — <a href="/pedir-orcamento">peça um orçamento</a> a
          este e a outros parceiros.
        </p>
      </>
    )
  }

  if (week.length === 0) {
    return (
      <>
        {summary}
        <p className={styles.empty}>Este parceiro ainda não definiu o horário.</p>
      </>
    )
  }

  // The month on show: never before this month, never past the horizon's.
  const horizon = addDays(today, HORIZON_DAYS)
  const month = clampMonth(flags.mes, today.slice(0, 7))
  const grid = monthGrid(month > horizon.slice(0, 7) ? horizon.slice(0, 7) : month)
  const picked = appointmentDay(flags.data, today)
  const [days, slots, areas] = await Promise.all([
    freeDays(service.id, grid.first, grid.days),
    picked ? freeSlots(service.id, picked) : Promise.resolve([]),
    // Only the form needs them: a client, a day and times to choose from.
    atHome && picked && profile ? servedMunicipalities(provider.id) : Promise.resolve([]),
  ])
  // The address's own refusal is shown next to the address, not the times.
  const addressErr = flags.erro === 'morada' ? APPOINTMENT_ERROR.morada! : null
  const fieldErr = flags.erro !== 'morada' && FIELD_ERRORS.includes(flags.erro ?? '')
    ? (APPOINTMENT_ERROR[flags.erro!] ?? 'Esse horário já está completo. Escolha outra hora ou outro dia.')
    : null
  const returnTo = `${base}${picked ? `&mes=${picked.slice(0, 7)}&data=${picked}` : ''}#reservar`

  return (
    <>
      {summary}
      {own.length > 0 ? (
        <details style={{ margin: '0 0 16px' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: '0.92rem' }}>Horário deste serviço</summary>
          <div style={{ marginTop: 10 }}><OpeningHours intervals={own} label={`Horário — ${service.name}`} /></div>
        </details>
      ) : null}

      {(fieldErr ?? addressErr) && !picked ? (
        // A refusal that sent the client back to the month (time off, no time chosen).
        <p className={styles.fieldErr} role="alert" style={{ margin: '0 0 12px' }}>{fieldErr ?? addressErr}</p>
      ) : null}
      <div className={styles.calHead} id="dias">
        <h3 className={styles.h} style={{ margin: 0, fontSize: '0.98rem' }}>Escolha o dia</h3>
        <nav className={styles.calNav} aria-label="Mês">
          {grid.prev >= today.slice(0, 7)
            ? <a href={`${base}&mes=${grid.prev}#dias`} aria-label="Mês anterior">‹</a>
            : <span aria-hidden="true">‹</span>}
          <strong>{grid.label}</strong>
          {grid.next <= horizon.slice(0, 7)
            ? <a href={`${base}&mes=${grid.next}#dias`} aria-label="Mês seguinte">›</a>
            : <span aria-hidden="true">›</span>}
        </nav>
      </div>
      {!days.ok ? (
        <p className={styles.p} role="status">Horários indisponíveis agora. Escolha um dia para ver as horas.</p>
      ) : null}
      <div className={styles.cal}>
        {['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((w) => (
          <span key={w} className={styles.wd} aria-hidden="true">{w}</span>
        ))}
        {Array.from({ length: grid.leading }, (_, i) => <span key={`b${i}`} aria-hidden="true" />)}
        {Array.from({ length: grid.days }, (_, i) => {
          const date = `${grid.month}-${String(i + 1).padStart(2, '0')}`
          const out = date < today || date > horizon
          // On a timeout every day in range is offered: its times say the truth.
          const free = !out && (days.ok ? days.days.has(date) : true)
          const label = `${i + 1} — ${date === today ? 'hoje, ' : ''}${out ? 'indisponível' : free ? 'com horas livres' : 'sem horas livres'}`
          const cls = `${styles.day} ${out ? styles.past : free ? styles.free : styles.none} ${date === today ? styles.today : ''} ${picked === date ? styles.picked : ''}`
          return free ? (
            <a key={date} className={cls} aria-label={`${label}: ver as horas`}
               aria-current={picked === date ? 'date' : undefined}
               href={`${base}&mes=${grid.month}&data=${date}#horas`}>{i + 1}</a>
          ) : (
            <span key={date} className={cls} aria-label={label}>{i + 1}</span>
          )
        })}
      </div>
      <p className={styles.legend}>
        <span className={styles.legendHint}>Toque num dia para ver as horas livres.</span>
        <span><i className={`${styles.dot} ${styles.dotFree}`} />Com horas livres</span>
        <span><i className={`${styles.dot} ${styles.dotNone}`} />Sem horas livres</span>
      </p>

      <div id="horas" style={{ marginTop: 18 }}>
        {!picked ? null : slots.length === 0 ? (
          <p className={styles.empty}>Sem horas livres a {formatYmd(picked)}. Escolha outro dia.</p>
        ) : paused ? (
          <p className={`${styles.p} ${styles.notice} ${styles.noticeWarn}`} role="status">{paused}</p>
        ) : atHome && profile && areas.length === 0 ? (
          <p className={`${styles.p} ${styles.notice} ${styles.noticeWarn}`} role="status">
            Este parceiro ainda não indicou onde atende. <a href="/pedir-orcamento">Peça um orçamento</a> a
            este e a outros parceiros.
          </p>
        ) : !profile ? (
          <>
            <p className={styles.fl}>Horas livres a {formatYmd(picked)}</p>
            <div className={styles.slots}>
              {slots.map((s) => <span key={s} className={styles.slotStatic}>{slotLabel(s, duration)}</span>)}
            </div>
            <p className={styles.p}>
              <a href={`/entrar?next=${encodeURIComponent(returnTo)}`}>Entre na sua conta</a> para pedir uma
              destas horas; voltará aqui com o dia já escolhido. Ainda não tem conta?{' '}
              <a href={`/criar-conta?next=${encodeURIComponent(returnTo)}`}>Criar conta</a>.
            </p>
          </>
        ) : (
          <form action={doRequestBooking}>
            <input type="hidden" name="kind" value="marcacao" />
            <input type="hidden" name="providerId" value={provider.id} />
            <input type="hidden" name="providerSlug" value={provider.slug} />
            <input type="hidden" name="serviceId" value={service.id} />
            {fieldErr ? <p id="erro-hora" className={styles.fieldErr} role="alert" style={{ margin: '0 0 12px' }}>{fieldErr}</p> : null}
            <fieldset className={styles.slots} aria-describedby={fieldErr ? 'erro-hora' : undefined}>
              <legend>Horas livres a {formatYmd(picked)}</legend>
              {slots.map((s, i) => (
                <label key={s} className={styles.slot}>
                  <input type="radio" name="startsAt" value={s} required={i === 0} />
                  {slotLabel(s, duration)}
                </label>
              ))}
            </fieldset>

            {atHome ? <HomeAddress areas={areas} error={addressErr} /> : null}

            <div style={{ display: 'grid', gap: 14, marginBottom: 14 }}>
              <label>
                <span className={styles.fl}>Telemóvel (WhatsApp)</span>
                <input type="tel" name="phone" required maxLength={40} autoComplete="tel"
                       inputMode="tel" placeholder="923 456 789" defaultValue={profile.phone ?? ''}
                       className={`${styles.ctl} ${flags.erro === 'telefone' ? styles.ctlBad : ''}`}
                       aria-invalid={flags.erro === 'telefone' || undefined} />
                <span style={{ display: 'block', marginTop: 5, fontSize: '0.83rem', color: 'var(--tinta-3)' }}>
                  O parceiro só vê o seu número depois de aceitar o pedido. Nunca aparece publicamente.
                </span>
              </label>
              <label>
                <span className={styles.fl}>Observações <span className={styles.opt}>(opcional)</span></span>
                <textarea name="notes" maxLength={1000} rows={3} className={styles.ctl} style={{ resize: 'vertical' }} />
              </label>
            </div>
            <label className={flags.erro === 'aceitar' ? styles.acceptBad : undefined}
                   style={{ display: 'flex', gap: 10, alignItems: 'flex-start', margin: '0 0 14px', fontSize: '0.9rem' }}>
              <input type="checkbox" name="aceito" required style={{ marginTop: 3 }}
                     aria-invalid={flags.erro === 'aceitar' || undefined} />
              <span>
                Li e aceito os <a href="/termos" target="_blank">Termos de Utilização</a> e a política de
                cancelamento acima{policyName ? ` («${policyName}»)` : ''}.
              </span>
            </label>
            <button className={buttonClass('primary', { block: true })} type="submit">
              Pedir marcação
            </button>
            <p style={{ marginTop: 10, fontSize: '0.85rem', color: 'var(--tinta-3)' }}>
              O parceiro responde antes da hora pedida (no máximo em 48 horas). A hora só fica
              reservada depois de aceite e confirmada. Pague sempre pelos dados da página da
              marcação — <a href="/ajuda#pagar">como pagar com segurança</a>.
            </p>
          </form>
        )}
      </div>
    </>
  )
}

/**
 * Where a home service happens (slice 59c, D9): a município the parceiro
 * serves, grouped by província, the street, a reference point and access
 * notes. Plain fields in the POST form, no script. The database checks the
 * município again; the parceiro reads the street only after accepting.
 */
function HomeAddress({ areas, error }: { areas: ServedMunicipality[]; error: string | null }) {
  const provinces = [...new Set(areas.map((a) => a.province ?? ''))]
  return (
    <fieldset id="morada" style={{ border: 0, padding: 0, margin: '0 0 14px', display: 'grid', gap: 14 }}
              aria-describedby={error ? 'erro-morada morada-nota' : 'morada-nota'}>
      <legend className={styles.fl} style={{ fontSize: '0.98rem', marginBottom: 4 }}>Morada do serviço</legend>
      <input type="hidden" name="emCasa" value="1" />
      {error ? <p id="erro-morada" className={styles.fieldErr} role="alert" style={{ margin: 0 }}>{error}</p> : null}
      <label>
        <span className={styles.fl}>Município</span>
        <select name="municipio" required defaultValue="" className={`${styles.ctl} ${error ? styles.ctlBad : ''}`}
                aria-invalid={error ? true : undefined}>
          <option value="" disabled>Escolha o município</option>
          {provinces.map((province) => {
            const options = areas.filter((a) => (a.province ?? '') === province)
              .map((a) => <option key={a.id} value={a.id}>{a.name}</option>)
            return province ? <optgroup key={province} label={province}>{options}</optgroup> : options
          })}
        </select>
      </label>
      <label>
        <span className={styles.fl}>Rua, número e bairro</span>
        <input type="text" name="morada" required minLength={5} maxLength={300} autoComplete="street-address"
               placeholder="Ex.: Rua Direita do Camama, 12, Bairro Jardim"
               className={`${styles.ctl} ${error ? styles.ctlBad : ''}`} aria-invalid={error ? true : undefined} />
      </label>
      <label>
        <span className={styles.fl}>Ponto de referência <span className={styles.opt}>(opcional)</span></span>
        <input type="text" name="referencia" maxLength={200} placeholder="Ex.: Ao lado da escola primária"
               className={styles.ctl} />
      </label>
      <label>
        <span className={styles.fl}>Indicações de acesso <span className={styles.opt}>(opcional)</span></span>
        <textarea name="acesso" maxLength={500} rows={2} placeholder="Ex.: Portão azul, 2.º andar, ligar ao chegar"
                  className={styles.ctl} style={{ resize: 'vertical' }} />
      </label>
      <p id="morada-nota" style={{ margin: 0, fontSize: '0.83rem', color: 'var(--tinta-3)' }}>
        O parceiro vê o município quando recebe o pedido, e a morada só depois de o aceitar.
      </p>
    </fieldset>
  )
}

/** On a parceiro with appointment offerings and no ?servico=: each one,
 *  with «Marcar», where the booking form would be. */
export function AppointmentChooser({ slug, services }: { slug: string; services: PublicService[] }) {
  return (
    <div className={styles.chooser}>
      <p className={styles.p}>Escolha o serviço para ver os dias e as horas livres:</p>
      <div className={styles.svc}>
        {services.map((s) => (
          <div className={styles.svcRow} key={s.id}>
            <div className={styles.svcText}>
              <p className={styles.svcName}>{s.name}</p>
              <p className={styles.svcMeta}>
                {[durationLabel(s.durationMinutes ?? 0), s.servicePlace ? PLACE_LABEL[s.servicePlace] : null]
                  .filter(Boolean).join(' · ')}
              </p>
            </div>
            <div className={styles.svcSide}>
              <Price price={s.price} unit={s.priceUnitLabel}
                     minimum={s.priceCountsPeople ? s.minCapacity : null} className={styles.svcPrice} />
              <a className={styles.svcAction} href={`/fornecedor/${slug}?servico=${s.id}#reservar`}
                 aria-label={`Marcar ${s.name}`}>Marcar</a>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
