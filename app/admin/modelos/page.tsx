import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { allEventTypes, planningOptions, previewTemplate, NEED_KINDS, type EventType, type PreviewLine } from '@/lib/projects'
import { bpToPercent } from '@/lib/project-math'
import { formatMinor, parseMajor } from '@/lib/money'
import { Card, Grid, Pill, dash } from '@/app/dash/parts'
import { Chrome } from '../Chrome'
import { doSaveEventType, doSaveEventTypeNeed, doSaveQuestion } from '../project-type-actions'
import styles from '../admin.module.css'
import { CategoryOptions } from '@/app/CategoryOptions'

export const metadata: Metadata = { title: 'Modelos de projecto', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  dados: 'Verifique os dados: o nome precisa de pelo menos 2 letras.',
  necessidade: 'Verifique a necessidade: nome, parte do orçamento (0 a 100), semanas (0 a 104), quantidade.',
  pergunta: 'A pergunta precisa de 5 a 140 caracteres.',
  repetido: 'Já existe um modelo, uma necessidade ou uma pergunta com esse nome.',
  cheio: 'Este modelo já tem 40 necessidades activas, o máximo. Retire uma antes de acrescentar ou activar outra.',
  antes: 'O passo anterior tem de ser uma necessidade do mesmo modelo.',
  'pergunta-outra': 'A pergunta escolhida tem de ser deste modelo.',
  'grupo-necessidades': 'Um grupo junta modelos; não tem necessidades. Mova as necessidades para um modelo.',
  'grupo-projectos': 'Já há projectos feitos com este modelo, por isso não pode passar a grupo.',
  pai: 'Só um grupo pode ter modelos debaixo dele.',
  'grupo-raiz': 'Um grupo fica no topo: não pode estar dentro de outro grupo.',
  'data-fixa': 'A data fixa não existe. Escreva dia-mês, por exemplo 25-12.',
}

const KIND_LABEL: Record<string, string> = {
  book: 'Reservar na NGUEZA', order: 'Comprar', task: 'Tarefa', offline: 'Fora da NGUEZA',
}

type Params = Record<string, string | undefined>

/** "Pré-visualizar" (0056): what a client would get, from the same function
 *  reconcile uses. The form is a GET, so a preview writes nothing. */
async function preview(adminId: string, t: EventType, q: Params): Promise<PreviewLine[] | null> {
  if (q.ver !== t.id) return null
  const answers: Record<string, boolean> = {}
  for (const question of t.questions) {
    const v = q[`p_${question.id}`]
    if (v === 'sim' || v === 'nao') answers[question.id] = v === 'sim'
  }
  // The bounds a client's form has (1 to 100 000), so the preview is what a project gets.
  const peopleRaw = q.pessoas && /^\d{1,6}$/.test(q.pessoas) ? Number.parseInt(q.pessoas, 10) : null
  const people = peopleRaw !== null && peopleRaw >= 1 && peopleRaw <= 100_000 ? peopleRaw : null
  const date = q.data && /^\d{4}-\d{2}-\d{2}$/.test(q.data) ? q.data : null
  let budget: bigint | null = null
  try { budget = q.orcamento ? parseMajor(q.orcamento) : null } catch { budget = null }
  // A date that does not exist (2026-02-31) or a budget past bigint gives no
  // preview rather than an error page.
  try {
    return await previewTemplate(adminId, t.id, { answers, people, date, budgetMinor: budget })
  } catch {
    return []
  }
}

/**
 * Project templates (slice 50, grown in 57b): groups of templates for any
 * goal, each with its words for the date and the people, its Sim/Não
 * questions, and its needs, with a share of the budget, a lead time, a
 * kind, a quantity per person and an order. Rows, like categories.
 */
