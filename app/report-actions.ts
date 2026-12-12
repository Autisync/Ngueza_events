'use server'

import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { after } from 'next/server'
import { currentProfile } from '@/lib/auth'
import { claimsOf } from '@/lib/db'
import { clientIp } from '@/lib/rate-limit'
import { confirmVisitorReport, requestVisitorReport, fileAccountReport, TOKEN_PATTERN } from '@/lib/reports'
import {
  DRAFT_COOKIE, SENT_TO_COOKIE, encodeReportDraft, parseReportForm, reportHref, targetFromParam,
} from '@/lib/report-labels'

/**
 * Reports (slice 58) — plain server actions, JavaScript optional. Outcomes
 * round-trip through the query string; what is personal (the visitor's
 * email, and after an error what was typed) travels in short-lived
 * httpOnly cookies instead, never in a URL.
 */

/** The outcomes that show the form again, with an error above it. */
const BACK_TO_FORM = new Set(['erro_motivo', 'erro_detalhe', 'erro_email', 'limite'])

// Only the form has #denunciar. An outcome page has no such element, and
// with the anchor in the URL the client router kept the scroll position
// of the submit button, leaving the outcome's heading above the screen.
const back = (tipo: string, id: string, r: string) => {
  const target = targetFromParam(tipo)
  const anchor = BACK_TO_FORM.has(r) ? '#denunciar' : ''
  return target ? `${reportHref(target, id)}&r=${r}${anchor}` : `/denunciar?r=${r}`
}

const COOKIE = {
  httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
  path: '/denunciar', maxAge: 10 * 60,
} as const

export async function doReport(formData: FormData): Promise<void> {
  const tipo = String(formData.get('tipo') ?? '')
  const id = String(formData.get('id') ?? '')
  const field = (name: string) => {
    const v = formData.get(name)
    return typeof v === 'string' ? v : ''
  }
  const jar = await cookies()
  // Back to the form keeps what was typed (DRAFT_COOKIE); anything else
  // drops it, so it never fills in a later report.
  const finish = (r: string): never => {
    if (BACK_TO_FORM.has(r)) {
      jar.set(DRAFT_COOKIE, encodeReportDraft({
        tipo, id, motivo: field('motivo'), detalhe: field('detalhe'), email: field('email'),
      }), COOKIE)
    } else {
      jar.delete({ name: DRAFT_COOKIE, path: COOKIE.path })
    }
    redirect(back(tipo, id, r))
  }

  const profile = await currentProfile()
  const parsed = parseReportForm({
    tipo, id,
    motivo: formData.get('motivo') ?? undefined,
    detalhe: formData.get('detalhe') ?? undefined,
    email: formData.get('email') ?? undefined,
  }, !profile)
  if (!parsed.ok) return finish(parsed.error === 'alvo' ? 'indisponivel' : `erro_${parsed.error}`)

  const ip = clientIp(await headers())
  if (profile) {
    // Told, not refused silently: the page explains how to confirm.
    if (!profile.emailVerified) return finish('verificar')
    const outcome = await fileAccountReport(claimsOf(profile), parsed.form, { ip })
    return finish({
      filed: 'enviada', duplicate: 'duplicada', unverified: 'verificar',
      invalid_target: 'indisponivel', limit: 'limite',
    }[outcome])
  }

  // The confirmation mail goes after the response (after()), so a fresh
  // mailbox and a spent one answer in the same time (lib/reports.ts).
  const outcome = await requestVisitorReport({ ...parsed.form, email: parsed.form.email! }, { ip, defer: after })
  if (outcome === 'pending') jar.set(SENT_TO_COOKIE, parsed.form.email!, COOKIE)
  return finish({ pending: 'pendente', invalid_target: 'indisponivel', limit: 'limite' }[outcome])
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
