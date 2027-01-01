import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { categoryTree, verticalReadiness } from '@/lib/taxonomy'
import { readinessWarnings } from '@/lib/category-labels'
import { priceUnits } from '@/lib/price-units'
import { CategoryIcon } from '@/app/icons'
import { doCreateCategory, doToggleVertical } from '../taxonomy-actions'
import { Chrome } from '../Chrome'
import { IconAndAssignable, OfferingDefaultsFields, ParentOptions, ordered } from './CategoryFields'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Categorias', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  slug: 'O identificador só pode ter letras minúsculas, números e hífens.',
  name: 'O nome precisa de pelo menos 2 caracteres.',
  icon: 'Escolha um ícone da lista.',
  slug_taken: 'Já existe uma categoria com este identificador.',
  cycle: 'Não é possível colocar uma categoria dentro dela própria.',
  not_root: 'Só uma vertical (categoria de topo) se abre ou fecha inteira.',
  not_found: 'Essa categoria já não existe.',
  defaultDurationMinutes: 'A duração vai de 5 a 720 minutos, de 5 em 5.',
  defaultServicePlace: 'Escolha um local da lista.',
  defaultPriceUnit: 'Escolha uma unidade da lista.',
  unit: 'Essa unidade já não existe. Escolha outra da lista.',
  dados: 'Verifique os dados introduzidos.',
}

