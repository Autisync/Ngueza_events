import type { Metadata } from 'next'
import { Button } from './ui/Button'
import styles from './auth.module.css'

export const metadata: Metadata = { title: 'Página não encontrada', robots: { index: false } }

/** Every notFound() lands here — a supplier no longer published, a
 *  booking that is not yours, a mistyped link — instead of Next's
 *  English default. */
export default function NotFound() {
  return (
    <main className={styles.page}>
      <h1 className={styles.title}>Página não encontrada</h1>
      <p className={styles.lede}>
        Esta página não existe ou já não está disponível. Se seguiu um link de um fornecedor,
        ele pode ter deixado de estar publicado.
      </p>
      <Button href="/procurar" block>
        Procurar fornecedores
      </Button>
      <p className={styles.alt}><a href="/">Voltar ao início</a></p>
    </main>
  )
}
