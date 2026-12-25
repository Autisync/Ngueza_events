import type { OfferingDefaults, OwnedService } from '@/lib/painel'
import { majorInput } from '@/lib/money'
import styles from '../painel.module.css'
import { CategoryOptions } from '@/app/CategoryOptions'
import type { CategoryOption } from '@/lib/categories'
import type { PriceUnit } from '@/lib/price-units'
import { NOTICE_OPTIONS, PLACE_LABEL, STEP_OPTIONS } from '@/lib/schedule-input'
import { startingUnit } from '@/lib/painel-labels'

/**
 * The fields of a service, shared by "Adicionar serviço" and each
 * service's own "Editar" form so the two can never drift apart. A server
 * component: plain inputs inside the caller's <form>, no JavaScript.
 */

const amount = (minor: bigint | undefined) => (minor === undefined ? '' : majorInput(minor))

export function ServiceFields({
  categories, units, defaultCategoryId, service, idPrefix, timeSlot = false, homeVisitsOpen = false, defaults,
}: {
  categories: CategoryOption[]
  /** Every price unit (0050); the active ones are offered. */
  units: PriceUnit[]
  defaultCategoryId: string
  service?: OwnedService
  /** Unique per form, so labels and ids never collide across many forms on one page. */
  idPrefix: string
  /** A time-slot (capacity_slot) offering: show its appointment terms (slice 59a). */
  timeSlot?: boolean
  /** platform_switches.home_visits_open: «Em casa do cliente» may be chosen. */
  homeVisitsOpen?: boolean
  /** A new offering's starting values, from the business's category (slice 59d). */
  defaults?: OfferingDefaults
}) {
  const price = service?.price
  const priceMinor = price && price.mode !== 'on_request' ? price.minor : undefined
  const priceMax = price?.mode === 'range' ? price.maxMinor : undefined

  return (
    <>
      <div className={styles.two}>
        <label className={styles.field}>
          <span className={styles.label}>Nome do serviço</span>
          <input className={styles.input} name="name" required minLength={3} maxLength={120}
                 defaultValue={service?.name} placeholder="Ex.: Limpeza de um T3, corte de cabelo, aluguer do salão" />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Categoria</span>
          <select className={styles.select} name="categoryId" required
                  defaultValue={service?.categoryId ?? defaultCategoryId}>
            <CategoryOptions options={categories}
                             current={service ? { id: service.categoryId, name: 'Manter a categoria actual' } : null} />
          </select>
        </label>
      </div>
      <label className={styles.field}>
        <span className={styles.label}>O que inclui</span>
        <textarea className={styles.area} name="description" maxLength={1000}
                  id={`${idPrefix}-description`}
                  defaultValue={service?.description ?? ''}
                  placeholder="Ex.: o que está incluído, o material que leva ou que o espaço tem, e o que fica por conta do cliente." />
        <span className={styles.hint}>
          Aparece na sua página por baixo do preço. Dizer o que está e o que não está incluído
          evita perguntas e mal-entendidos.
        </span>
      </label>
      <div className={styles.two}>
        <label className={styles.field}>
          <span className={styles.label}>Como cobra</span>
          <select className={styles.select} name="priceMode" defaultValue={price?.mode ?? 'exact'}>
            <option value="exact">Preço fixo</option>
            <option value="from">A partir de</option>
            <option value="range">Intervalo</option>
            <option value="on_request">Sob consulta</option>
          </select>
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Unidade</span>
          <select className={styles.select} name="priceUnit" defaultValue={service?.priceUnit ?? startingUnit(units, defaults)}>
            {units.filter((u) => u.isActive || u.slug === service?.priceUnit).map((u) => (
              // A unit retired since this service was priced stays selected,
              // so saving the name does not quietly change what it is per.
              <option key={u.slug} value={u.slug}>
                Por {u.label}{u.isActive ? '' : ' (já não disponível)'}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className={styles.two}>
        <label className={styles.field}>
          <span className={styles.label}>Preço (Kz)</span>
          <input className={styles.input} name="price" inputMode="decimal"
                 defaultValue={amount(priceMinor)} placeholder="180.000" />
          <span className={styles.hint}>Deixe vazio se for sob consulta.</span>
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Preço máximo (Kz)</span>
          <input className={styles.input} name="priceMax" inputMode="decimal"
                 defaultValue={amount(priceMax)} placeholder="620.000" />
          <span className={styles.hint}>Só para intervalo.</span>
        </label>
      </div>
      <div className={styles.two}>
        <label className={styles.field}>
          <span className={styles.label}>Capacidade mínima</span>
          <input className={styles.input} name="minCapacity" type="number" min={1} max={100000}
                 defaultValue={service?.minCapacity ?? ''} />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Capacidade máxima</span>
          <input className={styles.input} name="maxCapacity" type="number" min={1} max={100000}
                 defaultValue={service?.maxCapacity ?? ''} />
        </label>
      </div>
      {timeSlot ? (
        <AppointmentTerms service={service} homeVisitsOpen={homeVisitsOpen} idPrefix={idPrefix}
                          defaults={service ? undefined : defaults} />
      ) : null}
    </>
  )
}

/**
 * How a time-slot offering is booked by appointment (slice 59a, 0077).
 * `terms=1` tells the action these fields were shown, so a form without
 * them (a whole-date offering) never resets them.
 */
function AppointmentTerms({
  service, homeVisitsOpen, idPrefix, defaults,
}: { service?: OwnedService; homeVisitsOpen: boolean; idPrefix: string; defaults?: OfferingDefaults }) {
  // A new offering starts from its category's defaults (slice 59d); «em
  // casa do cliente» only while it may be chosen.
  const defaultPlace = defaults?.servicePlace === 'at_client' && !homeVisitsOpen ? null : defaults?.servicePlace ?? null
  const place = service ? service.servicePlace : defaultPlace
  // Already at the client's home while the switch is off (an administrator
  // set it, or the switch went off since): kept selectable, so saving the
  // name does not quietly move the service.
  const offerHome = homeVisitsOpen || place === 'at_client'
  return (
    <fieldset className={styles.amenities} style={{ display: 'block' }} aria-describedby={`${idPrefix}-terms-hint`}>
      <legend className={styles.label}>Marcações</legend>
      <input type="hidden" name="terms" value="1" />
      <p className={styles.hint} id={`${idPrefix}-terms-hint`} style={{ marginTop: 0, marginBottom: 12 }}>
        Com uma duração, o cliente escolhe só a hora de início, dentro do seu horário. Sem duração, o cliente
        indica o horário que precisa, como até agora.
        {defaults && (defaults.durationMinutes || defaults.servicePlace)
          ? ' Já vem preenchido com o habitual na sua categoria; mude o que for diferente.' : null}
      </p>
      <div className={styles.two}>
        <label className={styles.field}>
          <span className={styles.label}>Duração (minutos)</span>
          <input className={styles.input} name="durationMinutes" type="number" min={5} max={720} step={5}
                 inputMode="numeric" defaultValue={service ? service.durationMinutes ?? '' : defaults?.durationMinutes ?? ''}
                 placeholder="60" />
          <span className={styles.hint}>De 5 em 5 minutos, até 12 horas. Deixe vazio se não tem duração fixa.</span>
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Intervalo depois (minutos)</span>
          <input className={styles.input} name="bufferMinutes" type="number" min={0} max={240} step={5}
                 inputMode="numeric" defaultValue={service?.bufferMinutes ?? 0} />
          <span className={styles.hint}>Tempo para deslocação ou para arrumar antes do cliente seguinte.</span>
        </label>
      </div>
      <div className={styles.two}>
        <label className={styles.field}>
          <span className={styles.label}>Antecedência mínima</span>
          <select className={styles.select} name="noticeMinutes" defaultValue={String(service?.noticeMinutes ?? 60)}>
            {NOTICE_OPTIONS.map((o) => <option key={o.minutes} value={o.minutes}>{o.label}</option>)}
            {service && !NOTICE_OPTIONS.some((o) => o.minutes === service.noticeMinutes)
              ? <option value={service.noticeMinutes}>{service.noticeMinutes} minutos</option> : null}
          </select>
          <span className={styles.hint}>Com quanto tempo, no mínimo, o cliente tem de pedir.</span>
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Horas de início</span>
          <select className={styles.select} name="slotStepMinutes" defaultValue={String(service?.slotStepMinutes ?? 30)}>
            {STEP_OPTIONS.map((m) => (
              <option key={m} value={m}>{m === 60 ? 'De hora a hora' : `De ${m} em ${m} minutos`}</option>
            ))}
          </select>
          <span className={styles.hint}>As horas que o cliente pode escolher, por exemplo 09:00, 09:30, 10:00.</span>
        </label>
      </div>
      <label className={styles.field}>
        <span className={styles.label}>Local do serviço</span>
        <select className={styles.select} name="servicePlace" defaultValue={place ?? ''}>
          <option value="">Não indicar</option>
          <option value="at_provider">{PLACE_LABEL.at_provider}</option>
          {offerHome ? (
            <option value="at_client">
              {PLACE_LABEL.at_client}{homeVisitsOpen ? '' : ' (fechado a novos serviços)'}
            </option>
          ) : null}
          <option value="remote">{PLACE_LABEL.remote}</option>
        </select>
        {homeVisitsOpen ? null : (
          <span className={styles.hint}>Os serviços em casa do cliente ainda não estão abertos na NGUEZA.</span>
        )}
      </label>
    </fieldset>
  )
}