const TYPE_LABEL: Record<string, string> = {
  venue: 'Espaço (data exclusiva)', service: 'Serviço', either: 'Ambos',
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * The tree, one card per vertical (slice 52). A vertical is a root; it
 * opens or closes as a whole here, and its leaves one by one on their own
 * page. Angola's tree is dozens of rows, not thousands, so a plain nested
 * list beats a client-side tree widget.
 */
export default async function Categorias({
  searchParams,
}: { searchParams: Promise<{ erro?: string; guardado?: string; n?: string }> }) {
  const profile = await adminProfile()
  const [counts, tree, flags, readiness, units] = await Promise.all([
    queueCounts(profile.id), categoryTree(profile.id), searchParams, verticalReadiness(profile.id), priceUnits(),
  ])
  const rows = ordered(tree)
  const roots = rows.filter((r) => r.depth === 0).map((r) => r.node)
  const below = (rootId: string) => {
    const start = rows.findIndex((r) => r.node.id === rootId)
    const out: typeof rows = []
    for (let i = start + 1; i < rows.length && rows[i]!.depth > 0; i++) out.push(rows[i]!)
    return out
  }
  const inUse = Number(flags.n)

  return (
    <main>
      <Chrome title="Categorias" active="categorias" counts={counts} />
      <div className={styles.wrap}>
        {flags.guardado ? <p className={styles.alert}>Guardado.</p> : null}
        {flags.erro ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            {flags.erro === 'in_use' && Number.isFinite(inUse)
              ? `Esta vertical tem ${plural(inUse, 'parceiro ou pedido aberto', 'parceiros ou pedidos abertos')}. ` +
                'Fechá-la escondia esses perfis da pesquisa. Mude-os de categoria primeiro.'
              : ERRORS[flags.erro] ?? ERRORS.dados}
          </p>
        ) : null}

        <div className={styles.card}>
          <h2>Verticais</h2>
          <p className={styles.note}>
            Cada vertical abre-se inteira: a categoria de topo e todas as que estão por baixo. Enquanto
            está fechada, nenhum visitante ou parceiro a vê. Os avisos não impedem de abrir.
          </p>

          {roots.map((root) => {
            const children = below(root.id)
            // Slice 59d, D10: what opening it would still lack. Never a block.
            const warnings = readinessWarnings(readiness.get(root.id))
            return (
              // The same name on each: the browser keeps one open at a time (slice 92).
              <details key={root.id} id={`vertical-${root.id}`} name="vertical" className={`${styles.fold} ${styles.big}`}>
                <summary>
                  <span className={styles.vertical}>
                    <CategoryIcon icon={root.icon} slug={root.slug} size={28} />
                    <span>
                      <strong>{root.name}</strong>
                      <span className={styles.meta}>
                        {plural(children.length, 'categoria', 'categorias')} · {plural(root.providerCount, 'parceiro', 'parceiros')}
                        {warnings.length ? <> · <span className={styles.warnText}>{plural(warnings.length, 'aviso', 'avisos')}</span></> : null}
                      </span>
                    </span>
                  </span>
                  <span className={`${styles.pill} ${root.isActive ? styles.ok : styles.off}`}>
                    {root.isActive ? 'Aberta' : 'Fechada'}
                  </span>
                </summary>
                <div className={styles.foldBody}>
                  {warnings.length ? (
                    <ul className={styles.warnList} aria-label={`Avisos antes de abrir ${root.name}`}>
                      {warnings.map((w) => <li key={w}>{w}</li>)}
                    </ul>
                  ) : (
                    <p className={styles.note}>{root.isActive ? 'Sem avisos.' : 'Pronta a abrir: sem avisos.'}</p>
                  )}
                  <div className={styles.actions}>
                    <form action={doToggleVertical}>
                      <input type="hidden" name="id" value={root.id} />
                      <input type="hidden" name="active" value={root.isActive ? 'false' : 'true'} />
                      <button className={`${styles.btn} ${root.isActive ? styles.no : styles.go}`} type="submit">
                        {root.isActive ? 'Fechar vertical' : 'Abrir vertical'}
                      </button>
                    </form>
                    <a className={styles.inline} href={`/admin/categorias/${root.id}`} style={{ fontWeight: 700 }} aria-label={`Editar ${root.name}`}>Editar</a>
                  </div>

                  {children.length ? (
                    <table className={styles.table} style={{ marginTop: 18 }}>
                      <thead>
                        <tr><th scope="col">Categoria</th><th scope="col">Tipo de parceiro</th><th scope="col" className={styles.num}>Parceiros</th><th scope="col">Também em</th><th scope="col">Estado</th></tr>
                      </thead>
                      <tbody>
                        {children.map(({ node, depth }) => (
                          <tr key={node.id}>
                            <td style={{ paddingLeft: (depth - 1) * 20 }}><a href={`/admin/categorias/${node.id}`}>{node.name}</a>{node.isAssignable ? '' : ' (só agrupa)'}</td>
                            <td>{TYPE_LABEL[node.defaultSupplierType]}</td>
                            <td className={styles.num} data-nome="Parceiros">{node.providerCount}</td>
                            <td data-nome="Também em">{node.alsoUnder.length ? node.alsoUnder.map((u) => u.name).join(', ') : null}</td>
                            <td>{node.isActive ? 'Activa' : 'Inactiva'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}
                </div>
              </details>
            )
          })}
        </div>

        <div className={styles.card}>
          <h2>Criar categoria</h2>
          <form action={doCreateCategory}>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Nome</span>
                <input className={styles.input} name="name" required minLength={2} maxLength={80}
                       placeholder="Fotografia" />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Identificador (slug)</span>
                <input className={styles.input} name="slug" required minLength={2} maxLength={60}
                       pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="fotografia" />
              </label>
            </div>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Categoria-mãe</span>
                <select className={styles.select} name="parentId" defaultValue="">
                  <option value="">Nenhuma — nova vertical</option>
                  <ParentOptions nodes={tree} />
                </select>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Tipo de parceiro</span>
                <select className={styles.select} name="defaultSupplierType" defaultValue="service">
                  <option value="venue">Espaço — reserva a data inteira</option>
                  <option value="service">Serviço — pode atender vários no mesmo dia</option>
                  <option value="either">Ambos (o parceiro escolhe)</option>
                </select>
              </label>
            </div>
            <IconAndAssignable icon={null} isAssignable />
            <OfferingDefaultsFields own={{ servicePlace: null, durationMinutes: null, priceUnit: null }}
                                    inherited={null} units={units} />
            <label className={styles.field}>
              <span className={styles.label}>Descrição <span className={styles.meta}>(opcional)</span></span>
              <input className={styles.input} name="description" maxLength={500} />
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Ordem <span className={styles.meta}>(opcional, menor aparece primeiro)</span></span>
              <input className={styles.input} name="sortOrder" type="number" min={0} defaultValue={0} />
            </label>
            <p className={styles.note}>
              Uma categoria nova numa vertical fechada fica fechada com ela. Numa vertical aberta aparece
              logo a quem regista um negócio.
            </p>
            <button className={styles.submit} type="submit">Criar categoria</button>
          </form>
        </div>
      </div>
    </main>
  )
}
