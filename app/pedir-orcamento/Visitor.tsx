import type { formOptions } from '@/lib/painel'
import { inSentence } from '@/lib/home-copy'
import { CategoryOptions } from '@/app/CategoryOptions'
import { Axis } from '../ui/Axis'
import frase from '../ui/sentence.module.css'
import styles from './pedir.module.css'

type Options = Awaited<ReturnType<typeof formOptions>>

/**
 * /pedir-orcamento signed out (slice 90): the request starts here, as the
 * home page's sentence, and signing in comes after it. A GET to this page
 * with `continuar`; page.tsx checks the values and carries them through
 * /entrar (slice 43c) into the form. Nothing is stored or sent before that.
 */
export function Visitor({ options, chosen, today, days, back }: {
  options: Options
  chosen: { category?: string; zone?: string; day?: string; people?: number }
  today: string
  days: number
  back: string
}) {
  const categories = options.categories.map((c) => ({ ...c, name: inSentence(c.name) }))
  return (
    <main>
      <section className={styles.hero}>
        <div className={styles.stage}>
          <div className={styles.say}>
            <h1 className={styles.title}>Um pedido, várias propostas</h1>
            <p className={styles.sub}>
              Diga uma vez o que precisa. Os parceiros verificados dessa categoria e dessa zona respondem com um preço.
            </p>
          </div>
          <img className={styles.person} src="/pessoas/decoradora.webp" width={560} height={693} alt="" loading="lazy" decoding="async" />
        </div>
      </section>

      <form className={styles.ask} method="get" action="/pedir-orcamento" aria-label="Começar um pedido de orçamento">
        <input type="hidden" name="continuar" value="1" />
        <p className={frase.words}>
          Preciso de{' '}
          <span className={frase.pick}>
            <select className={frase.blank} name="categoria" defaultValue={chosen.category ?? ''} aria-label="Categoria">
              <option value="">um serviço</option>
              <CategoryOptions options={categories} />
            </select>
          </span>{' '}
          <span className={frase.together}>
            em{' '}
            <span className={frase.pick}>
              <select className={frase.blank} name="zona" defaultValue={chosen.zone ?? ''} aria-label="Município">
                <option value="">qualquer zona</option>
                {options.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </span>
          </span>{' '}
          <span className={frase.together}>
            para{' '}
            <input className={`${frase.blank} ${frase.count}`} type="number" name="pessoas" min={1} max={100000} inputMode="numeric"
                   autoComplete="off" placeholder="quantas" defaultValue={chosen.people} aria-label="Número de pessoas (opcional)" />{' '}
            pessoas,
          </span>{' '}
          <span className={frase.together}>
            no dia{' '}
            <input className={frase.blank} type="date" name="data" min={today} defaultValue={chosen.day} aria-label="Data pretendida (opcional)" />
          </span>
        </p>
        <div className={styles.send}>
          <button className={styles.go} type="submit">Continuar</button>
          <p className={styles.note}>
            A seguir entra na sua conta e descreve o pedido. Ainda não tem?{' '}
            <a href={`/criar-conta?next=${encodeURIComponent(back)}`}>Criar conta</a>
          </p>
        </div>
      </form>

      <section className={styles.how} aria-labelledby="como-funciona">
        <h2 className={styles.howTitle} id="como-funciona">Como funciona</h2>
        <Axis stretches={[
          { when: 'Hoje', what: 'Descreve o que precisa.', detail: 'O serviço, a zona e, se já souber, a data.' },
          { when: `Durante ${days} dias`, what: 'Recebe propostas.', detail: 'O pedido chega aos parceiros verificados dessa categoria e dessa zona.' },
          { when: 'Depois', what: 'Escolhe a que lhe convém.', detail: 'Sem compromisso.' },
        ]} />
      </section>
    </main>
  )
}
