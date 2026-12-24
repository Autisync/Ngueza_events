import type { Metadata } from 'next'
import { safeNext } from '@/lib/safe'
import styles from '../../auth.module.css'

export const metadata: Metadata = { title: 'Confirme o seu email', robots: { index: false } }

export default async function Confirmar({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  // Where they were going (slice 43c, V1): after confirming, «Entrar»
  // brings them back there, the day they picked on a profile included.
  const target = safeNext((await searchParams).next)
  const signIn = target === '/conta' ? '/entrar' : `/entrar?next=${encodeURIComponent(target)}`
  return (
    <main className={styles.page}>
      <h1 className={styles.title}>Falta confirmar o email</h1>
      <p className={`${styles.alert} ${styles.ok}`}>Conta criada.</p>
      <p className={styles.lede}>
        Enviámos-lhe uma mensagem. Abra a ligação que está lá dentro para activar a conta — só
        depois disso poderá entrar.
      </p>
      <p className={styles.lede}>
        Não recebeu? Verifique a pasta de spam; a mensagem pode demorar alguns minutos.
      </p>
      <p className={styles.alt}><a href={signIn}>Já confirmei — entrar</a></p>
    </main>
  )
}
