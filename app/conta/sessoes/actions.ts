'use server'

import { redirect } from 'next/navigation'
import { z } from 'zod'
import { clearSession, currentProfile } from '@/lib/auth'
import { endAllMySessions, endMyOtherSessions, endMySession } from '@/lib/sessions'

/**
 * Ending sessions from /conta/sessoes (slice 40b). Plain server actions
 * bound to <form action>, so the page works without JavaScript. The
 * database decides what may be ended: only the caller's own sessions.
 */

const BACK = '/conta/sessoes'

async function signedIn() {
  const profile = await currentProfile()
  if (!profile) redirect(`/entrar?next=${encodeURIComponent(BACK)}`)
  return profile
}

export async function doEndSession(formData: FormData): Promise<void> {
  const profile = await signedIn()
  // guid(), not uuid(): zod 4's uuid() insists on an RFC 4122 version
  // nibble, and the database, not the form, decides what a session id is.
  const id = z.guid().safeParse(formData.get('session'))
  if (!id.success) redirect(`${BACK}?erro=1`)
  // This device's own session is ended with "Terminar sessão" (/sair),
  // which also clears its cookies.
  if (id.data === profile.sessionId) redirect(`${BACK}?erro=1`)
  const ended = await endMySession(profile, id.data)
  redirect(ended ? `${BACK}?feito=uma` : `${BACK}?erro=1`)
}

export async function doEndOtherSessions(): Promise<void> {
  const profile = await signedIn()
  const n = await endMyOtherSessions(profile)
  redirect(`${BACK}?feito=outras&n=${n}`)
}

export async function doEndAllSessions(): Promise<void> {
  const profile = await signedIn()
  // Deleting the session rows kills their refresh tokens too, this
  // device's included; what is left here is the cookies.
  await endAllMySessions(profile)
  await clearSession()
  redirect('/entrar?sessoes=terminadas')
}
