import type { Metadata } from 'next'
import { asVisitor } from '@/lib/db'
import { assignableCategories, groupByRoot, type CategoryGroup } from '@/lib/categories'
import { CONSENT_TEXT } from '@/lib/newsletter'
import { joinWaitlist } from '../actions'
import { SubmitButton } from './SubmitButton'
import styles from './page.module.css'

/**
 * Slice 00.5 — the waitlist.
 *
 * No longer the homepage (slice 24: the real marketplace at / replaced
 * it once there was enough live supply to show). Still the audience-
 * building tool it always was — supplier recruitment links here by
 * hand, for zones and categories NGUEZA hasn't recruited into yet, so
 * client-side interest still turns into evidence of where to go next.
 * disallow: ['/lista-de-espera/'] in robots.ts keeps it out of search.
 */

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Lista de espera',
  description: 'Diga-nos o que procura e avisamos assim que houver parceiros disponíveis.',
  robots: { index: false, follow: false },
}

type Option = { id: string; name: string }

async function options(): Promise<{ groups: CategoryGroup[]; municipalities: Option[] }> {
  return asVisitor(async (c) => {
    // Every open category, services as well as spaces (slice 52): the
    // waitlist collects demand for a DJ or a canalizador as much as for a
    // salão. Verticals not yet open are invisible to visitors, so they
    // are not offered here either; "+ Outro" catches those.
    const groups = groupByRoot(await assignableCategories(c))
    const municipalities = await c.query<Option>(
      `select id, name from locations
        where is_active and level = 'municipality'
        order by name`,
    )
    return { groups, municipalities: municipalities.rows }
  })
}

const ERRORS: Record<string, string> = {
  email: 'Escreva um endereço de email válido.',
  consentimento: 'Precisamos da sua autorização para lhe enviar novidades.',
  limite: 'Recebemos muitos pedidos deste endereço. Tente novamente daqui a uma hora.',
}

export default async function Waitlist({
  searchParams,
}: {
  searchParams: Promise<{ erro?: string }>
}) {
  const [{ groups, municipalities }, params] = await Promise.all([options(), searchParams])
  const erro = params.erro ? ERRORS[params.erro] : undefined

  return (
    <main>
      <section className={styles.hero}>
        <div className={styles.wrap}>
          <p className={`${styles.brand} ${styles.animIn}`}>NGUEZA</p>
          <h1 className={`${styles.wedge} ${styles.animIn} ${styles.animDelay1}`}>
            Salão de festas em Talatona,
            <br />
            <span className={styles.wedgeQuiet}>disponível a 15 de Dezembro?</span>
          </h1>
          <p className={`${styles.sub} ${styles.animIn} ${styles.animDelay2}`}>
            Em breve poderá ver preços, fotografias e datas livres antes de sair de casa.
          </p>
          <span className={`${styles.badge} ${styles.animIn} ${styles.animDelay3}`}>
            Abrimos primeiro em Luanda
          </span>
        </div>
      </section>

      <div className={styles.wrap}>
        <div className={`${styles.card} ${styles.animIn} ${styles.animDelay3}`} id="inscrever">
          <h2 className={styles.cardTitle}>Quero saber quando abrir</h2>
          <p className={styles.cardNote}>
            Diga-nos o que procura e avisamos assim que houver parceiros disponíveis.
          </p>

          {erro ? (
            <p className={styles.alert} role="alert">
              {erro}
            </p>
          ) : null}

          <form action={joinWaitlist}>
            <label className={styles.field}>
              <span className={styles.label}>O seu email</span>
              <input
                className={styles.input}
                type="email"
                name="email"
                required
                autoComplete="email"
                inputMode="email"
                placeholder="nome@exemplo.ao"
              />
            </label>

            <fieldset className={styles.field} style={{ border: 0, padding: 0, margin: '0 0 20px' }}>
              <legend className={styles.label}>
                O que procura? <span className={styles.hint}>(opcional)</span>
              </legend>
              {groups.map((g) => (
                <div key={g.rootId}>
                  {groups.length > 1 ? <p className={styles.chipGroup}>{g.rootName}</p> : null}
                  <div className={styles.chips}>
                    {g.options.map((c) => (
                      <label key={c.id} className={styles.chip}>
                        <input type="checkbox" name="categories" value={c.id} />
                        <span>{c.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
              <input type="checkbox" id="cat-other" className={styles.otherCheckbox} />
              <label htmlFor="cat-other" className={styles.otherLabel}>+ Outro</label>
              <div className={styles.otherReveal}>
                <input
                  className={styles.input}
                  type="text"
                  name="categoryOtherText"
                  placeholder="Diga-nos o quê"
                  maxLength={200}
                />
              </div>
            </fieldset>

            <fieldset className={styles.field} style={{ border: 0, padding: 0, margin: '0 0 20px' }}>
              <legend className={styles.label}>
                Em que zona? <span className={styles.hint}>(opcional)</span>
              </legend>
              <div className={styles.chips}>
                {municipalities.map((m) => (
                  <label key={m.id} className={styles.chip}>
                    <input type="checkbox" name="locations" value={m.id} />
                    <span>{m.name}</span>
                  </label>
                ))}
              </div>
              <input type="checkbox" id="zone-other" className={styles.otherCheckbox} />
              <label htmlFor="zone-other" className={styles.otherLabel}>+ Outra zona</label>
              <div className={styles.otherReveal}>
                <input
                  className={styles.input}
                  type="text"
                  name="zoneOtherText"
                  placeholder="Qual?"
                  maxLength={200}
                />
              </div>
            </fieldset>

            <label className={styles.field}>
              <span className={styles.label}>
                Para quando precisa? <span className={styles.hint}>(opcional)</span>
              </span>
              <input className={styles.input} type="month" name="eventMonth" />
            </label>

            <div className={styles.consent}>
              <input type="checkbox" id="consent" name="consent" required />
              <label htmlFor="consent">{CONSENT_TEXT}</label>
            </div>

            <SubmitButton />
          </form>
        </div>

        <section className={styles.how}>
          <h2 className={styles.howTitle}>Como vai funcionar</h2>
          <ol className={styles.steps}>
            <li className={styles.step}>
              <span className={styles.stepNum}>1</span>
              <p>
                <strong>Procure pela sua data.</strong> Escolha o serviço, a zona e o dia.
                Só aparecem parceiros realmente livres.
              </p>
            </li>
            <li className={styles.step}>
              <span className={styles.stepNum}>2</span>
              <p>
                <strong>Compare sem se deslocar.</strong> Preços, fotografias e contactos na
                mesma página.
              </p>
            </li>
            <li className={styles.step}>
              <span className={styles.stepNum}>3</span>
              <p>
                <strong>Reserve.</strong> O parceiro confirma e fica com a data guardada.
              </p>
            </li>
          </ol>
        </section>

        <div className={styles.foot}>
          <p>
            Presta serviços em Luanda? Estamos a registar parceiros de todas as áreas, de
            espaços para eventos a serviços de casa e reparações. <a href="/registar-negocio">Registe o seu
            negócio</a> ou escreva para suporte@ngueza.co.ao.
          </p>
        </div>
      </div>
    </main>
  )
}
