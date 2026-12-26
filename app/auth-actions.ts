'use server'

import * as Sentry from '@sentry/nextjs'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { optionalEnv, siteUrl } from '@/lib/env'
import {
  clearRecoverySession, currentUser, needsSignupAcceptance, readRecoverySession, readTokens, requestPasswordReset,
  signIn, signOutHere, signUp, storeSession, updatePassword, verifyAccessToken,
} from '@/lib/auth'
import { endMyOtherSessions } from '@/lib/sessions'
import { safeNext } from '@/lib/safe'
import { LIMITS, allow, allowAll, clientIp } from '@/lib/rate-limit'
import { pausedNotice } from '@/lib/switches'
import { recordSignupAcceptance } from '@/lib/legal'
import { acceptancePath } from '@/lib/signup-acceptance'

/**
 * Plain server actions bound to <form action={...}>, so every auth screen
 * works with JavaScript disabled. Errors round-trip through the query
 * string rather than client state.
 */

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  // Long rather than complex: length beats character classes, and a rule
  // people cannot satisfy pushes them to reuse a password they already have.
  password: z.string().min(10).max(200),
})

function site(h: Headers): string {
  const configured = optionalEnv('NEXT_PUBLIC_SITE_URL')
  if (configured) return siteUrl()
  // No configured origin: trust the request's own host rather than
  // emailing everyone a link to localhost.
  const host = h.get('host')
  return host ? `https://${host}` : siteUrl()
}

export async function doSignIn(formData: FormData): Promise<void> {
  const parsed = credentials.safeParse({
    email: formData.get('email') ?? '',
    password: formData.get('password') ?? '',
  })
  // The hidden field is attacker-controlled; `startsWith('/')` alone let
  // "//evil.example" through as an open redirect after sign-in.
  const next = safeNext(formData.get('next'))

  if (!parsed.success) redirect(`/entrar?erro=dados&next=${encodeURIComponent(next)}`)

  // Per visitor and per account (slice 33): guessing one person's
  // password from many addresses is caught by the second key.
  const ip = clientIp(await headers())
  if (!(await allowAll([[LIMITS.signInIp, ip], [LIMITS.signInEmail, parsed.data.email]]))) {
    redirect(`/entrar?erro=rate_limited&next=${encodeURIComponent(next)}`)
  }

  const result = await signIn(parsed.data.email, parsed.data.password, ip)
  if (!result.ok) {
    redirect(`/entrar?erro=${result.error}&next=${encodeURIComponent(next)}`)
  }
  await storeSession(result.session)
  // An account that has not yet accepted the terms and stated it is 18 or
  // over (created with Google, or before slice 41c) sees the one-time
  // screen first, carrying the whole destination.
  const user = await verifyAccessToken(result.session.accessToken)
  if (user && (await needsSignupAcceptance(user.id).catch(() => false))) redirect(acceptancePath(next))
  redirect(next)
}

export async function doSignUp(formData: FormData): Promise<void> {
  const parsed = credentials.safeParse({
    email: formData.get('email') ?? '',
    password: formData.get('password') ?? '',
  })
  // Where the visitor was going when we asked them to create an account
  // (a supplier's booking form, supplier registration). Losing it dropped
  // every booking funnel onto /conta.
  const next = safeNext(formData.get('next'))
  const back = next === '/conta' ? '' : `&next=${encodeURIComponent(next)}`
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0]
    redirect(`/criar-conta?erro=${field === 'password' ? 'palavra_passe_curta' : 'dados'}${back}`)
  }

  if (await pausedNotice('signups_paused')) redirect(`/criar-conta?erro=pausado${back}`)
  // Recorded against the versions in force (0042) once the account exists.
  if (formData.get('aceito') !== 'on') redirect(`/criar-conta?erro=aceitar${back}`)
  const ip = clientIp(await headers())
  if (!(await allow(LIMITS.signUpIp, ip))) redirect(`/criar-conta?erro=rate_limited${back}`)

  const fullName = String(formData.get('nome') ?? '').trim().slice(0, 120) || undefined
  const result = await signUp(parsed.data.email, parsed.data.password, fullName, ip)
  if (!result.ok) redirect(`/criar-conta?erro=${result.error}${back}`)
  if (result.userId) await recordSignupAcceptance(result.userId).catch((e) => console.error('legal acceptance', e))

  if (result.session) {
    await storeSession(result.session)
    redirect(next)
  }
  // Confirming happens in the email; the way back to what they were doing
  // waits on the next page (slice 43c, V1).
  redirect(`/criar-conta/confirmar${back ? `?${back.slice(1)}` : ''}`)
}

export async function doSignOut(): Promise<void> {
  await signOutHere()
  redirect('/')
}

export async function doRequestReset(formData: FormData): Promise<void> {
  const email = z.string().trim().toLowerCase().email().safeParse(formData.get('email') ?? '')
  if (email.success) {
    const h = await headers()
    const ip = clientIp(h)
    // Over the limit: send nothing, but answer exactly as if we had — a
    // different page would tell a stranger the limit was reached for
    // this address.
    if (await allowAll([[LIMITS.resetIp, ip], [LIMITS.resetEmail, email.data]])) {
      await requestPasswordReset(email.data, `${site(h)}/nova-palavra-passe`, ip)
    }
  }
  // The same destination either way. Telling a stranger whether an address
  // has an account is an enumeration oracle.
  redirect('/recuperar/enviado')
}

export async function doUpdatePassword(formData: FormData): Promise<void> {
  const password = z.string().min(10).max(200).safeParse(formData.get('password') ?? '')
  if (!password.success) redirect('/nova-palavra-passe?erro=palavra_passe_curta')

  // A recovery link's pair, held apart from the session (slice e11), or
  // else the signed-in session. The recovery pair becomes the session only
  // here, once its password is set: never merely by opening a link.
  const recovery = await readRecoverySession()
  const recoveryUser = recovery ? await verifyAccessToken(recovery.access) : null
  const { access: sessionAccess } = await readTokens()
  const access = recoveryUser ? recovery!.access : sessionAccess
  // currentUser(), not just the cookie: the session must still be alive.
  const user = recoveryUser ?? (sessionAccess ? await currentUser() : null)
  if (!access || !user) redirect('/nova-palavra-passe?erro=sessao')

  const ok = await updatePassword(access, password.data)
  if (!ok) redirect('/nova-palavra-passe?erro=falhou')
  if (recoveryUser) {
    await storeSession({ accessToken: recovery!.access, refreshToken: recovery!.refresh, expiresAt: recoveryUser.expiresAt })
    await clearRecoverySession()
  }
  // Whoever knew the old password may be signed in somewhere: a new
  // password ends every other session (slice 40b). This one stays.
  // Tried twice. If both fail the control must not fail silently: the
  // error is reported, and the person is told to end them by hand.
  let ended: number | null = null
  for (let attempt = 0; attempt < 2 && ended === null; attempt++) {
    ended = await endMyOtherSessions(user).catch((e) => {
      console.error('end other sessions after password change', e)
      if (attempt === 1) Sentry.captureException(e, { tags: { area: 'sessions' } })
      return null
    })
  }
  if (ended === null) redirect('/conta/perfil?atualizado=1&sessoes=falhou')
  redirect(`/conta/perfil?atualizado=1${ended > 0 ? `&terminadas=${ended}` : ''}`)
}
