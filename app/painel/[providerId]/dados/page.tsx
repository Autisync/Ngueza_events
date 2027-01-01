import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { formOptions, ownedProvider } from '@/lib/painel'
import { CategoryOptions } from '@/app/CategoryOptions'
import { doUpdateBusiness } from '../../actions'
import { PageHead } from '@/app/dash/parts'
import styles from '../../painel.module.css'
import { Flash } from '../Flash'

export const metadata: Metadata = { title: 'Dados do negócio', robots: { index: false } }
export const dynamic = 'force-dynamic'

/** Name, zone, address and contacts (its own page since slice 92). */
export default async function Dados({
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

  const [{ categories, locations }, flags] = await Promise.all([formOptions(), searchParams])

  return (
    <>
      <PageHead title="Dados do negócio" sub="O que aparece na sua página, e como os clientes o contactam." />
      <Flash flags={flags} />
      <div className={styles.wrap}>
        <div className={styles.card}>
          <form action={doUpdateBusiness}>
            <input type="hidden" name="providerId" value={provider.id} />
            <label className={styles.field}>
              <span className={styles.label}>Nome</span>
              <input className={styles.input} name="name" required minLength={3} maxLength={120}
                     defaultValue={provider.name} />
            </label>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Categoria</span>
                <select className={styles.select} name="categoryId" defaultValue={provider.categoryId}>
                  {/* A retired category stays selected, so saving the
                      phone number does not quietly move the listing. */}
                  <CategoryOptions options={categories}
                                   current={{ id: provider.categoryId, name: 'Manter a categoria actual' }} />
                </select>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Município</span>
                <select className={styles.select} name="locationId" defaultValue={provider.locationId}>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </label>
            </div>
            <label className={styles.field}>
              <span className={styles.label}>Descrição</span>
              <textarea className={styles.area} name="description" maxLength={2000}
                        defaultValue={provider.description ?? ''} />
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Morada</span>
              <input className={styles.input} name="addressLine" maxLength={200}
                     defaultValue={provider.addressLine ?? ''} />
            </label>
            <fieldset className={styles.amenities}>
              <legend className={styles.label}>Quem vê a morada</legend>
              {VISIBILITY.map((v) => (
                <label key={v.value} className={styles.amenity}>
                  <input type="radio" name="addressVisibility" value={v.value}
                         defaultChecked={provider.addressVisibility === v.value} />
                  <span>{v.label}</span>
                </label>
              ))}
            </fieldset>
            <AreaChecks locations={locations} own={provider.locationId} checked={provider.serviceAreaIds} />
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Telefone</span>
                <input className={styles.input} name="phone" type="tel" maxLength={40}
                       defaultValue={provider.phone ?? ''} />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>WhatsApp</span>
                <input className={styles.input} name="whatsapp" type="tel" maxLength={40}
                       defaultValue={provider.whatsapp ?? ''} />
              </label>
            </div>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Site</span>
                <input className={styles.input} name="website" type="url" maxLength={200}
                       defaultValue={provider.website ?? ''} />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Anos de actividade</span>
                <input className={styles.input} name="yearsActiveDeclared" type="number"
                       min={0} max={120} defaultValue={provider.yearsActiveDeclared ?? ''} />
              </label>
            </div>
            <button className={styles.submit} type="submit">Guardar</button>
          </form>
        </div>
      </div>
    </>
  )
}

/** Who sees the street (0051). */
const VISIBILITY = [
  { value: 'public', label: 'Todos: é um espaço aberto ao público' },
  { value: 'after_booking', label: 'Só o cliente, depois de eu aceitar a reserva' },
  { value: 'area_only', label: 'Ninguém: mostrar só a zona onde atendo' },
] as const

/**
 * Where the supplier also works, besides its own município (0051). Search
 * and quote requests in these zones find them. Grouped by província, no
 * JavaScript.
 */
function AreaChecks({ locations, own, checked }: {
  locations: { id: string; name: string; province: string | null }[]
  own: string
  checked: string[]
}) {
  const provinces = [...new Set(locations.map((l) => l.province ?? ''))]
  return (
    <>
      {provinces.map((province) => (
        <fieldset key={province} className={styles.amenities}>
          <legend className={styles.label}>
            Onde também atende{province ? ` · ${province}` : ''}
          </legend>
          {locations.filter((l) => (l.province ?? '') === province && l.id !== own).map((l) => (
            <label key={l.id} className={styles.amenity}>
              <input type="checkbox" name="serviceArea" value={l.id} defaultChecked={checked.includes(l.id)} />
              <span>{l.name}</span>
            </label>
          ))}
        </fieldset>
      ))}
    </>
  )
}
