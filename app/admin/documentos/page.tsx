import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { categoryTree, type CategoryNode } from '@/lib/taxonomy'
import {
  listKinds, listRequirements, previewRequirement, requirementInput, ruleSummary,
  type Requirement, type RequirementPreview,
} from '@/lib/document-requirements'
import { firstParam } from '@/lib/safe'
import {
  doAddRequirement, doApplyRule, doCreateKind, doRemoveRequirement, doToggleKind, doUpdateKind,
} from '../document-actions'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Documentos', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  dados: 'Verifique os dados introduzidos.',
  pedido_repetido: 'Esse documento já é pedido a esses parceiros.',
  slug: 'O identificador só pode ter letras minúsculas, números e «_».',
  name: 'O nome precisa de 2 a 80 caracteres.',
  hint: 'A explicação tem no máximo 300 caracteres.',
  slug_taken: 'Já existe um tipo de documento com este identificador.',
  confirmar: 'Para aplicar a regra, marque a confirmação.',
}
const SAVED: Record<string, string> = {
  pedido: 'Documento pedido. Quem não o tiver aceite deixa de mostrar «Verificado» até o enviar.',
  removido: 'Deixou de ser pedido.',
  tipo: 'Guardado.',
}

const TYPE_LABEL = { venue: 'espaços', service: 'serviços' } as const

/** Who a requirement reaches, in words. */
function scope(r: Pick<Requirement, 'supplierType' | 'categoryName'>): string {
  const who = r.supplierType ? `Só ${TYPE_LABEL[r.supplierType]}` : 'Todos os parceiros'
  return r.categoryName ? `${who} em ${r.categoryName} (e subcategorias)` : who
}

const parceiros = (n: number) => `${n} ${n === 1 ? 'parceiro' : 'parceiros'}`

/** Categories depth first, each indented under its parent, retired ones
 *  included: a requirement may be set up before a trade opens. */
