import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { activeEventTypes, groupTemplates, nextDefaultDate, planningOptions, templatesWithSupply } from '@/lib/projects'
import { todayInLuanda } from '@/lib/safe'
import { Card, PageHead, dash } from '@/app/dash/parts'
import { doCreatePlan } from '../actions'

export const metadata: Metadata = { title: 'Novo projecto', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  tipo: 'Escolha o que quer organizar.',
  titulo: 'Dê um nome ao projecto (pelo menos 2 letras).',
  data: 'A data não parece válida.',
  convidados: 'Indique um número de pessoas de 1 a 100 000.',
  orcamento: 'O orçamento não parece válido. Escreva, por exemplo, 2.500.000',
  zona: 'Escolha um município da lista.',
  limite: 'Já tem 30 projectos activos. Arquive um que já passou para começar outro.',
  dados: 'Não foi possível guardar. Verifique os dados.',
}

/**
 * A new project (slice 57b), in two steps with no JavaScript: pick a
 * template (grouped: Festas e eventos, Casa, Família, Listas), then tell us
 * the details in that template's own words, and answer its questions.
 * `?modelo=<slug>` opens step 2; `?tipo=` still works for older links.
 */
export default async function NovoProjecto({
  searchParams,
}: { searchParams: Promise<{ modelo?: string; tipo?: string; erro?: string }> }) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/conta/projectos/novo')
  const [{ modelo, tipo, erro }, all, offered, { municipalities }] = await Promise.all([
    searchParams, activeEventTypes(), templatesWithSupply(profile.id), planningOptions(),
  ])
  const slug = modelo ?? tipo
  const chosen = all.find((t) => t.slug === slug && !t.isGroup) ?? null

  if (!chosen) {
    return (
      <>
        <PageHead
          crumb={{ href: '/conta/projectos', label: 'Os meus projectos' }}
          title="Novo projecto"
          sub="O que quer organizar? Escolha e preparamos a lista do que é preciso, com prazos e custos."
        />
        {erro ? <p className={dash.alert} role="alert">{ERRORS[erro] ?? ERRORS.dados}</p> : null}
        {/* Only templates something can be booked for (slice 43c); a link
            with ?modelo= still opens any active one. */}
        {groupTemplates(offered).map(({ group, templates }) => (
          <Card key={group?.id ?? 'outros'} title={group?.name ?? 'Outros'} note={group?.description ?? undefined}>
            <div className={dash.types}>
              {templates.map((t) => {
                // What every project of this template starts with: not the
                // ideas, nor what waits on a question.
                const base = t.needs.filter((n) => !n.isOptional && !n.questionId)
                return (
                  <a className={dash.typeOption} key={t.id} href={`/conta/projectos/novo?modelo=${t.slug}`}>
                    <span className={dash.typeName}>{t.name}</span>
                    {t.description ? <span className={dash.typeDesc}>{t.description}</span> : null}
                    {base.length ? (
                      <span className={dash.typeNeeds}>
                        {base.slice(0, 4).map((n) => n.name.toLowerCase()).join(', ')}
                        {base.length > 4 ? '…' : ''}
                      </span>
                    ) : null}
                  </a>
                )
              })}
            </div>
          </Card>
        ))}
      </>
    )
  }

  const questions = chosen.questions.filter((q) => q.isActive)
  const defaultDate = nextDefaultDate(chosen, todayInLuanda())

  return (
    <>
      <PageHead
        crumb={{ href: '/conta/projectos/novo', label: 'Novo projecto' }}
        title={chosen.name}
        sub="Tudo é opcional e pode ser alterado depois. Com mais detalhes, a lista fica mais precisa."
      />

      {erro ? <p className={dash.alert} role="alert">{ERRORS[erro] ?? ERRORS.dados}</p> : null}

      <form action={doCreatePlan} className={dash.form}>
        <input type="hidden" name="tipo" value={chosen.id} />
        <Card title="Os detalhes" note="Pode deixar em branco o que ainda não sabe.">
          <div className={dash.fields}>
            <label className={`${dash.field} ${dash.fieldWide}`}>
              <span className={dash.label}>Nome do projecto</span>
              <input className={dash.input} name="titulo" maxLength={120} placeholder={chosen.name} />
              <span className={dash.hint}>Se deixar em branco, fica «{chosen.name}».</span>
            </label>
            {chosen.dateLabel ? (
              <label className={dash.field}>
                <span className={dash.label}>{chosen.dateLabel}</span>
                <input className={dash.input} type="date" name="data" defaultValue={defaultDate ?? ''} />
                <span className={dash.hint}>Com a data, dizemos até quando tratar de cada coisa.</span>
              </label>
            ) : null}
            {chosen.peopleLabel ? (
              <label className={dash.field}>
                <span className={dash.label}>{chosen.peopleLabel}</span>
                <input className={dash.input} name="convidados" inputMode="numeric" pattern="[0-9 .]*" />
              </label>
            ) : null}
            <label className={dash.field}>
              <span className={dash.label}>Município</span>
              <select className={dash.input} name="zona" defaultValue="">
                <option value="">Ainda não sei</option>
                {municipalities.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
            <label className={dash.field}>
              <span className={dash.label}>Orçamento total (Kz)</span>
              <input className={dash.input} name="orcamento" inputMode="decimal" placeholder="2.500.000" />
              <span className={dash.hint}>Com o orçamento, sugerimos quanto pôr de parte para cada coisa.</span>
            </label>
          </div>
        </Card>

        {questions.length ? (
          <Card title="Algumas perguntas" note="Só acrescentam à lista o que faz falta. Pode responder depois.">
            {questions.map((q) => (
              <fieldset key={q.id} className={dash.field} style={{ border: 0, padding: 0, margin: '0 0 10px' }}>
                <legend className={dash.label}>{q.prompt}</legend>
                <label className={dash.choice}><input type="radio" name={`q_${q.id}`} value="sim" /> Sim</label>
                <label className={dash.choice}><input type="radio" name={`q_${q.id}`} value="nao" /> Não</label>
              </fieldset>
            ))}
          </Card>
        ) : null}

        <div className={dash.headActions}>
          <button className={`${dash.btn} ${dash.btnPrimary}`} type="submit">Criar o projecto</button>
          <a className={`${dash.btn} ${dash.btnGhost}`} href="/conta/projectos/novo">Escolher outro</a>
        </div>
      </form>
    </>
  )
}
