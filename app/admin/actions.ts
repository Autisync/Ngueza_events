'use server'

import { CHECK_VIOLATION, claimsOf } from '@/lib/db'
import { redirect } from 'next/navigation'
import { requireProfile } from '@/lib/auth'
import { calendarDate, isUuid } from '@/lib/safe'
import { resolveSupportRequest } from '@/lib/support'
import { parseCancellationSettings, parseDisputeHours, setCancellationSettings, setDisputeResponseHours } from '@/lib/settings'
import { reviewCancellationFlag } from '@/lib/cancellations'
import { setSwitch } from '@/lib/switches'
import { addNote } from '@/lib/console'
import { FULFILMENT_MODELS, setServiceFulfilment, type FulfilmentModel } from '@/lib/admin'
import { endGrace } from '@/lib/document-requirements'
import {
  decideDocument, decidePayment, rejectProvider, reinstateProvider,
  setAccountStatus, suspendProvider, verifyProvider,
} from '@/lib/admin'
import { decideReport, restoreContent } from '@/lib/moderation'
import { hideChoice } from '@/lib/moderation-labels'

/** Plain server actions, so the queue works without JavaScript. */

const id = (f: FormData, k: string) => String(f.get(k) ?? '')
/** An id from a hidden field, or back to the dashboard: a tampered value
 *  must not reach a uuid cast and surface as a 500. */
const uuid = (f: FormData, k: string): string => {
  const v = id(f, k)
  if (!isUuid(v)) redirect('/admin')
  return v
}
const text = (f: FormData, k: string) => {
  const v = String(f.get(k) ?? '').trim()
  return v === '' ? undefined : v.slice(0, 1000)
}

