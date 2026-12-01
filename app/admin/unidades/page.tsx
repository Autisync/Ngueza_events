import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { listPriceUnits } from '@/lib/price-units'
import { doCreatePriceUnit, doTogglePriceUnit, doUpdatePriceUnit } from '../price-unit-actions'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Unidades de preço', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  slug: 'O identificador só pode ter letras minúsculas, números e hífens.',
  label: 'Indique o nome da unidade, até 40 caracteres.',
  plural: 'Indique o plural, até 40 caracteres.',
  slug_taken: 'Já existe uma unidade com este identificador.',
  dados: 'Verifique os dados introduzidos.',
}

/**
 * Price units (0050, slice 53): what a price is per. The service form
 * offers the active ones; profiles and search read the label from here.
 * Retiring one takes it out of the form only: services priced in it keep it.
 */
export default async function Unidades({
  searchParams,
}: { searchParams: Promise<{ erro?: string; guardado?: string }> }) {
  const profile = await adminProfile()
  const [counts, units, flags] = await Promise.all([
    queueCounts(profile.id), listPriceUnits(profile.id), searchParams,
  ])

  return (
    <main>
      <Chrome title="Unidades de preço" active="unidades" counts={counts} />
      <div className={styles.wrap}>
        {flags.guardado ? <p className={styles.alert}>Guardado.</p> : null}
        {flags.erro ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            {ERRORS[flags.erro] ?? ERRORS.dados}
          </p>
        ) : null}

        <div className={styles.card}>
          <h2>Unidades de preço</h2>
          <p className={styles.note}>
            O que um preço cobre: «180 000 Kz por evento», «5 000 Kz por m²». Os fornecedores escolhem
            entre as activas. Retirar uma unidade tira-a do formulário; os serviços que já a usam
            continuam a mostrá-la.
          </p>
          {units.map((u) => (
            <div key={u.slug} className={styles.item} style={{ display: 'grid', gap: 10 }}>
              <form action={doUpdatePriceUnit} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'end' }}>
                <input type="hidden" name="slug" value={u.slug} />
                <label className={styles.field} style={{ flex: '1 1 140px', margin: 0 }}>
                  <span className={styles.label}>Singular</span>
                  <input className={styles.input} name="label" required maxLength={40} defaultValue={u.label} />
                </label>
                <label className={styles.field} style={{ flex: '1 1 140px', margin: 0 }}>
                  <span className={styles.label}>Plural</span>
                  <input className={styles.input} name="plural" required maxLength={40} defaultValue={u.plural} />
                </label>
                <label className={styles.field} style={{ flex: '0 0 90px', margin: 0 }}>
                  <span className={styles.label}>Ordem</span>
                  <input className={styles.input} name="sortOrder" type="number" min={0} max={10000} defaultValue={u.sortOrder} />
                </label>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '0 0 12px' }}>
                  <input type="checkbox" name="countsPeople" defaultChecked={u.countsPeople} />
                  <span className={styles.meta}>Por pessoa</span>
                </label>
                <button className={styles.submit} type="submit" style={{ margin: 0 }}>Guardar</button>
              </form>
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <span className={`${styles.pill} ${u.isActive ? styles.ok : styles.off}`}>
                  {u.isActive ? 'Activa' : 'Retirada'}
                </span>
                <span className={styles.meta}>
                  {u.slug} · por {u.label} · {u.services} {u.services === 1 ? 'serviço' : 'serviços'}
                </span>
                <form action={doTogglePriceUnit}>
                  <input type="hidden" name="slug" value={u.slug} />
                  <input type="hidden" name="active" value={u.isActive ? 'false' : 'true'} />
                  <button className={styles.inline} type="submit"
                          style={{ fontWeight: 700, background: 'none', border: 0, cursor: 'pointer', padding: 0 }}>
                    {u.isActive ? 'Retirar' : 'Activar'}
                  </button>
                </form>
              </span>
            </div>
          ))}
        </div>

        <div className={styles.card}>
          <h2>Nova unidade</h2>
          <form action={doCreatePriceUnit}>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Singular</span>
                <input className={styles.input} name="label" required maxLength={40} placeholder="sessão" />
                <span className={styles.meta}>Lê-se depois de «por»: «por sessão».</span>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Plural</span>
                <input className={styles.input} name="plural" required maxLength={40} placeholder="sessões" />
              </label>
            </div>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Identificador</span>
                <input className={styles.input} name="slug" required maxLength={40}
                       pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="sessao" />
                <span className={styles.meta}>Fica guardado nos serviços; não muda depois de criado.</span>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Ordem <span className={styles.meta}>(menor aparece primeiro)</span></span>
                <input className={styles.input} name="sortOrder" type="number" min={0} max={10000} defaultValue={200} />
              </label>
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '0 0 14px' }}>
              <input type="checkbox" name="countsPeople" />
              <span>O preço é por pessoa (o planeador multiplica pelos convidados)</span>
            </label>
            <button className={styles.submit} type="submit">Criar unidade</button>
          </form>
        </div>
      </div>
    </main>
  )
}
