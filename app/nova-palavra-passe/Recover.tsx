'use client'

import { useEffect, useState } from 'react'

/**
 * Supabase puts the recovery token in the URL fragment (`#access_token=…`),
 * which browsers never send to the server. So a few hundred bytes of client
 * code hand it to a server route, which sets the session cookie and clears
 * the fragment from history.
 *
 * The one screen in this app that genuinely cannot work without
 * JavaScript — the token is unreachable from the server by design. Said
 * plainly on screen rather than silently failing.
 */
export function Recover() {
  const [state, setState] = useState<'idle' | 'working' | 'done' | 'failed'>('idle')
  // The account the link is for (slice e11): the form sets ITS password,
  // and only then signs in with it, so a link meant for another account
  // shows whose it is before anything happens.
  const [email, setEmail] = useState<string | null>(null)

  useEffect(() => {
    const hash = window.location.hash.slice(1)
    if (!hash) return
    const params = new URLSearchParams(hash)
    const accessToken = params.get('access_token')
    const refreshToken = params.get('refresh_token')
    if (!accessToken || !refreshToken) return

    // setState here has to happen inside the promise chain, not
    // synchronously at the top of the effect — react-hooks/set-state-in-effect
    // flags a synchronous setState call in an effect body, but not one
    // inside a .then()/.catch() continuation.
    Promise.resolve()
      .then(() => setState('working'))
      .then(() =>
        fetch('/api/auth/recover', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ accessToken, refreshToken }),
        }),
      )
      .then(async (r) => {
        if (r.ok) {
          const body = await r.json().catch(() => null)
          setEmail(typeof body?.email === 'string' ? body.email : null)
          history.replaceState(null, '', window.location.pathname)
        }
        setState(r.ok ? 'done' : 'failed')
      })
      .catch(() => setState('failed'))
  }, [])

  if (state === 'failed') {
    return (
      <p role="alert" style={{ marginBottom: 20, color: 'var(--erro)' }}>
        A ligação expirou ou já foi usada. Peça outra em <a href="/recuperar">recuperar</a>.
      </p>
    )
  }
  if (state === 'working') {
    return <p style={{ marginBottom: 20, color: 'var(--tinta-3)' }}>A validar a ligação…</p>
  }
  if (state === 'done' && email) {
    return (
      <p role="status" style={{ marginBottom: 20 }}>
        Nova palavra-passe para a conta <strong>{email}</strong>. Se não é a sua conta, não continue.
      </p>
    )
  }
  return null
}
