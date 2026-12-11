'use server'

import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { claimsOf } from '@/lib/db'
import { clientIp } from '@/lib/rate-limit'
import { confirmVisitorReport, requestVisitorReport, fileAccountReport, TOKEN_PATTERN } from '@/lib/reports'
import { SENT_TO_COOKIE, parseReportForm, reportHref, targetFromParam } from '@/lib/report-labels'

/**
 * Reports (slice 58) — plain server actions, JavaScript optional. Outcomes
 * round-trip through the query string; the only personal datum the next
 * page shows (the visitor's email) travels in a short-lived httpOnly
 * cookie instead, never in a URL.
 */

const back = (tipo: string, id: string, r: string) => {
  const target = targetFromParam(tipo)
  return target ? `${reportHref(target, id)}&r=${r}#denunciar` : `/denunciar?r=${r}`
}

export async function doReport(formData: FormData): Promise<void> {
  const tipo = String(formData.get('tipo') ?? '')
  const id = String(formData.get('id') ?? '')
  const profile = await currentProfile()
  const parsed = parseReportForm({
    tipo, id,
    motivo: formData.get('motivo') ?? undefined,
    detalhe: formData.get('detalhe') ?? undefined,
    email: formData.get('email') ?? undefined,
  }, !profile)
  if (!parsed.ok) redirect(back(tipo, id, parsed.error === 'alvo' ? 'indisponivel' : `erro_${parsed.error}`))

  const ip = clientIp(await headers())
  if (profile) {
    // Told, not refused silently: the page explains how to confirm.
    if (!profile.emailVerified) redirect(back(tipo, id, 'verificar'))
    const outcome = await fileAccountReport(claimsOf(profile), parsed.form, { ip })
    redirect(back(tipo, id, {
      filed: 'enviada', duplicate: 'duplicada', unverified: 'verificar',
      invalid_target: 'indisponivel', limit: 'limite',
    }[outcome]))
  }

  const outcome = await requestVisitorReport({ ...parsed.form, email: parsed.form.email! }, { ip })
  if (outcome === 'pending') {
    ;(await cookies()).set(SENT_TO_COOKIE, parsed.form.email!, {
      httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
      path: '/denunciar', maxAge: 10 * 60,
    })
  }
  redirect(back(tipo, id, {
    pending: 'pendente', duplicate: 'duplicada', invalid_target: 'indisponivel', limit: 'limite',
  }[outcome]))
}

/**
 * Confirming happens on a button press, not on opening the link: mail
 * scanners and link previews open every URL in an email, and would
 * otherwise file reports nobody confirmed (as with the newsletter).
 */
export async function doConfirmReport(formData: FormData): Promise<void> {
  const token = String(formData.get('token') ?? '')
  const outcome = TOKEN_PATTERN.test(token) ? await confirmVisitorReport(token) : 'unknown'
  redirect(`/denunciar/confirmar?token=${encodeURIComponent(token)}&r=${outcome}`)
}
