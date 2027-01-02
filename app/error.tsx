'use client'

import { useEffect } from 'react'

/** Any uncaught server or render error below the root layout. Sentry
 *  already captures it server-side; this is only what the visitor sees.
 *  Its look is .ngz-falha in globals.css: see the note there. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <main className="ngz-falha">
      <h1>Algo correu mal</h1>
      <p>
        Não conseguimos mostrar esta página. Tente de novo dentro de momentos — se o problema
        continuar, volte ao início e procure outra vez.
      </p>
      <button type="button" onClick={() => reset()}>Tentar de novo</button>
      <p><a href="/">Voltar ao início</a></p>
      {error.digest ? <small>Referência: {error.digest}</small> : null}
    </main>
  )
}
