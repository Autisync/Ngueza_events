import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { formatPrice } from '@/lib/money'
import { categoryOfferingDefaults, formOptions, ownedProvider, ownedServices } from '@/lib/painel'
import { capacityLine, ownPoolLabel } from '@/lib/painel-labels'
import { perUnit, priceUnits } from '@/lib/price-units'
import { homeVisitsOpen } from '@/lib/switches'
import { durationLabel, PLACE_LABEL } from '@/lib/schedule-input'
import { doAddService, doRemoveService, doUpdateService } from '../../actions'
import { ServiceFields } from '../ServiceFields'
import { PageHead } from '@/app/dash/parts'
import styles from '../../painel.module.css'
import { ERRORS, Flash } from '../Flash'

export const metadata: Metadata = { title: 'Serviços e preços', robots: { index: false } }
export const dynamic = 'force-dynamic'

/** What the business sells and for how much (its own page since slice 92). */
export default async function Servicos({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ erro?: string; guardado?: string; editar?: string }>
}) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')
  const { providerId } = await params
  const provider = await ownedProvider(profile.id, providerId)
  if (!provider) notFound()

  const [services, { categories }, units, homeVisits, offeringDefaults, flags] = await Promise.all([
    ownedServices(profile.id, providerId), formOptions(), priceUnits(), homeVisitsOpen(),
    // What «Adicionar serviço» starts with (slice 59d): the business's category.
    categoryOfferingDefaults(provider.categoryId), searchParams,
  ])

  return (
    <>
      <PageHead title="Serviços e preços" sub="Um preço claro traz pedidos de quem já sabe quanto custa." />
      <Flash flags={flags} />
      <div className={styles.wrap}>
        <div className={styles.card} id="servicos">
          <h2>O que os clientes vêem</h2>
          <p className={styles.note}>
            Perfis com preços concretos aparecem mais acima nos resultados. Se prefere negociar,
            escolha «sob consulta» — continua a aparecer, apenas mais abaixo.
          </p>
          {provider.supplierType !== 'venue' || provider.timeSlotServiceCount > 0 ? (
            <p className={styles.note}>
              Os serviços por horário podem ter duração e local. Os dias e horas em que atende estão
              em <a href={`/painel/${provider.id}/horario`}>Horário e ausências</a>.
              {/* D10: capacity is not asked; an administrator sets it. */}
              {provider.supplierType !== 'venue' ? <> {capacityLine(provider.concurrencyLimit,
                services.some((s) => s.fulfilmentModel === 'capacity_slot' && s.concurrencyLimit !== null))}</> : null}
            </p>
          ) : null}

          {services.length === 0 ? (
            <p className={styles.empty}>Ainda não adicionou serviços.</p>
          ) : (
            <div className={styles.list}>
              {services.map((s) => (
                <div className={styles.item} key={s.id} id={`servico-${s.id}`} style={{ display: 'block' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', alignItems: 'baseline' }}>
                    <div>
                      <strong>{s.name}</strong>
                      <span className={styles.meta}>
                        {perUnit(s.priceUnitLabel)}
                        {` · ${FULFILMENT_LABEL[s.fulfilmentModel]}`}
                        {s.fulfilmentModel === 'capacity_slot' ? ownPoolLabel(s.concurrencyLimit) : ''}
                        {s.fulfilmentModel === 'capacity_slot' && s.durationMinutes
                          ? ` · ${durationLabel(s.durationMinutes)}` : ''}
                        {s.fulfilmentModel === 'capacity_slot' && s.servicePlace
                          ? ` · ${PLACE_LABEL[s.servicePlace]}` : ''}
                        {s.maxCapacity ? ` · até ${s.maxCapacity} pessoas` : ''}
                      </span>
                      {s.description ? <span className={styles.meta}>{s.description}</span> : null}
                    </div>
                    <span className={styles.price}>{formatPrice(s.price)}</span>
                  </div>
                  {/* Edit in place: fixing a price used to mean removing the
                      service and typing it all in again. */}
                  <details style={{ marginTop: 10 }} open={flags.editar === s.id}>
                    <summary className={styles.inline} style={{ marginLeft: 0, cursor: 'pointer', color: 'var(--azul-700)', fontWeight: 600,
                                                             padding: '11px 0', minWidth: 44 }}>
                      Editar
                    </summary>
                    <form action={doUpdateService} style={{ marginTop: 12 }}>
                      <input type="hidden" name="providerId" value={provider.id} />
                      <input type="hidden" name="serviceId" value={s.id} />
                      {flags.editar === s.id && flags.erro ? (
                        <p className={styles.alert} role="alert">{ERRORS[flags.erro] ?? ERRORS.dados}</p>
                      ) : null}
                      <ServiceFields categories={categories} units={units} defaultCategoryId={provider.categoryId}
                                     service={s} idPrefix={`svc-${s.id}`}
                                     timeSlot={s.fulfilmentModel === 'capacity_slot'} homeVisitsOpen={homeVisits} />
                      <div className={styles.actions}>
                        <button className={`${styles.btn} ${styles.go}`} type="submit">Guardar serviço</button>
                      </div>
                    </form>
                    <form action={doRemoveService} style={{ marginTop: 10 }}>
                      <input type="hidden" name="providerId" value={provider.id} />
                      <input type="hidden" name="serviceId" value={s.id} />
                      <button className={`${styles.btn} ${styles.no}`} type="submit">Retirar serviço</button>
                    </form>
                  </details>
                </div>
              ))}
            </div>
          )}

        </div>
        <div className={styles.card} id="novo">
          <h2>Adicionar serviço</h2>
          <form action={doAddService}>
            <input type="hidden" name="providerId" value={provider.id} />
            {/* A new offering takes its parceiro's model (0053): a time slot
                unless this is a venue. */}
            <ServiceFields categories={categories} units={units} defaultCategoryId={provider.categoryId} idPrefix="svc-new"
                           timeSlot={provider.supplierType !== 'venue'} homeVisitsOpen={homeVisits}
                           defaults={offeringDefaults} />
            <button className={`${styles.submit} ${styles.ghost}`} type="submit">
              Adicionar serviço
            </button>
          </form>
        </div>
      </div>
    </>
  )
}

/** How a booking of a service behaves (0053). Set by NGUEZA, shown here. */
const FULFILMENT_LABEL = {
  exclusive_slot: 'cada reserva ocupa o espaço nesse período',
  capacity_slot: 'reservas por horário',
  on_request: 'combinado por pedido',
} as const