export default async function ModelosDeProjecto({
  searchParams,
}: { searchParams: Promise<Params> }) {
  const profile = await adminProfile()
  const [counts, types, { categories }, flags] = await Promise.all([
    queueCounts(profile.id), allEventTypes(profile.id), planningOptions(), searchParams,
  ])
  const groups = types.filter((t) => t.isGroup)
  const open = types.find((t) => t.id === flags.abrir) ?? null
  const lines = open ? await preview(profile.id, open, flags) : null

  return (
    <main>
      <Chrome title="Modelos de projecto" active="tipos" counts={counts} />
      <div className={styles.wrap}>
        {flags.guardado ? <p className={`${dash.alert} ${dash.alertOk}`} role="status">Guardado.</p> : null}
        {flags.erro ? <p className={dash.alert} role="alert">{ERRORS[flags.erro] ?? ERRORS.dados}</p> : null}

        <p className={dash.note} style={{ margin: '0 0 22px', maxWidth: '75ch' }}>
          Quem cria um projecto recebe as necessidades do modelo que escolheu, cada uma com a sua parte do
          orçamento e o seu prazo. As partes de cada modelo devem somar 100 %. Mudar um modelo não retira nada
          aos projectos já criados: só lhes junta o que for novo.
        </p>

        {/* One open at a time (slice 92): the page was 30 screens of forms. */}
        {open ? null : (
          <div className={styles.card}>
            <h2>Modelos</h2>
            <table className={styles.table}>
              <thead>
                <tr><th scope="col">Modelo</th><th scope="col">Grupo</th><th scope="col" className={styles.num}>Necessidades</th><th scope="col" className={styles.num}>Perguntas</th><th scope="col">Partes do orçamento</th><th scope="col">Estado</th></tr>
              </thead>
              <tbody>
                {[...groups.flatMap((g) => [g, ...types.filter((t) => t.parentId === g.id)]), ...types.filter((t) => !t.isGroup && !t.parentId)].map((t) => {
                  const active = t.needs.filter((n) => n.isActive)
                  const total = active.reduce((s, n) => s + n.budgetShareBp, 0)
                  return (
                    <tr key={t.id}>
                      <td><a href={`/admin/modelos?abrir=${t.id}`}>{t.name}</a></td>
                      <td>{t.isGroup ? 'É um grupo' : types.find((g) => g.id === t.parentId)?.name ?? null}</td>
                      <td className={styles.num} data-nome="Necessidades">{t.isGroup ? null : active.length}</td>
                      <td className={styles.num} data-nome="Perguntas">{t.isGroup ? null : t.questions.filter((q) => q.isActive).length}</td>
                      <td>{t.isGroup || total === 0 ? null : total === 10_000 ? 'Somam 100 %' : <span className={styles.warnText}>Somam {bpToPercent(total)} %, não 100 %</span>}</td>
                      <td>{t.isActive ? 'Activo' : 'Retirado'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {open ? [open].map((t) => {
          const total = t.needs.filter((n) => n.isActive).reduce((s, n) => s + n.budgetShareBp, 0)
          return (
            <Grid kind="one" key={t.id}>
              <Card id={`tipo-${t.id}`} action={{ href: '/admin/modelos', label: 'Fechar' }}
                    title={<>{t.name} {t.isGroup ? <Pill>Grupo</Pill> : null} {t.isActive ? null : <Pill>Retirado</Pill>}</>}>
                <details className={styles.fold} open={t.isGroup || undefined}>
                <summary>
                  <span><strong>Dados do modelo</strong><span className={styles.meta}>{[t.description, t.dateLabel, t.peopleLabel].filter(Boolean).join(' · ') || 'Nome, descrição e como chama a data'}</span></span>
                  <span className={styles.openWord} data-fechar="Fechar">Alterar</span>
                </summary>
                <form action={doSaveEventType} className={`${dash.rowForm} ${dash.rowFormWrap}`} style={{ borderTop: 0 }}>
                  <input type="hidden" name="id" value={t.id} />
                  <label className={`${dash.field} ${dash.wide}`}>
                    <span className={dash.label}>Nome</span>
                    <input className={dash.input} name="nome" defaultValue={t.name} maxLength={60} required />
                  </label>
                  <label className={`${dash.field} ${dash.wide}`}>
                    <span className={dash.label}>Descrição</span>
                    <input className={dash.input} name="descricao" defaultValue={t.description ?? ''} maxLength={200} />
                  </label>
                  {t.isGroup ? <input type="hidden" name="grupo" value="on" /> : (
                    <>
                      <label className={dash.field}>
                        <span className={dash.label}>Grupo</span>
                        <select className={dash.input} name="pai" defaultValue={t.parentId ?? ''}>
                          <option value="">Nenhum</option>
                          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                        </select>
                      </label>
                      <label className={dash.field}>
                        <span className={dash.label}>A data chama-se</span>
                        <input className={dash.input} name="rotuloData" defaultValue={t.dateLabel ?? ''} maxLength={40}
                               placeholder="vazio: sem data" />
                      </label>
                      <label className={dash.field}>
                        <span className={dash.label}>As pessoas chamam-se</span>
                        <input className={dash.input} name="rotuloPessoas" defaultValue={t.peopleLabel ?? ''} maxLength={40}
                               placeholder="vazio: não pergunta" />
                      </label>
                      <label className={dash.field}>
                        <span className={dash.label}>Data fixa (DD-MM)</span>
                        <input className={dash.input} name="dataFixa" maxLength={5} placeholder="25-12"
                               defaultValue={t.defaultDay && t.defaultMonth ? `${String(t.defaultDay).padStart(2, '0')}-${String(t.defaultMonth).padStart(2, '0')}` : ''} />
                      </label>
                      <label className={`${dash.field} ${dash.wide}`}>
                        <span className={dash.label}>Palavras para o encontrar</span>
                        <input className={dash.input} name="palavras" defaultValue={t.keywords ?? ''} maxLength={500} />
                      </label>
                      <label className={dash.check}><input type="checkbox" name="paraQuem" defaultChecked={t.asksForWhom} />Pergunta «para quem»</label>
                    </>
                  )}
                  <label className={dash.field}>
                    <span className={dash.label}>Ordem</span>
                    <input className={dash.input} name="ordem" inputMode="numeric" defaultValue={t.sortOrder} />
                  </label>
                  <label className={dash.check}><input type="checkbox" name="activo" defaultChecked={t.isActive} />Activo</label>
                  <button className={`${dash.btn} ${dash.btnGhost} ${dash.btnSm}`} type="submit">Guardar</button>
                </form>
                </details>

                {t.isGroup ? null : (
                  <>
                    <h3 className={styles.sub}>Perguntas (Sim/Não)</h3>
                    {[...t.questions, null].map((q) => (
                      <details className={styles.fold} key={q?.id ?? 'nova'}>
                      <summary>
                        <span><strong>{q ? q.prompt : 'Nova pergunta'}</strong>{q && !q.isActive ? <span className={styles.meta}>Retirada</span> : null}</span>
                        <span className={styles.openWord} data-fechar="Fechar">{q ? 'Alterar' : 'Acrescentar'}</span>
                      </summary>
                      <form action={doSaveQuestion} className={`${dash.rowForm} ${dash.rowFormWrap}`}>
                        {q ? <input type="hidden" name="id" value={q.id} /> : null}
                        <input type="hidden" name="tipo" value={t.id} />
                        <label className={`${dash.field} ${dash.wide}`}>
                          <span className={dash.label}>{q ? 'Pergunta' : 'Nova pergunta'}</span>
                          <input className={dash.input} name="pergunta" defaultValue={q?.prompt ?? ''} maxLength={140}
                                 required placeholder="Vai haver cerimónia religiosa?" />
                        </label>
                        <label className={dash.field}>
                          <span className={dash.label}>Ordem</span>
                          <input className={dash.input} name="ordem" inputMode="numeric" defaultValue={q?.sortOrder ?? ''} />
                        </label>
                        {q ? <label className={dash.check}><input type="checkbox" name="activo" defaultChecked={q.isActive} />Activa</label> : <span />}
                        <button className={`${dash.btn} ${q ? dash.btnGhost : dash.btnPrimary} ${dash.btnSm}`} type="submit">
                          {q ? 'Guardar' : 'Acrescentar'}
                        </button>
                      </form>
                      </details>
                    ))}

                    <h3 className={styles.sub}>
                      Necessidades{' '}
                      <span className={total === 10_000 || total === 0 ? dash.sumOk : dash.sumOff}>
                        · as partes somam {bpToPercent(total)} %{total === 10_000 || total === 0 ? '' : ' (deviam somar 100 %)'}
                      </span>
                    </h3>
                    {[...t.needs, null].map((n) => (
                      <details className={styles.fold} key={n?.id ?? 'nova'}>
                      <summary>
                        <span>
                          <strong>{n ? n.name : 'Nova necessidade'}</strong>
                          {n ? (
                            <span className={styles.meta}>
                              {[n.isActive ? null : 'Retirada', n.categoryName ?? KIND_LABEL[n.kind], n.budgetShareBp ? `${bpToPercent(n.budgetShareBp)} % do orçamento` : null,
                                n.weeksBefore ? `${n.weeksBefore} ${n.weeksBefore === 1 ? 'semana' : 'semanas'} antes` : null,
                                n.questionId ? 'só com uma resposta' : null, n.isOptional ? 'ideia' : null].filter(Boolean).join(' · ')}
                            </span>
                          ) : null}
                        </span>
                        <span className={styles.openWord} data-fechar="Fechar">{n ? 'Alterar' : 'Acrescentar'}</span>
                      </summary>
                      <form action={doSaveEventTypeNeed} className={`${dash.rowForm} ${dash.rowFormWrap}`}>
                        {n ? <input type="hidden" name="id" value={n.id} /> : null}
                        <input type="hidden" name="tipo" value={t.id} />
                        <label className={`${dash.field} ${dash.wide}`}>
                          <span className={dash.label}>{n ? 'Necessidade' : 'Nova necessidade'}</span>
                          <input className={dash.input} name="nome" defaultValue={n?.name ?? ''} maxLength={80} required
                                 placeholder="Por exemplo: Transporte" />
                        </label>
                        <label className={`${dash.field} ${dash.wide}`}>
                          <span className={dash.label}>Categoria na NGUEZA</span>
                          <select className={dash.input} name="categoria" defaultValue={n?.categoryId ?? ''}>
                            <option value="">Nenhuma</option>
                            <CategoryOptions options={categories}
                                             current={n?.categoryId ? { id: n.categoryId, name: n.categoryName ?? 'Manter a categoria actual' } : null} />
                          </select>
                        </label>
                        <label className={dash.field}>
                          <span className={dash.label}>Tipo</span>
                          <select className={dash.input} name="tipoNecessidade" defaultValue={n?.kind ?? 'book'}>
                            {NEED_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                          </select>
                        </label>
                        <label className={dash.field}>
                          <span className={dash.label}>Parte (%)</span>
                          <input className={dash.input} name="parte" inputMode="decimal" defaultValue={n ? bpToPercent(n.budgetShareBp) : ''} placeholder="5" />
                        </label>
                        <label className={dash.field}>
                          <span className={dash.label}>Semanas</span>
                          <input className={dash.input} name="semanas" inputMode="numeric" defaultValue={n?.weeksBefore ?? ''} placeholder="4" />
                        </label>
                        <label className={dash.field}>
                          <span className={dash.label}>Por mil pessoas</span>
                          <input className={dash.input} name="quantidade" inputMode="numeric" defaultValue={n?.qtyMilliPerPerson ?? ''}
                                 placeholder="1000 = 1 cada" />
                        </label>
                        <label className={dash.field}>
                          <span className={dash.label}>Só se</span>
                          <select className={dash.input} name="pergunta"
                                  defaultValue={n?.questionId ? `${n.questionId}:${n.whenAnswer ? 'sim' : 'nao'}` : ''}>
                            <option value="">Sempre</option>
                            {t.questions.map((q) => (
                              <optgroup key={q.id} label={q.prompt}>
                                <option value={`${q.id}:sim`}>Sim</option>
                                <option value={`${q.id}:nao`}>Não</option>
                              </optgroup>
                            ))}
                          </select>
                        </label>
                        <label className={dash.field}>
                          <span className={dash.label}>Depois de</span>
                          <select className={dash.input} name="antes" defaultValue={n?.predecessorId ?? ''}>
                            <option value="">—</option>
                            {t.needs.filter((o) => o.id !== n?.id).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                          </select>
                        </label>
                        <label className={`${dash.field} ${dash.wide}`}>
                          <span className={dash.label}>Dica</span>
                          <input className={dash.input} name="dica" defaultValue={n?.tip ?? ''} maxLength={280} />
                        </label>
                        <label className={dash.field}>
                          <span className={dash.label}>Ordem</span>
                          <input className={dash.input} name="ordem" inputMode="numeric" defaultValue={n?.sortOrder ?? ''} placeholder="500" />
                        </label>
                        <label className={dash.check}><input type="checkbox" name="opcional" defaultChecked={n?.isOptional ?? false} />Ideia (opcional)</label>
                        {n ? <label className={dash.check}><input type="checkbox" name="activo" defaultChecked={n.isActive} />Activa</label> : <span />}
                        <button className={`${dash.btn} ${n ? dash.btnGhost : dash.btnPrimary} ${dash.btnSm}`} type="submit">
                          {n ? 'Guardar' : 'Acrescentar'}
                        </button>
                      </form>
                      </details>
                    ))}

                    <h3 className={styles.sub}>Pré-visualizar</h3>
                    <form method="get" action={`/admin/modelos#tipo-${t.id}`} className={`${dash.rowForm} ${dash.rowFormWrap}`}>
                      <input type="hidden" name="abrir" value={t.id} />
                      <input type="hidden" name="ver" value={t.id} />
                      {t.questions.filter((q) => q.isActive).map((q) => (
                        <label className={dash.field} key={q.id}>
                          <span className={dash.label}>{q.prompt}</span>
                          <select className={dash.input} name={`p_${q.id}`} defaultValue={flags.ver === t.id ? flags[`p_${q.id}`] ?? '' : ''}>
                            <option value="">Sem resposta</option>
                            <option value="sim">Sim</option>
                            <option value="nao">Não</option>
                          </select>
                        </label>
                      ))}
                      <label className={dash.field}>
                        <span className={dash.label}>{t.peopleLabel ?? 'Pessoas'}</span>
                        <input className={dash.input} name="pessoas" inputMode="numeric" defaultValue={flags.ver === t.id ? flags.pessoas ?? '' : ''} />
                      </label>
                      <label className={dash.field}>
                        <span className={dash.label}>{t.dateLabel ?? 'Data'}</span>
                        <input className={dash.input} type="date" name="data" defaultValue={flags.ver === t.id ? flags.data ?? '' : ''} />
                      </label>
                      <label className={dash.field}>
                        <span className={dash.label}>Orçamento (Kz)</span>
                        <input className={dash.input} name="orcamento" inputMode="decimal" defaultValue={flags.ver === t.id ? flags.orcamento ?? '' : ''} />
                      </label>
                      <button className={`${dash.btn} ${dash.btnGhost} ${dash.btnSm}`} type="submit">Pré-visualizar</button>
                    </form>
                    {lines ? (
                      <ul className={dash.rows}>
                        {lines.map((l) => (
                          <li className={dash.row} key={l.needId}>
                            <span className={dash.rowMain}>
                              <span className={dash.rowTitle}>{l.name}{l.isOptional ? ' (ideia)' : ''}</span>
                              <span className={dash.note}>
                                {[KIND_LABEL[l.kind], l.quantity ? `× ${l.quantity}` : null,
                                  l.estimateMinor !== null ? formatMinor(l.estimateMinor, { compact: true }) : null,
                                  l.dueDate ? `até ${l.dueDate}` : null].filter(Boolean).join(' · ')}
                              </span>
                            </span>
                          </li>
                        ))}
                        {lines.length === 0 ? <li className={dash.row}>Nenhuma linha com estas respostas.</li> : null}
                      </ul>
                    ) : null}
                  </>
                )}
              </Card>
            </Grid>
          )
        }) : null}

        {open ? null : (
        <Grid kind="one">
          <Card title="Novo modelo ou grupo" note="Um grupo junta modelos (Casa, Família). Depois de criado, acrescente-lhe perguntas e necessidades.">
            <form action={doSaveEventType} className={dash.form}>
              <div className={dash.fields}>
                <label className={dash.field}>
                  <span className={dash.label}>Nome</span>
                  <input className={dash.input} name="nome" maxLength={60} required placeholder="Festa de finalistas" />
                </label>
                <label className={dash.field}>
                  <span className={dash.label}>Grupo</span>
                  <select className={dash.input} name="pai" defaultValue="">
                    <option value="">Nenhum</option>
                    {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                </label>
                <label className={dash.field}>
                  <span className={dash.label}>Ordem</span>
                  <input className={dash.input} name="ordem" inputMode="numeric" placeholder="80" />
                </label>
                <label className={`${dash.field} ${dash.fieldWide}`}>
                  <span className={dash.label}>Descrição</span>
                  <input className={dash.input} name="descricao" maxLength={200} />
                </label>
                <label className={dash.field}>
                  <span className={dash.label}>A data chama-se</span>
                  <input className={dash.input} name="rotuloData" maxLength={40} placeholder="Data do evento" />
                </label>
                <label className={dash.field}>
                  <span className={dash.label}>As pessoas chamam-se</span>
                  <input className={dash.input} name="rotuloPessoas" maxLength={40} placeholder="Convidados" />
                </label>
                <label className={dash.check}><input type="checkbox" name="grupo" />É um grupo</label>
              </div>
              <div className={dash.headActions}>
                <button className={`${dash.btn} ${dash.btnPrimary} ${dash.btnSm}`} type="submit">Criar</button>
              </div>
            </form>
          </Card>
        </Grid>
        )}
      </div>
    </main>
  )
}
