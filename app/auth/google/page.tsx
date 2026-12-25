import type { Metadata } from 'next'
import { safeNext } from '@/lib/safe'
import { GoogleCallback } from './GoogleCallback'
import styles from '../../auth.module.css'

export const metadata: Metadata = { title: 'A entrar…', robots: { index: false } }
export const dynamic = 'force-dynamic'

export default async function GoogleAuth({
  searchParams,
}: { searchParams: Promise<{ next?: string; state?: string }> }) {
  const { next, state: s } = await searchParams
  const target = safeNext(next)
  // The state /auth/google/iniciar put in redirect_to (slice e11); the
  // callback checks it against this browser's cookie.
  const state = typeof s === 'string' && /^[0-9a-f]{32}$/.test(s) ? s : ''

  return (
    <main className={styles.page}>
      <h1 className={styles.title}>A entrar…</h1>

      <GoogleCallback next={target} state={state} />

      <p className={styles.alt}><a href="/entrar">Voltar a entrar</a></p>
    </main>
  )
}
