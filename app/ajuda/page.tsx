import type { Metadata } from 'next'
import { currentProfile } from '@/lib/auth'
import { TOPICS } from '@/lib/support'
import { doAskForHelp } from '@/app/actions'
import { answerHours } from '@/lib/home'
import { MAX_TTL_MS, memo } from '@/lib/memo'
import { firstParam } from '@/lib/safe'
import { Icon, ICON_INLINE } from '../icons'
import { answerGroups, bookingSteps, COMMON } from './answers'
import { HelpSearch } from './HelpSearch'
import styles from './ajuda.module.css'

export const metadata: Metadata = {
  title: 'Ajuda',
  description: 'Como funcionam as reservas na NGUEZA, como pagar com segurança, o que quer dizer «Verificado», e como pedir ajuda.',
}
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  email: 'Escreva um endereço de email válido, para lhe podermos responder.',
  message: 'Conte-nos um pouco mais: pelo menos uma frase.',
  bookingRef: 'A referência da reserva tem 8 caracteres, como 81A0F3C2. Pode deixar em branco.',
  limite: 'Recebemos muitos pedidos deste endereço. Tente novamente daqui a uma hora.',
  dados: 'Verifique os dados introduzidos.',
}

/** Topics that are never about one booking: the reference field steps aside. */
const NO_REFERENCE = new Set(['conta', 'fornecedor', 'outro']) // copy-allow: topic keys, see lib/support.ts

/**
 * /ajuda (slice 90): starts from what the person is living through, not
 * from a list of sections. Search, then «Em que passo está a sua reserva?»
 * (radios and :has(), no JavaScript), then the questions by subject, then
 * the form. The words are in answers.tsx.
 */