export async function doVerify(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const providerId = uuid(formData, 'providerId')
  // The database refuses to verify until every required document is
  // accepted and unexpired (0044, 0068), and says which floor it hit.
  const refusal = await verifyProvider(admin.id, providerId).then(() => null, (error: unknown) => {
    const e = error as { code?: string; constraint?: string }
    if (e?.code === CHECK_VIOLATION) {
      return e.constraint === 'providers_verified_needs_documents' ? 'documentos_em_falta' : 'sem_documento_aceite'
    }
    throw error
  })
  redirect(`/admin/fornecedores/${providerId}?${refusal ? `erro=${refusal}#decisao` : 'feito=verificado'}`)
}

export async function doReject(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const providerId = uuid(formData, 'providerId')
  // A canned reason (its own submit button, see the review page) wins if
  // the free-text field was left blank — the common case needs zero
  // typing, the unusual one still gets a real explanation.
  const reason = text(formData, 'reasonText') ?? text(formData, 'reasonCanned')
  // A rejection the supplier cannot act on just produces a support email.
  if (!reason) redirect(`/admin/fornecedores/${providerId}?erro=motivo`)
  await rejectProvider(admin.id, providerId, reason)
  redirect(`/admin/fornecedores/${providerId}?feito=rejeitado`)
}

export async function doSuspend(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const providerId = uuid(formData, 'providerId')
  const reason = text(formData, 'reason')
  if (!reason) redirect(`/admin/fornecedores/${providerId}?erro=motivo`)
  await suspendProvider(admin.id, providerId, reason)
  redirect(`/admin/fornecedores/${providerId}?feito=suspenso`)
}

export async function doReinstate(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const providerId = uuid(formData, 'providerId')
  await reinstateProvider(admin.id, providerId)
  redirect(`/admin/fornecedores/${providerId}?feito=reactivado`)
}

export async function doDecideDocument(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const providerId = uuid(formData, 'providerId')
  const decision = id(formData, 'decision') === 'accepted' ? 'accepted' : 'rejected'
  const note = text(formData, 'noteText') ?? text(formData, 'noteCanned')
  // An optional last valid day, from a date field: anything else is no expiry.
  const validUntil = calendarDate(id(formData, 'validUntil')) ?? null
  await decideDocument(admin.id, uuid(formData, 'documentId'), decision, note, validUntil)
  redirect(`/admin/fornecedores/${providerId}#documentos`)
}

/** Ends one parceiro's grace (slice 54a): from now on it shows
 *  «Verificado» only with every required document accepted. */
export async function doEndGrace(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const providerId = uuid(formData, 'providerId')
  await endGrace(admin.id, providerId)
  redirect(`/admin/fornecedores/${providerId}?feito=regra#decisao`)
}

export async function doSetAccountStatus(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const providerId = uuid(formData, 'providerId')
  const status = id(formData, 'status') === 'suspended' ? 'suspended' : 'active'
  // The session's aal goes with it: an administrator's account needs aal2 (0060).
  // The reason is emailed to the person (slice 35b); lib refuses a blank one.
  const result = await setAccountStatus(claimsOf(admin), uuid(formData, 'profileId'), status,
                                        String(formData.get('reason') ?? ''))
  redirect(result.ok
    ? `/admin/fornecedores/${providerId}?feito=conta#conta`
    : `/admin/fornecedores/${providerId}?erro=conta_${result.reason}#conta`)
}

/**
 * Decides a report (slice 58c). Upholding a report of a listing, a review
 * or a photograph carries the administrator's choice, hide or keep; the
 * database refuses an upheld one without it and hides nothing for a
 * booking or a dismissal, whatever the form says.
 */
export async function doResolveReport(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const reportId = uuid(formData, 'reportId')
  const outcome = id(formData, 'outcome') === 'upheld' ? 'upheld' : 'dismissed'
  const hide = hideChoice(outcome, id(formData, 'targetType'), formData.get('hide'))
  const result = await decideReport(admin.id, reportId, outcome, { hide, note: text(formData, 'note') })
  if (!result.ok) {
    // Back to the card itself, with the message inside it: on a phone the
    // top of the page is several cards away.
    const erro = { choice_required: 'escolha', not_applicable: 'nada_a_esconder', retry: 'tentar_de_novo' }[result.reason]
    redirect(`/admin/denuncias?erro=${erro}&denuncia=${reportId}#denuncia-${reportId}`)
  }
  redirect(result.outcome === 'already_decided' ? '/admin/denuncias?erro=ja_decidida' : `/admin/denuncias?feito=${result.outcome}`)
}

/** Puts hidden content back (slice 58c): the audit log and the owner's
 *  notification come with it, from restore_content(). */
export async function doRestoreContent(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const outcome = await restoreContent(admin.id, uuid(formData, 'hideId'), text(formData, 'note'))
  redirect(`/admin/denuncias/escondidos?${outcome === 'restored' ? 'feito=reposto' : 'erro=ja_reposto'}`)
}

/** Marks a submission reviewed. Never moves money and never decides
 *  anything about the booking itself — the supplier still confirms that
 *  separately, from their own screen. */
export async function doDecidePayment(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const decision = id(formData, 'decision') === 'confirmed' ? 'confirmed' : 'failed'
  const decided = await decidePayment(admin.id, uuid(formData, 'paymentId'), decision)
  redirect(decided ? '/admin/pagamentos' : '/admin/pagamentos?erro=ja_decidido')
}


/** Marks a help request answered (slice 35). The answer itself is an
 *  email the team sends; this only takes it off the open queue. */
export async function doResolveSupport(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  await resolveSupportRequest(admin.id, uuid(formData, 'requestId'))
  redirect('/admin/apoio')
}


/** How long the team has to answer a help request opened by a refund
 *  dispute (slice 35b). Audited by the database (0067). */
export async function doSetDisputeHours(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const hours = parseDisputeHours(formData.get('hours'))
  if (hours === null) redirect('/admin/apoio?erro=prazo#prazo')
  await setDisputeResponseHours(admin.id, hours)
  redirect('/admin/apoio?feito=prazo#prazo')
}


/** Records that a cancellation flag was looked at (slice 47b, 0069). */
export async function doReviewCancellationFlag(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const flagId = id(formData, 'flagId')
  const done = await reviewCancellationFlag(admin.id, flagId, text(formData, 'note'))
  redirect(done ? '/admin/cancelamentos?feito=revisto' : '/admin/cancelamentos?erro=revisto')
}

/** The flag threshold, its window and the public minimum (0069). */
export async function doSetCancellationSettings(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const settings = parseCancellationSettings({
    threshold: formData.get('threshold'),
    windowDays: formData.get('windowDays'),
    publicMinBookings: formData.get('publicMinBookings'),
  })
  if (!settings) redirect('/admin/cancelamentos?erro=regras#regras')
  await setCancellationSettings(admin.id, settings)
  redirect('/admin/cancelamentos?feito=regras#regras')
}


/** Flips a kill switch (slice 37). Audited by the database (0039). */
export async function doSetSwitch(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const key = String(formData.get('key') ?? '')
  if (key !== 'bookings_paused' && key !== 'signups_paused') redirect('/admin')
  await setSwitch(admin.id, key, formData.get('on') === '1', text(formData, 'message') ?? null)
  redirect('/admin#interruptores')
}


/** An internal note on a booking, supplier or person (slice 38). */
export async function doAddNote(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const targetType = String(formData.get('targetType') ?? '')
  if (targetType !== 'booking' && targetType !== 'provider' && targetType !== 'profile') redirect('/admin/consola')
  const targetId = uuid(formData, 'targetId')
  await addNote(admin.id, targetType, targetId, String(formData.get('body') ?? ''))
  const back = String(formData.get('back') ?? '')
  redirect(back.startsWith('/admin/') ? back : '/admin/consola')
}

export async function doSetServiceFulfilment(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const providerId = String(formData.get('providerId') ?? '')
  const serviceId = String(formData.get('serviceId') ?? '')
  const model = String(formData.get('model') ?? '')
  const rawLimit = String(formData.get('limit') ?? '').trim()
  const limit = rawLimit === '' ? null : Number.parseInt(rawLimit, 10)
  if (!isUuid(providerId) || !isUuid(serviceId)) redirect('/admin')
  if (!(FULFILMENT_MODELS as readonly string[]).includes(model)
      || (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 1000))) {
    redirect(`/admin/fornecedores/${providerId}?erro=modo#servicos`)
  }
  const result = await setServiceFulfilment(admin.id, serviceId, model as FulfilmentModel, limit)
  if (result === 'in_use') redirect(`/admin/fornecedores/${providerId}?erro=modo_em_uso#servicos`)
  redirect(`/admin/fornecedores/${providerId}?feito=servico#servicos`)
}
