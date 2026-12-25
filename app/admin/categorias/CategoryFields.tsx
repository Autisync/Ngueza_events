import { CategoryIcon, ICON_CHOICES } from '@/app/CategoryIcon'
import type { CategoryNode, OfferingDefaultValues } from '@/lib/taxonomy'
import type { PriceUnit } from '@/lib/price-units'
import { DEFAULT_PLACE_OPTIONS } from '@/lib/category-labels'
import { durationLabel } from '@/lib/schedule-input'
import styles from '../admin.module.css'

/** The tree in depth-first order, roots by sort order, each with its depth. */
export function ordered(nodes: CategoryNode[]): Array<{ node: CategoryNode; depth: number }> {
  const byParent = new Map<string | null, CategoryNode[]>()
  for (const n of nodes) {
    const list = byParent.get(n.parentId) ?? []
    list.push(n)
    byParent.set(n.parentId, list)
  }
  const out: Array<{ node: CategoryNode; depth: number }> = []
  const walk = (parentId: string | null, depth: number) => {
    for (const n of byParent.get(parentId) ?? []) {
      out.push({ node: n, depth })
      walk(n.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

/** Parent options, indented by depth, so a deeper tree still reads as one. */
export function ParentOptions({ nodes, exclude = [] }: { nodes: CategoryNode[]; exclude?: string[] }) {
  return (
    <>
      {ordered(nodes).filter(({ node }) => !exclude.includes(node.id)).map(({ node, depth }) => (
        <option key={node.id} value={node.id}>
          {' '.repeat(depth)}{node.name}{node.isActive ? '' : ' (inactiva)'}
        </option>
      ))}
    </>
  )
}

/**
 * Icon and "may be picked" fields, shared by the create and edit forms.
 * The icon select names each drawing; the current one is shown beside it.
 * Empty inherits the parent's icon (category_paths.resolved_icon).
 */
export function IconAndAssignable({ icon, isAssignable }: { icon: string | null; isAssignable: boolean }) {
  return (
    <div className={styles.two}>
      <label className={styles.field}>
        <span className={styles.label}>Ícone</span>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span style={{ color: 'var(--azul-600)', flex: 'none' }}><CategoryIcon icon={icon} size={28} /></span>
          <select className={styles.select} name="icon" defaultValue={icon ?? ''}>
            <option value="">Herdar da categoria-mãe</option>
            {ICON_CHOICES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
        </span>
      </label>
      <label className={styles.field} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
        <input type="checkbox" name="isAssignable" defaultChecked={isAssignable} style={{ marginTop: 4 }} />
        <span>
          <span className={styles.label}>Os parceiros podem escolher esta categoria</span>
          <span className={styles.meta} style={{ display: 'block' }}>
            Desmarque numa categoria que só agrupa outras (como «Eventos»). Uma categoria de topo passa a
            agrupar automaticamente quando lhe junta a primeira subcategoria.
          </span>
        </span>
      </label>
    </div>
  )
}

/**
 * What a new offering in this category starts with (slice 59d, 0080). Each
 * empty field inherits from the categoria-mãe; `inherited` says what that
 * gives today, so an administrator sees the effect of leaving it empty.
 */
export function OfferingDefaultsFields({
  own, inherited, units,
}: { own: OfferingDefaultValues; inherited: OfferingDefaultValues | null; units: PriceUnit[] }) {
  const unitLabel = (slug: string | null) => units.find((u) => u.slug === slug)?.label ?? slug
  const from = (value: string | null) => (value ? `Herdar (${value})` : 'Herdar da categoria-mãe')
  return (
    <fieldset className={styles.field} style={{ border: 0, padding: 0, margin: '0 0 12px' }}>
      <legend className={styles.label}>Novos serviços nesta categoria começam com</legend>
      <span className={styles.meta} style={{ display: 'block', marginBottom: 10 }}>
        O parceiro vê estes valores já preenchidos em «Adicionar serviço» e muda o que for diferente.
        Vazio herda da categoria-mãe.
      </span>
      <div className={styles.two}>
        <label className={styles.field}>
          <span className={styles.label}>Local do serviço</span>
          <select className={styles.select} name="defaultServicePlace" defaultValue={own.servicePlace ?? ''}>
            <option value="">{from(DEFAULT_PLACE_OPTIONS.find((o) => o.value === inherited?.servicePlace)?.label ?? null)}</option>
            {DEFAULT_PLACE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Duração (minutos)</span>
          <input className={styles.input} name="defaultDurationMinutes" type="number" min={5} max={720} step={5}
                 inputMode="numeric" defaultValue={own.durationMinutes ?? ''}
                 placeholder={inherited?.durationMinutes ? `Herdar (${durationLabel(inherited.durationMinutes)})` : 'Sem duração'} />
        </label>
      </div>
      <label className={styles.field}>
        <span className={styles.label}>Unidade do preço</span>
        <select className={styles.select} name="defaultPriceUnit" defaultValue={own.priceUnit ?? ''}>
          <option value="">{from(inherited?.priceUnit ? unitLabel(inherited.priceUnit) : null)}</option>
          {units.map((u) => (
            <option key={u.slug} value={u.slug}>Por {u.label}{u.isActive ? '' : ' (inactiva)'}</option>
          ))}
        </select>
      </label>
    </fieldset>
  )
}
