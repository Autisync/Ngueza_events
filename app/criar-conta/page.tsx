import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { doSignUp } from '../auth-actions'
import { currentProfile, currentUser, googleAuthorizeUrl, pendingAcceptance } from '@/lib/auth'
import { acceptancePath } from '@/lib/signup-acceptance'
import { safeNext } from '@/lib/safe'
import { authContext } from '@/lib/auth-context'
import { siteUrl } from '@/lib/env'
import { GoogleMark } from '../GoogleMark'
import styles from '../auth.module.css'
import { pausedNotice } from '@/lib/switches'

export const metadata: Metadata = { title: 'Criar conta', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  dados: 'Verifique os dados introduzidos.',
  palavra_passe_curta: 'A palavra-passe precisa de pelo menos 10 caracteres.',
  email_taken: 'Já existe uma conta com este email. Tente entrar.',
  weak_password: 'Escolha uma palavra-passe mais forte.',
  rate_limited: 'Demasiadas tentativas. Aguarde alguns minutos.',
  aceitar: 'Para criar conta, confirme que leu os Termos de Utilização e a Política de Privacidade.',
  unknown: 'Não foi possível criar a conta. Tente novamente.',
}

export default async function CriarConta({
  searchParams,
}: { searchParams: Promise<{ erro?: string; next?: string }> }) {
  const { erro, next } = await searchParams
  const target = safeNext(next)
  // Says what signing in is for (slice 43c, V1).
  const context = authContext(target, 'criar')
  // A valid session whose profile is not active (suspended, deleted, not
  // yet provisioned): every signed-in page sends it here, so redirecting
  // back would loop forever between /conta and /entrar.
  const user = await currentUser()
  // Signed in, but the terms and the 18+ statement are still to accept
  // (slice 41c): the one-time screen, then where they were going.
  if (user && (await pendingAcceptance())) redirect(acceptancePath(target))
  if (user && !(await currentProfile())) {
    return (
      <main className={styles.page}>
        <h1 className={styles.title}>Conta indisponível</h1>
        <p className={styles.lede}>
          Esta conta não está ativa neste momento. Se acha que é um engano, contacte a NGUEZA.
        </p>
        <form action="/sair" method="post">
          <button className={styles.submit} type="submit">Sair e entrar com outra conta</button>
        </form>
      </main>
    )
  }
  if (user) redirect(target)
  // Kill switch (slice 37): while sign-ups are paused, say so and offer
  // no way to create an account here — the action refuses it anyway.
  const paused = await pausedNotice('signups_paused')
  // Through /auth/google/iniciar, which ties the flow to this browser
  // (slice e11); googleAuthorizeUrl only says whether Google is set up.
  const googleUrl = paused || !googleAuthorizeUrl(siteUrl()) ? null : `/auth/google/iniciar?next=${encodeURIComponent(target)}`

  return (
    <main className={styles.page}>
      <h1 className={styles.title}>{context.title}</h1>
      <p className={styles.lede}>{context.lede}</p>

      {erro && erro !== 'pausado' ? <p className={styles.alert} role="alert">{ERRORS[erro] ?? ERRORS.unknown}</p> : null}
      {paused ? <p className={styles.alert} role="status">{paused}</p> : null}

      {paused ? null : googleUrl ? (
        <>
          <a className={styles.google} href={googleUrl}>
            <GoogleMark /> Continuar com Google
          </a>
          <div className={styles.divider}>ou</div>
        </>
      ) : null}

      {paused ? null : <form action={doSignUp}>
        <input type="hidden" name="next" value={target} />
        <label className={styles.field}>
          <span className={styles.label}>Nome</span>
          <input className={styles.input} type="text" name="nome" autoComplete="name" maxLength={120} />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Email</span>
          <input className={styles.input} type="email" name="email" required
                 autoComplete="email" inputMode="email" placeholder="nome@exemplo.ao" />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>Palavra-passe</span>
          <input className={styles.input} type="password" name="password" required
                 autoComplete="new-password" minLength={10} />
          <span className={styles.hint}>
            Pelo menos 10 caracteres. Uma frase que só você saiba é mais segura — e mais fácil de
            lembrar — do que uma palavra curta com símbolos.
          </span>
        </label>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', margin: '0 0 18px', fontSize: '0.9rem' }}>
          <input type="checkbox" name="aceito" required style={{ marginTop: 3 }} />
          <span>
            Tenho 18 anos ou mais. Li e aceito os <a href="/termos" target="_blank">Termos de Utilização</a> e
            a{' '}
            <a href="/privacidade" target="_blank">Política de Privacidade</a>.
          </span>
        </label>
        <button className={styles.submit} type="submit">Criar conta</button>
      </form>}

      <p className={styles.alt}>Já tem conta?{' '}
        <a href={target === '/conta' ? '/entrar' : `/entrar?next=${encodeURIComponent(target)}`}>Entrar</a></p>
    </main>
  )
}
