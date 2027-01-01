'use client'

import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { matchHelp, type HelpEntry } from '@/lib/help-search'
import styles from './ajuda.module.css'

/** Opens the question an address points at. Browsers do it themselves for
 *  an element inside a closed <details>; older ones only scroll. */
function reveal(id: string) {
  const answer = id ? document.getElementById(id) : null
  const details = answer?.closest('details')
  if (details) details.open = true
  return answer
}

/**
 * «Escreva a sua dúvida» (slice 90): the matching questions appear as the
 * person types. Without JavaScript it is a GET form, and the server draws
 * the same answers for ?q=. `children` are the common questions, shown
 * while nothing is typed.
 */
export function HelpSearch({ entries, initial, children }: { entries: HelpEntry[]; initial: string; children: ReactNode }) {
  const [query, setQuery] = useState(initial)
  const asked = query.trim() !== ''
  const hits = matchHelp(entries, query)

  useEffect(() => {
    const open = () => { reveal(decodeURIComponent(location.hash.slice(1))) }
    open()
    addEventListener('hashchange', open)
    return () => removeEventListener('hashchange', open)
  }, [])

  function submit(e: FormEvent) {
    const first = hits[0]
    if (!first) return
    e.preventDefault()
    reveal(first.id)
    location.hash = first.id
  }

  return (
    <>
      <form className={styles.search} role="search" method="get" action="/ajuda" onSubmit={submit}>
        <label className={styles.searchLabel} htmlFor="duvida">Escreva a sua dúvida</label>
        <input className={styles.searchInput} id="duvida" type="search" name="q" value={query} maxLength={120}
               onChange={(e) => setQuery(e.target.value)} placeholder="Ex.: o parceiro não responde" autoComplete="off" />
        <button className={styles.searchGo} type="submit">Procurar</button>
      </form>
      <div className={styles.found} aria-live="polite">
        {!asked ? children : hits.length ? (
          <ul className={styles.quick}>
            {hits.map((h) => <li key={h.id}><a href={`#${h.id}`} onClick={() => { reveal(h.id) }}>{h.q}</a></li>)}
          </ul>
        ) : (
          <p className={styles.none}>
            Não encontrámos essa dúvida aqui. <a href="#contacto">Escreva-nos</a> e respondemos por email.
          </p>
        )}
      </div>
    </>
  )
}
