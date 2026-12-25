import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { formOptions } from '@/lib/painel'
import { doPostQuoteRequest } from '../quote-actions'
import styles from '../painel/painel.module.css'
import { calendarDate, intInRange, todayInLuanda, uuidOrUndefined } from '@/lib/safe'
import { quoteRequestDays } from '@/lib/quotes'
import { CategoryOptions } from '@/app/CategoryOptions'

export const metadata: Metadata = { title: 'Pedir orçamento', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  categoryId: 'Escolha uma categoria.',
  locationId: 'Escolha o município.',
  description: 'Descreva o que precisa, em pelo menos 10 caracteres.',
  eventDate: 'Escolha uma data a partir de hoje.',
  dados: 'Verifique os dados introduzidos.',
  limite: 'Já enviou muitos pedidos de orçamento nas últimas horas. Tente novamente mais tarde.',
}

type Params = { erro?: string; categoria?: string; zona?: string; data?: string; pessoas?: string }

export default async function PedirOrcamento({
  searchParams,
}: { searchParams: Promise<Params> }) {
  const profile = await currentProfile()
  const { erro, categoria, zona, data, pessoas } = await searchParams
  const preset = uuidOrUndefined(categoria)
  // What a search already said (slice 43c, V1): category, zone, day and
  // party size, validated, carried through sign-in and into the form.
  const zone = uuidOrUndefined(zona)
  const day = calendarDate(data)
  const presetDay = day && day >= todayInLuanda() ? day : undefined
  const people = intInRange(pessoas, 1, 100000)
  const keep = new URLSearchParams()
  if (preset) keep.set('categoria', preset)
  if (zone) keep.set('zona', zone)
  if (presetDay) keep.set('data', presetDay)
  if (people) keep.set('pessoas', String(people))
  const back = `/pedir-orcamento${keep.size ? `?${keep.toString()}` : ''}`

  if (!profile) {
    // A visitor is told how it works before being asked to sign in,
    // instead of landing on a bare sign-in form (slice 43c, V1).
    const days = await quoteRequestDays()
    return (
      <main>
        <section className={styles.top}>
          <div className={styles.wrap}>
            <h1 className={styles.title}>Pedir orçamento</h1>
            <p className={styles.sub}>Um pedido, várias propostas de parceiros verificados.</p>
          </div>
        </section>
        <div className={styles.wrap}>
          <div className={styles.card}>
            <h2>Como funciona</h2>
            <ol className={styles.steps}>
              <li>Descreve uma vez o que precisa: o serviço, a zona e, se já souber, a data.</li>
              <li>Enviamos o pedido aos parceiros verificados dessa categoria e dessa zona.</li>
              <li>Recebe propostas durante {days} dias e escolhe a que lhe convém. Sem compromisso.</li>
            </ol>
            <div className={styles.actions}>
              <a className={`${styles.btn} ${styles.go}`} style={{ textDecoration: 'none' }}
                 href={`/entrar?next=${encodeURIComponent(back)}`}>Entrar para pedir orçamento</a>
              <a className={`${styles.btn} ${styles.mute}`} style={{ textDecoration: 'none' }}
                 href={`/criar-conta?next=${encodeURIComponent(back)}`}>Criar conta</a>
            </div>
          </div>
        </div>
      </main>
    )
  }

  const { categories, locations } = await formOptions()

  return (
    <main>
      <section className={styles.top}>
        <div className={styles.wrap}>
          <h1 className={styles.title}>Pedir orçamento</h1>
          <p className={styles.sub}>
            Descreva o que precisa uma vez só. Cada parceiro verificado que corresponda —
            categoria e localização — recebe o seu pedido e pode responder com um preço.
          </p>
        </div>
      </section>

      <div className={styles.wrap}>
        {erro ? <p className={styles.alert} role="alert">{ERRORS[erro] ?? ERRORS.dados}</p> : null}

        <form action={doPostQuoteRequest}>
          <div className={styles.card}>
            <h2>O que precisa</h2>

            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Categoria</span>
                <select className={styles.select} name="categoryId" required
                        defaultValue={preset && categories.some((c) => c.id === preset) ? preset : ''}>
                  <option value="" disabled>Escolha…</option>
                  <CategoryOptions options={categories} />
                </select>
              </label>

              <label className={styles.field}>
                <span className={styles.label}>Município</span>
                <select className={styles.select} name="locationId" required
                        defaultValue={zone && locations.some((l) => l.id === zone) ? zone : ''}>
                  <option value="" disabled>Escolha…</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>
                  Data pretendida <span className={styles.hint}>(opcional)</span>
                </span>
                <input className={styles.input} name="eventDate" type="date" min={todayInLuanda()} defaultValue={presetDay} />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>
                  Número de pessoas <span className={styles.hint}>(opcional)</span>
                </span>
                <input className={styles.input} name="capacity" type="number" min={1} max={100000} defaultValue={people} />
              </label>
            </div>

            <label className={styles.field}>
              <span className={styles.label}>Descreva o que precisa</span>
              <textarea className={styles.area} name="description" required minLength={10}
                        maxLength={2000} rows={5}
                        placeholder="Ex.: Preciso de um espaço coberto para 80 pessoas, com estacionamento, para um casamento em Dezembro." />
              <span className={styles.hint}>
                Fica visível a qualquer parceiro que corresponda — não inclua dados de contacto
                aqui, isso fica entre si e quem responder.
              </span>
            </label>
          </div>

          <button className={styles.submit} type="submit">Enviar pedido</button>
        </form>
      </div>
    </main>
  )
}