export default async function Ajuda({
  searchParams,
}: {
  searchParams: Promise<{ erro?: string; enviado?: string; assunto?: string; ref?: string; q?: string | string[] }>
}) {
  const [profile, flags, hours] = await Promise.all([
    currentProfile(), searchParams,
    // The database's own answer window; 48 is its value since 0006.
    memo('help:hours', MAX_TTL_MS, answerHours).catch(() => null),
  ])
  const topic = flags.assunto && flags.assunto in TOPICS ? flags.assunto : 'reserva'
  const steps = bookingSteps(hours ?? 48)
  const groups = answerGroups(hours ?? 48)
  const all = groups.flatMap((g) => g.items)
  const common = COMMON.flatMap((id) => all.find((x) => x.id === id) ?? [])

  return (
    <main>
      <section className={styles.hero}>
        <div className={styles.stage}>
          <div className={styles.say}>
            <h1 className={styles.title}>Em que podemos ajudar?</h1>
            <HelpSearch entries={all.map(({ id, q, k }) => ({ id, q, k }))} initial={(firstParam(flags.q) ?? '').slice(0, 120)}>
              <ul className={styles.quick}>
                {common.map((c) => <li key={c.id}><a href={`#${c.id}`}>{c.q}</a></li>)}
              </ul>
            </HelpSearch>
          </div>
          <div className={styles.scene} aria-hidden="true">
            <b className={styles.ask}>?</b>
            <img className={styles.person} src="/pessoas/canalizador.webp" width={560} height={855} alt="" loading="lazy" decoding="async" />
          </div>
        </div>
      </section>

      <section className={styles.journey} id="como-funciona" aria-labelledby="passos">
        <div className={styles.counter}>
          <h2 className={styles.journeyTitle} id="passos">Em que passo está a sua reserva?</h2>
          <fieldset className={styles.strip}>
            <legend className={styles.hidden}>Passo da reserva</legend>
            {steps.map((s, i) => (
              <label className={styles.leaf} key={s.name}>
                <input type="radio" name="passo" value={i + 1} defaultChecked={i === 0} />
                <b>{i + 1}</b><span>{s.name}</span>
              </label>
            ))}
          </fieldset>
        </div>
        <div className={styles.panels} aria-live="polite">
          {steps.map((s) => (
            <article className={styles.panel} key={s.name}>
              <h3>{s.title}</h3>
              <dl>
                <div><dt>O que se passa</dt><dd>{s.now}</dd></div>
                <div><dt>O que faz agora</dt><dd>{s.todo}</dd></div>
                <div><dt>Se algo correr mal</dt><dd>{s.wrong}</dd></div>
              </dl>
            </article>
          ))}
        </div>
      </section>

      <section className={styles.safe} id="pagar" aria-labelledby="pagar-titulo">
        <div className={styles.safeIn}>
          <h2 id="pagar-titulo">Pediram-lhe para pagar para outra conta? Não pague.</h2>
          <div>
            <p>
              A NGUEZA nunca recebe o seu dinheiro e nunca lhe pede para pagar a uma conta diferente da que o parceiro
              indicou na página da reserva. Nem com pressa, nem por uma mensagem fora da reserva.
            </p>
            <a className={styles.report} href="/ajuda?assunto=fraude#contacto">Avisar a NGUEZA</a>
          </div>
        </div>
      </section>

      <div className={styles.answers}>
        <nav className={styles.toc} aria-label="Assuntos">
          <ul>
            {groups.map((g) => <li key={g.id}><a href={`#${g.id}`}>{g.title}</a></li>)}
            <li><a href="#contacto">Escrever à NGUEZA</a></li>
          </ul>
        </nav>
        <div>
          {groups.map((g) => (
            <section className={styles.group} id={g.id} key={g.id} aria-labelledby={`${g.id}-t`}>
              <h2 id={`${g.id}-t`}>{g.title}</h2>
              {g.items.map((x, i) => (
                // «Verificado» is linked to from every listing: its first
                // answer is open, so the link lands on the words.
                <details className={styles.qa} key={x.id} open={(g.id === 'verificado' && i === 0) || undefined}>
                  <summary>{x.q}<Icon name="plus" size={ICON_INLINE} /></summary>
                  <div className={styles.a} id={x.id}>{x.a}</div>
                </details>
              ))}
            </section>
          ))}
        </div>
      </div>

      <section className={styles.contact} id="contacto" aria-labelledby="contacto-t">
        <div className={styles.contactIn}>
          <div>
            <h2 id="contacto-t">Não encontrou? Escreva-nos.</h2>
            <p>{profile ? `Respondemos por email, para ${profile.email}.` : 'Respondemos por email. Não precisa de ter conta.'}</p>
          </div>
          <div>
            {flags.enviado ? (
              <p className={`${styles.alert} ${styles.ok}`} role="status">
                Recebemos o seu pedido. A nossa equipa responde por email.
              </p>
            ) : null}
            {flags.erro ? (
              <p className={styles.alert} role="alert">{ERRORS[flags.erro] ?? ERRORS.dados}</p>
            ) : null}
            <form className={styles.form} action={doAskForHelp}>
              <fieldset className={styles.topics}>
                <legend className={styles.label}>Sobre</legend>
                {Object.entries(TOPICS).map(([value, label]) => (
                  <label key={value}>
                    <input type="radio" name="topic" value={value} defaultChecked={value === topic}
                           data-sem-ref={NO_REFERENCE.has(value) ? '' : undefined} />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
              {profile ? null : (
                <label className={styles.field}>
                  <span className={styles.label}>O seu email</span>
                  <input className={styles.input} type="email" name="email" required maxLength={254}
                         autoComplete="email" inputMode="email" placeholder="nome@exemplo.ao" />
                </label>
              )}
              <label className={`${styles.field} ${styles.ref}`}>
                <span className={styles.label}>
                  Referência da reserva <span className={styles.opt}>(se houver)</span>
                </span>
                <input className={styles.input} name="bookingRef" maxLength={8} defaultValue={flags.ref ?? ''}
                       placeholder="81A0F3C2" autoCapitalize="characters" autoComplete="off" spellCheck={false} />
                <span className={styles.hint}>Está na página da reserva, em «Referência».</span>
              </label>
              <label className={styles.field}>
                <span className={styles.label}>O que aconteceu</span>
                <textarea className={`${styles.input} ${styles.area}`} name="message" required
                          minLength={10} maxLength={4000} />
              </label>
              <button className={styles.submit} type="submit">Enviar pedido de ajuda</button>
            </form>
          </div>
        </div>
      </section>
    </main>
  )
}
