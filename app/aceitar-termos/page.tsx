import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { currentProfile, pendingAcceptance } from '@/lib/auth'
import { signupDocuments } from '@/lib/legal'
import { LEGAL_DOC } from '@/lib/legal-docs'
import { acceptanceNext, acceptanceParts } from '@/lib/signup-acceptance'
import { doAcceptSignupTerms } from './actions'
import styles from '../auth.module.css'

export const metadata: Metadata = { title: 'Antes de continuar', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  aceitar: 'Para continuar, marque a caixa abaixo.',
  alterado: 'Um destes documentos foi actualizado entretanto. Veja a versão em vigor e confirme de novo.',
  falhou: 'Não foi possível guardar. Tente novamente.',
}

/**
 * The one-time screen (slice 41c). An account created with Google, or
 * before the email form recorded everything, accepts here what the email
 * sign-up form asks: the Termos de Utilização, the Política de Privacidade
 * and «Tenho 18 anos ou mais». Only what is missing is asked. Nothing else
 * works until then (lib/auth.ts currentProfile, app/layout.tsx, 0065), so
 * the only other way out is to sign out.
 */
export default async function AceitarTermos({
  searchParams,
}: { searchParams: Promise<{ erro?: string; next?: string }> }) {
  const { erro, next } = await searchParams
  const target = acceptanceNext(next)

  const pending = await pendingAcceptance()
  if (!pending) {
    // Done already (a second tab, the back button), or not signed in.
    // An inactive account gets /entrar's «Conta indisponível».
    if (await currentProfile()) redirect(target)
    redirect(`/entrar?next=${encodeURIComponent(target)}`)
  }

  const { age, documents } = acceptanceParts(pending.missing)
  const shown = (await signupDocuments()).filter((d) => pending.missing.includes(d.kind))
  const terms = shown.find((d) => d.kind === 'terms')
  const privacy = shown.find((d) => d.kind === 'privacy')
  const link = (d: (typeof shown)[number]) => (
    <a href={d.url || LEGAL_DOC[d.kind].href} target="_blank">{LEGAL_DOC[d.kind].label}</a>
  )

  return (
    <main className={styles.page}>
      <h1 className={styles.title}>Antes de continuar</h1>
      <p className={styles.lede}>
        {documents
          ? 'Para usar a NGUEZA com esta conta, confirme o seguinte. Só lhe pedimos isto uma vez.'
          : 'Falta só uma confirmação para usar a NGUEZA com esta conta. Só lhe pedimos isto uma vez.'}
      </p>

      {erro ? <p className={styles.alert} role="alert">{ERRORS[erro] ?? ERRORS.falhou}</p> : null}

      <form action={doAcceptSignupTerms}>
        <input type="hidden" name="next" value={target} />
        {shown.map((d) => <input key={d.id} type="hidden" name="documento" value={d.id} />)}
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', margin: '0 0 18px', fontSize: 'var(--texto-base)' }}>
          <input type="checkbox" name="aceito" required style={{ marginTop: 4, width: 18, height: 18, flex: 'none' }} />
          <span>
            {age ? 'Tenho 18 anos ou mais.' : null}
            {age && documents ? ' ' : null}
            {terms && privacy ? <>Li e aceito os {link(terms)} e a {link(privacy)}.</>
              : terms ? <>Li e aceito os {link(terms)}.</>
              : privacy ? <>Li e aceito a {link(privacy)}.</>
              : null}
          </span>
        </label>
        <button className={styles.submit} type="submit">Aceitar e continuar</button>
      </form>

      <div className={styles.alt}>
        <p style={{ margin: 0 }}>Entrou como <strong>{pending.profile.email}</strong>.</p>
        <form action="/sair" method="post" style={{ margin: '10px 0 0' }}>
          <button type="submit" style={{
            background: 'none', border: 0, padding: '6px 0', font: 'inherit', fontWeight: 600,
            color: 'var(--azul-700)', textDecoration: 'underline', cursor: 'pointer',
          }}>Não aceito, sair desta conta</button>
        </form>
        <a className={styles.small} href="/ajuda">Precisa de ajuda?</a>
      </div>
    </main>
  )
}
