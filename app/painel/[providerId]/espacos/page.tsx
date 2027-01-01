import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { ownedProvider, ownedResources } from '@/lib/painel'
import { activeAmenities, type Amenity } from '@/lib/amenities'
import { doAddResource, doRemoveResource, doUpdateResource } from '../../actions'
import { PageHead } from '@/app/dash/parts'
import styles from '../../painel.module.css'
import { Flash } from '../Flash'

export const metadata: Metadata = { title: 'Espaços', robots: { index: false } }
export const dynamic = 'force-dynamic'

/** The bookable spaces of a venue, one calendar each (its own page since slice 92). */
export default async function Espacos({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ erro?: string; guardado?: string }>
}) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')
  const { providerId } = await params
  const provider = await ownedProvider(profile.id, providerId)
  if (!provider) notFound()
  // Only a venue has spaces; a service's calendar is its own.
  if (provider.supplierType !== 'venue') notFound()

  const [resources, amenities, flags] = await Promise.all([
    ownedResources(profile.id, providerId), activeAmenities(), searchParams,
  ])

  return (
    <>
      <PageHead title="Espaços" sub="Os salões, jardins ou salas que se reservam em separado." />
      <Flash flags={flags} />
      <div className={styles.wrap}>
        <div className={styles.card} id="espacos">
          <h2>Cada espaço tem a sua agenda</h2>
          <p className={styles.note}>
            Uma casa com dois salões deve ter dois espaços,
            para que reservar um não bloqueie o outro.
          </p>
          <div className={styles.list}>
            {resources.map((r) => (
              <div className={styles.item} key={r.id} style={{ display: 'block' }}>
                {/* Editable in place: the space created at registration
                    had no capacity and no way to set one, so it matched
                    every party size in search. */}
                <form action={doUpdateResource}>
                  <input type="hidden" name="providerId" value={provider.id} />
                  <input type="hidden" name="resourceId" value={r.id} />
                  <div className={styles.two}>
                    <label className={styles.field}>
                      <span className={styles.label}>Nome do espaço</span>
                      <input className={styles.input} name="name" required maxLength={80} defaultValue={r.name} />
                    </label>
                    <label className={styles.field}>
                      <span className={styles.label}>Capacidade (pessoas)</span>
                      <input className={styles.input} name="capacity" type="number" min={1} max={100000}
                             inputMode="numeric" defaultValue={r.capacity ?? ''} required />
                    </label>
                  </div>
                  {r.capacity ? null : (
                    <p className={styles.hint} style={{ marginTop: -6, marginBottom: 10 }}>
                      Indique a capacidade — sem ela este espaço não aparece em procuras por número de pessoas.
                    </p>
                  )}
                  <AmenityChecks amenities={amenities} checked={r.amenity_ids} />
                  <button className={`${styles.btn} ${styles.go}`} type="submit">Guardar espaço</button>
                </form>
                {resources.length > 1 ? (
                  <form action={doRemoveResource} style={{ marginTop: 8 }}>
                    <input type="hidden" name="providerId" value={provider.id} />
                    <input type="hidden" name="resourceId" value={r.id} />
                    <button className={`${styles.btn} ${styles.no}`} type="submit">Retirar espaço</button>
                  </form>
                ) : null}
              </div>
            ))}
          </div>
        </div>
        <div className={styles.card}>
          <h2>Adicionar espaço</h2>
          <form action={doAddResource}>
            <input type="hidden" name="providerId" value={provider.id} />
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Nome do espaço</span>
                <input className={styles.input} name="name" required maxLength={80}
                       placeholder="Jardim" />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Capacidade (pessoas)</span>
                <input className={styles.input} name="capacity" type="number" min={1} max={100000} required />
              </label>
            </div>
            <AmenityChecks amenities={amenities} checked={[]} />
            <button className={`${styles.submit} ${styles.ghost}`} type="submit">
              Adicionar espaço
            </button>
          </form>
        </div>
      </div>
    </>
  )
}

/** What a space has (0043). Clients filter on these, so only what is true
 *  of this space: a jardim and a salão usually differ. */
function AmenityChecks({ amenities, checked }: { amenities: Amenity[]; checked: string[] }) {
  if (amenities.length === 0) return null
  return (
    <fieldset className={styles.amenities}>
      <legend className={styles.label}>O que este espaço tem</legend>
      {amenities.map((a) => (
        <label key={a.id} className={styles.amenity}>
          <input type="checkbox" name="amenity" value={a.id} defaultChecked={checked.includes(a.id)} />
          <span>{a.name}</span>
        </label>
      ))}
    </fieldset>
  )
}
