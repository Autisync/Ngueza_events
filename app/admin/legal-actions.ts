'use server'

import { redirect } from 'next/navigation'
import { currentUser, requireProfile } from '@/lib/auth'
import { publishLegalDocument, saveLegalDraft, type AdminSession, type PublishRefusal } from '@/lib/legal'
import { effectiveFrom, isLegalKind, VERSION_LABEL, type LegalKind } from '@/lib/legal-docs'

/**
 * Legal documents in the admin area (slice 41b). Plain server actions:
 * save the draft, preview it (save, then show it rendered), review a
 * publication, confirm it. Every decision about writing and publishing is
 * made by the database (legal_drafts policies, publish_legal_document);
 * these only carry the form there, with the session's verified aal.
 */

const page = (kind: LegalKind, query: string) => `/admin/legal/${kind}${query}`

function kindOf(fd: FormData): LegalKind {
  const kind = String(fd.get('kind') ?? '')
  if (!isLegalKind(kind)) redirect('/admin/legal')
  return kind
}

/** The administrator, with the assurance level of the token lib/auth.ts verified. */
async function adminSession(): Promise<AdminSession> {
  const admin = await requireProfile('admin')
  return { id: admin.id, aal: (await currentUser())?.aal ?? 'aal1' }
}

export async function doSaveLegalDraft(fd: FormData): Promise<void> {
  const admin = await adminSession()
  const kind = kindOf(fd)
  const outcome = await saveLegalDraft(admin, kind, {
    title: String(fd.get('titulo') ?? ''),
    body: String(fd.get('texto') ?? ''),
  })
  if (outcome === 'too_long') redirect(page(kind, '?erro=longo'))
  if (outcome === 'forbidden') redirect(page(kind, '?erro=mfa-rascunho'))
  if (fd.get('accao') === 'previsualizar') redirect(page(kind, '?ver=previsualizar#previsualizacao'))
  redirect(page(kind, '?guardado=1'))
}

/** The version label and date, checked; or the page with the reason. */
function publication(fd: FormData, kind: LegalKind): { version: string; date: string; effectiveAt: Date | null } {
  const version = String(fd.get('versao') ?? '').trim()
  const date = String(fd.get('data') ?? '').trim()
  const back = (erro: string) =>
    redirect(page(kind, `?erro=${erro}&versao=${encodeURIComponent(version.slice(0, 40))}&data=${encodeURIComponent(date.slice(0, 10))}#publicar`))
  if (!VERSION_LABEL.test(version)) back('versao')
  const effectiveAt = effectiveFrom(date)
  if (effectiveAt === 'invalid') back('data')
  if (effectiveAt === 'past') back('passado')
  if (effectiveAt === 'too_far') back('longe')
  return { version, date, effectiveAt: effectiveAt as Date | null }
}

/** Step one: nothing is written; the page shows the text that would be published. */
export async function doReviewLegalPublication(fd: FormData): Promise<void> {
  await requireProfile('admin')
  const kind = kindOf(fd)
  const { version, date } = publication(fd, kind)
  redirect(page(kind, `?publicar=confirmar&versao=${encodeURIComponent(version)}&data=${date}#publicar`))
}

const PUBLISH_ERROR: Record<PublishRefusal, string> = {
  needs_mfa: 'mfa', forbidden: 'mfa', placeholder: 'marcadores', empty: 'vazio',
  backdated: 'passado', too_far: 'longe', version: 'versao', version_taken: 'versao-usada',
  same_instant: 'mesmo-momento', draft_changed: 'alterado',
}

/**
 * Step two: publish the draft, only if it is still the text shown at step
 * one (`impressao`, its fingerprint, carried by the confirmation form).
 */
export async function doPublishLegal(fd: FormData): Promise<void> {
  const admin = await adminSession()
  const kind = kindOf(fd)
  const { version, date, effectiveAt } = publication(fd, kind)
  const fingerprint = String(fd.get('impressao') ?? '')
  const outcome = await publishLegalDocument(admin, { kind, version, effectiveAt, fingerprint })
  if (!outcome.ok) {
    redirect(page(kind, `?erro=${PUBLISH_ERROR[outcome.reason]}&versao=${encodeURIComponent(version)}&data=${date}#publicar`))
  }
  redirect(page(kind, `?publicado=${encodeURIComponent(version)}#versoes`))
}
