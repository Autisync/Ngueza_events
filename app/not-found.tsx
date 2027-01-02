import type { Metadata } from 'next'
import { Button } from './ui/Button'

export const metadata: Metadata = { title: 'Página não encontrada', robots: { index: false } }

/** Every notFound() lands here — a supplier no longer published, a
 *  booking that is not yours, a mistyped link — instead of Next's
 *  English default. Its look is .ngz-falha in globals.css: see the note there. */
export default function NotFound() {
  return (
    <main className="ngz-falha">
      <h1>Página não encontrada</h1>
      <p>
        Esta página não existe ou já não está disponível. Se seguiu um link de um parceiro,
        ele pode ter deixado de estar publicado.
      </p>
      <Button href="/procurar" block>
        Procurar serviços
      </Button>
      <p><a href="/">Voltar ao início</a></p>
    </main>
  )
}
