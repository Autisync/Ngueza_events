import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { claimsOf } from '@/lib/db'
import { reportSubject } from '@/lib/reports'
import {
  DRAFT_COOKIE, REASONS_FOR, REASON_LABEL, REPORT_RULES, SENT_TO_COOKIE, TARGET_LABEL,
  VISITOR_TARGETS, decodeReportDraft, reportHref, targetFromParam,
} from '@/lib/report-labels'
import { doReport } from '@/app/report-actions'
import styles from './denunciar.module.css'

export const metadata: Metadata = { title: 'Denunciar', robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const ERRORS: Record<string, string> = {
  erro_motivo: 'Escolha o motivo da denúncia.',
  erro_detalhe: `O detalhe tem no máximo ${REPORT_RULES.detailMax} caracteres.`,
  erro_email: 'Escreva um endereço de email válido: é para lá que enviamos a ligação de confirmação.',
  limite: 'Recebemos muitas denúncias a partir daqui. Tente novamente mais tarde.',
}

/**
 * Report a supplier, a review, a photo or (its parties only) a booking
 * (slice 58). Server-rendered, no client JavaScript. A verified account
 * reports straight away; a visitor confirms by email; an account whose
 * email is not confirmed is told to confirm it first.
 */
export default async function Denunciar({
  searchParams,
}: { searchParams: Promise<{ tipo?: string; id?: string; r?: string }> }) {
  const [flags, profile] = await Promise.all([searchParams, currentProfile()])
  const target = targetFromParam(flags.tipo)
  const id = flags.id ?? ''

  if (!target || !UUID.test(id)) return <Unavailable broken />

  const href = reportHref(target, id)
  // A booking is reported by its client or its supplier, so by an account.
  if (!profile && !VISITOR_TARGETS.includes(target)) redirect(`/entrar?next=${encodeURIComponent(href)}`)

  const subject = await reportSubject(target, id, profile ? claimsOf(profile) : null)
  const back = subject?.providerSlug ? `/fornecedor/${subject.providerSlug}` : target === 'booking' ? `/reservas/${id}` : '/'

  if (flags.r === 'enviada') {
    return (
      <Outcome tone="ok" title="Denúncia enviada" back={back}>
        <p className={styles.body}>
          A equipa da NGUEZA vai analisá-la. A denúncia é vista apenas pela equipa; o fornecedor
          não vê quem a fez.
        </p>
      </Outcome>
    )
  }
  if (flags.r === 'pendente') {
    const sentTo = (await cookies()).get(SENT_TO_COOKIE)?.value
    return (
      <Outcome tone="wait" title="Confirme no seu email" back={back}>
        <p className={styles.body}>
          Enviámos um link para {sentTo ? <strong>{sentTo}</strong> : 'o seu email'}. A denúncia só
          chega à equipa depois de confirmar.
        </p>
        <p className={styles.body}>
          O link é válido durante {REPORT_RULES.confirmHours} horas. Não o recebeu? Verifique a pasta
          de spam; a mensagem pode demorar alguns minutos.
        </p>
      </Outcome>
    )
  }
  if (flags.r === 'duplicada') {
    return (
      <Outcome tone="wait" title="Já denunciou este conteúdo" back={back}>
        <p className={styles.body}>Já denunciou este conteúdo; está em análise.</p>
      </Outcome>
    )
  }

  if (!subject || flags.r === 'indisponivel') return <Unavailable />

  if (profile && (!profile.emailVerified || flags.r === 'verificar')) {
    return (
      <Outcome tone="wait" title="Confirme primeiro o seu email" back={back}>
        <p className={styles.body}>
          Para denunciar com a sua conta, o email <strong>{profile.email}</strong> tem de estar
          confirmado. Abra a ligação que lhe enviámos quando criou a conta e volte a esta página.
        </p>
        <p className={styles.body}>
          Veja o estado do email em <a href="/conta/perfil">A minha conta</a>. Não encontra a
          mensagem? <a href="/ajuda?assunto=conta#contacto">Peça ajuda</a>.
        </p>
      </Outcome>
    )
  }

  const reasons = REASONS_FOR[target]
  const error = flags.r ? ERRORS[flags.r] : undefined
  // Sent back with an error: fill in what was typed (doReport keeps it).
  const draft = error
    ? decodeReportDraft((await cookies()).get(DRAFT_COOKIE)?.value, flags.tipo ?? '', id)
    : null

  return (
    <main>
      <section className={styles.top}>
        <div className={styles.wrap}>
          <h1 className={styles.title}>Denunciar</h1>
          <p className={styles.sub}>Está a denunciar {subject.about}.</p>
        </div>
      </section>

      <div className={styles.wrap}>
        <section className={styles.sec} id="denunciar">
          {error ? <p className={styles.alert} role="alert">{error}</p> : null}
          <form action={doReport}>
            <input type="hidden" name="tipo" value={flags.tipo} />
            <input type="hidden" name="id" value={id} />

            <fieldset className={styles.fieldset}>
              <legend className={styles.label}>O que se passa com {TARGET_LABEL[target]}?</legend>
              {reasons.map((reason) => (
                <label className={styles.radio} key={reason}>
                  <input type="radio" name="motivo" value={reason} required
                         defaultChecked={draft?.motivo === reason} />
                  <span>{REASON_LABEL[reason]}</span>
                </label>
              ))}
            </fieldset>

            <label className={styles.field}>
              <span className={styles.label}>Detalhe <span className={styles.optional}>(opcional)</span></span>
              <textarea className={`${styles.input} ${styles.area}`} name="detalhe"
                        maxLength={REPORT_RULES.detailMax} defaultValue={draft?.detalhe}
                        placeholder="O que viu, e quando. Ajuda a equipa a decidir mais depressa." />
              <span className={styles.hint}>Até {REPORT_RULES.detailMax} caracteres.</span>
            </label>

            {profile ? null : (
              <>
                <label className={styles.field}>
                  <span className={styles.label}>O seu email</span>
                  <input className={styles.input} type="email" name="email" required maxLength={254}
                         autoComplete="email" inputMode="email" defaultValue={draft?.email} />
                  <span className={styles.hint}>
                    Usamos este email apenas para confirmar e acompanhar a denúncia.
                  </span>
                </label>
                <p className={styles.hint} style={{ margin: '0 0 16px' }}>
                  Tem conta? <a href={`/entrar?next=${encodeURIComponent(href)}`}>Entre</a> e a
                  denúncia segue sem confirmação por email.
                </p>
              </>
            )}

            <button className={styles.submit} type="submit">Enviar denúncia</button>
          </form>
          <p className={styles.note}>
            A denúncia é vista apenas pela equipa da NGUEZA; o fornecedor não vê quem a fez.
          </p>
        </section>
        <p className={styles.backLine}><a href={back}>← Voltar</a></p>
      </div>
    </main>
  )
}

function Outcome({
  tone, title, back, children,
}: { tone: 'ok' | 'wait'; title: string; back: string; children: React.ReactNode }) {
  return (
    <main className={styles.page}>
      <div className={`${styles.icon} ${tone === 'ok' ? styles.iconOk : styles.iconWait}`} aria-hidden="true">
        {tone === 'ok' ? '✓' : '!'}
      </div>
      <h1 className={styles.pageTitle}>{title}</h1>
      {children}
      <a className={styles.back} href={back}>← Voltar</a>
    </main>
  )
}

function Unavailable({ broken = false }: { broken?: boolean }) {
  return (
    <main className={styles.page}>
      <div className={`${styles.icon} ${styles.iconWarn}`} aria-hidden="true">!</div>
      <h1 className={styles.pageTitle}>{broken ? 'Ligação inválida' : 'Não é possível denunciar isto'}</h1>
      <p className={styles.body}>
        {broken
          ? 'Esta ligação de denúncia está incompleta. Volte à página do fornecedor e use o link «Denunciar» de novo.'
          : 'Este conteúdo já não está publicado, ou não é um que possa denunciar a partir desta conta.'}
      </p>
      <p className={styles.body}>
        Se precisa de ajuda com outra coisa, <a href="/ajuda#contacto">fale connosco</a>.
      </p>
      <a className={styles.back} href="/">← Página inicial</a>
    </main>
  )
}