function flatten(nodes: CategoryNode[]): Array<{ id: string; label: string }> {
  const children = new Map<string | null, CategoryNode[]>()
  for (const n of nodes) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n])
  const out: Array<{ id: string; label: string }> = []
  const walk = (parent: string | null, depth: number) => {
    for (const n of children.get(parent) ?? []) {
      out.push({ id: n.id, label: `${'  '.repeat(depth)}${n.name}${n.isActive ? '' : ' (fechada)'}` })
      walk(n.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

/**
 * Which papers a parceiro must have accepted before it shows «Verificado»
 * (slice 54a, 0068). The database works out each parceiro's list from
 * these rows and keeps the badge true; this page only edits the rows.
 */
export default async function Documentos({
  searchParams,
}: { searchParams: Promise<{
  erro?: string; guardado?: string; aplicada?: string
  // The first step of asking for a paper (a GET form): what would be asked
  // of whom, before anything is saved.
  pedir?: string; tipo?: string; categoria?: string
}> }) {
  const profile = await adminProfile()
  const [counts, requirements, kinds, summary, tree, flags] = await Promise.all([
    queueCounts(profile.id), listRequirements(profile.id), listKinds(profile.id),
    ruleSummary(profile.id), categoryTree(profile.id), searchParams,
  ])
  const categories = flatten(tree)
  const activeKinds = kinds.filter((k) => k.isActive)

  // Asking for a paper takes the badge from whoever it reaches without it,
  // so the page shows how many before it is saved.
  const asked = flags.pedir === undefined ? null : requirementInput.safeParse({
    kind: firstParam(flags.pedir) ?? '',
    categoryId: firstParam(flags.categoria) ?? '',
    supplierType: firstParam(flags.tipo) ?? '',
  })
  const draft = asked?.success && activeKinds.some((k) => k.slug === asked.data.kind)
    && (asked.data.categoryId === null || tree.some((c) => c.id === asked.data.categoryId))
    ? asked.data : null
  const preview: RequirementPreview | null = draft ? await previewRequirement(profile.id, draft) : null

  return (
    <main>
      <Chrome title="Documentos" active="documentos" counts={counts} />
      <div className={styles.wrap}>
        {flags.guardado ? <p className={styles.alert}>{SAVED[flags.guardado] ?? 'Guardado.'}</p> : null}
        {flags.aplicada !== undefined ? (
          <p className={styles.alert}>
            Regra aplicada a {flags.aplicada} {flags.aplicada === '1' ? 'parceiro' : 'parceiros'}.
          </p>
        ) : null}
        {asked && !draft ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            {ERRORS.dados}
          </p>
        ) : null}
        {flags.erro ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            {ERRORS[flags.erro] ?? ERRORS.dados}
          </p>
        ) : null}

        <div className={styles.card} id="regra">
          <h2>«Verificado»</h2>
          <p className={styles.note}>
            Um parceiro mostra «Verificado» quando está verificado e tem aceites, dentro da validade, todos
            os documentos pedidos abaixo para o seu tipo e as suas categorias. Quem fica sem um documento
            continua visível no site, mas sem o selo, até o enviar e ser aceite.
          </p>
          <div className={styles.row}><span>Verificados antes desta regra, com documentos em falta (mantêm o selo)</span>
            <span><a href="/admin/fornecedores?estado=tolerancia">{summary.grace}</a></span></div>
          <div className={styles.row}><span>Verificados sem o selo por falta de documentos</span>
            <span><a href="/admin/fornecedores?estado=sem_selo">{summary.withoutBadge}</a></span></div>
          <div className={styles.row}><span>Em análise com documentos por aceitar</span>
            <span><a href="/admin/fornecedores?estado=pending">{summary.pendingIncomplete}</a></span></div>
          {summary.grace > 0 ? (
            <details className={styles.confirm} style={{ marginTop: 14 }}>
              <summary>Aplicar a regra a quem foi verificado antes…</summary>
              <form action={doApplyRule}>
                <p className={styles.note}>
                  {summary.grace === 1 ? 'O parceiro verificado' : `Os ${summary.grace} parceiros verificados`} antes
                  desta regra a quem falta um documento {summary.grace === 1 ? 'deixa' : 'deixam'} de mostrar
                  «Verificado» de imediato. Continuam visíveis no site e recuperam o selo quando os documentos
                  em falta forem aceites. Avise-os antes, se puder.
                </p>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                  <input type="checkbox" name="confirm" value="sim" required />
                  <span>Compreendo; retirar o selo a quem não tem os documentos.</span>
                </label>
                <button className={`${styles.btn} ${styles.no}`} type="submit">Aplicar a regra</button>
              </form>
            </details>
          ) : null}
        </div>

        <div className={styles.card} id="pedidos">
          <h2>Documentos pedidos</h2>
          <p className={styles.note}>
            Uma categoria inclui as que estão debaixo dela. A lista de cada parceiro junta os pedidos a
            todos, os do seu tipo e os de cada categoria em que está (a sua e as dos seus serviços).
          </p>
          {requirements.length === 0 ? (
            <p className={styles.empty}>Nenhum documento é pedido: ninguém mostra «Verificado».</p>
          ) : requirements.map((r) => (
            <div key={r.id} className={styles.item}
                 style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
              <span>
                <strong>{r.kindName}</strong>
                <span className={styles.meta}>
                  {scope(r)} · {r.reach} {r.reach === 1 ? 'parceiro' : 'parceiros'}
                  {r.kindActive ? '' : ' · tipo retirado, não conta'}
                </span>
              </span>
              <details className={styles.confirm} style={{ margin: 0 }}>
                <summary>Deixar de pedir…</summary>
                <form action={doRemoveRequirement}>
                  <input type="hidden" name="id" value={r.id} />
                  <p className={styles.note} style={{ marginBottom: 8 }}>
                    Quem só não tinha este documento passa a mostrar «Verificado».
                  </p>
                  <button className={`${styles.btn} ${styles.no}`} type="submit">Confirmar</button>
                </form>
              </details>
            </div>
          ))}

          {draft && preview ? (
            <div className={styles.confirmBox} id="confirmar-pedido" style={{ marginTop: 18 }}>
              <h3 style={{ fontSize: '0.95rem', margin: '0 0 10px' }}>
                Pedir {activeKinds.find((k) => k.slug === draft.kind)!.name}?
              </h3>
              <p>
                {scope({
                  supplierType: draft.supplierType,
                  categoryName: tree.find((c) => c.id === draft.categoryId)?.name ?? null,
                })}: abrange {parceiros(preview.reach)}.{' '}
                {preview.reach === 0
                  ? 'Ninguém perde «Verificado».'
                  : preview.losing === 0
                  ? 'Nenhum perde «Verificado»: quem o mostra já tem este documento aceite.'
                  : preview.losing === 1
                    ? '1 parceiro deixa de mostrar «Verificado» de imediato, até o enviar e ser aceite (continua visível no site). Avise-o antes, se puder.'
                    : `${preview.losing} parceiros deixam de mostrar «Verificado» de imediato, até o enviarem e ser aceite (continuam visíveis no site). Avise-os antes, se puder.`}
              </p>
              <form action={doAddRequirement} style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
                <input type="hidden" name="kind" value={draft.kind} />
                <input type="hidden" name="categoryId" value={draft.categoryId ?? ''} />
                <input type="hidden" name="supplierType" value={draft.supplierType ?? ''} />
                <button className={preview.losing > 0 ? `${styles.btn} ${styles.no}` : styles.submit} type="submit" style={{ margin: 0 }}>
                  Confirmar pedido
                </button>
                <a href="/admin/documentos#pedidos">Cancelar</a>
              </form>
            </div>
          ) : null}

          <form method="get" action="/admin/documentos#confirmar-pedido" style={{ marginTop: 18 }}>
            <h3 style={{ fontSize: '0.95rem', margin: '0 0 10px' }}>Pedir um documento</h3>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Documento</span>
                <select className={styles.select} name="pedir" required defaultValue={draft?.kind}>
                  {activeKinds.map((k) => <option key={k.slug} value={k.slug}>{k.name}</option>)}
                </select>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>A quem</span>
                <select className={styles.select} name="tipo" defaultValue={draft?.supplierType ?? ''}>
                  <option value="">Espaços e serviços</option>
                  <option value="venue">Só espaços</option>
                  <option value="service">Só serviços</option>
                </select>
              </label>
            </div>
            <label className={styles.field}>
              <span className={styles.label}>Categoria</span>
              <select className={styles.select} name="categoria" defaultValue={draft?.categoryId ?? ''}>
                <option value="">Todas as categorias</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
            <p className={styles.note}>
              Quem estiver abrangido e não tiver este documento aceite deixa de mostrar «Verificado» de imediato
              (continua visível no site). Antes de guardar, mostramos quantos parceiros abrange e quantos perdem o selo.
            </p>
            <button className={styles.submit} type="submit">Ver quem abrange</button>
          </form>
        </div>

        <div className={styles.card} id="tipos">
          <h2>Tipos de documento</h2>
          <p className={styles.note}>
            O que um parceiro pode enviar. A explicação aparece ao parceiro ao lado de cada documento em falta.
            Retirar um tipo tira-o do formulário de envio e de todos os pedidos; os ficheiros já enviados ficam.
          </p>
          {kinds.map((k) => (
            <div key={k.slug} className={styles.item} style={{ display: 'grid', gap: 10 }}>
              <form action={doUpdateKind} style={{ display: 'grid', gap: 10 }}>
                <input type="hidden" name="slug" value={k.slug} />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'end' }}>
                  <label className={styles.field} style={{ flex: '1 1 220px', margin: 0 }}>
                    <span className={styles.label}>Nome</span>
                    <input className={styles.input} name="name" required minLength={2} maxLength={80} defaultValue={k.name} />
                  </label>
                  <label className={styles.field} style={{ flex: '0 0 90px', margin: 0 }}>
                    <span className={styles.label}>Ordem</span>
                    <input className={styles.input} name="sortOrder" type="number" min={0} max={10000} defaultValue={k.sortOrder} />
                  </label>
                </div>
                <label className={styles.field} style={{ margin: 0 }}>
                  <span className={styles.label}>O que conta</span>
                  <input className={styles.input} name="hint" maxLength={300} defaultValue={k.hint ?? ''} />
                </label>
                <button className={styles.submit} type="submit" style={{ margin: 0, justifySelf: 'start' }}>Guardar</button>
              </form>
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <span className={`${styles.pill} ${k.isActive ? styles.ok : styles.off}`}>
                  {k.isActive ? 'Activo' : 'Retirado'}
                </span>
                <span className={styles.meta}>
                  {k.slug} · pedido em {k.requirements} {k.requirements === 1 ? 'regra' : 'regras'} · {k.documents} enviados
                </span>
                <form action={doToggleKind}>
                  <input type="hidden" name="slug" value={k.slug} />
                  <input type="hidden" name="active" value={k.isActive ? 'false' : 'true'} />
                  <button className={styles.inline} type="submit"
                          style={{ fontWeight: 700, background: 'none', border: 0, cursor: 'pointer', padding: 0 }}>
                    {k.isActive ? 'Retirar' : 'Reactivar'}
                  </button>
                </form>
              </span>
            </div>
          ))}

          <form action={doCreateKind} style={{ marginTop: 18 }}>
            <h3 style={{ fontSize: '0.95rem', margin: '0 0 10px' }}>Novo tipo de documento</h3>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Nome</span>
                <input className={styles.input} name="name" required minLength={2} maxLength={80}
                       placeholder="Certificado de registo criminal" />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Identificador</span>
                <input className={styles.input} name="slug" required maxLength={60}
                       pattern="[a-z0-9]+(_[a-z0-9]+)*" placeholder="registo_criminal" />
                <span className={styles.meta}>Não muda depois de criado.</span>
              </label>
            </div>
            <label className={styles.field}>
              <span className={styles.label}>O que conta <span className={styles.meta}>(opcional)</span></span>
              <input className={styles.input} name="hint" maxLength={300}
                     placeholder="Emitido há menos de 90 dias, em nome do responsável." />
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Ordem <span className={styles.meta}>(menor aparece primeiro)</span></span>
              <input className={styles.input} name="sortOrder" type="number" min={0} max={10000} defaultValue={60} />
            </label>
            <p className={styles.note}>Um tipo novo não é pedido a ninguém até o pedir acima.</p>
            <button className={styles.submit} type="submit">Criar tipo</button>
          </form>
        </div>
      </div>
    </main>
  )
}
