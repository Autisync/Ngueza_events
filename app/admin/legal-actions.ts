'use server'

import { redirect } from 'next/navigation'
import { currentUser, requireProfile } from '@/lib/auth'
import { publishLegalDocument, saveLegalDraft } from '@/lib/legal'
import { effectiveFrom, isLegalKind, VERSION_LABEL, type LegalKind } from '@/lib/legal-docs'

/**
 * Legal documents in the admin area (slice 41b). Plain server actions:
 * save the draft, preview it (save, then show it rendered), review a
 * publication, confirm it. Every decision about publishing is made by the
 * database (publish_legal_document); these only carry the form there.
 */

const page = (kind: LegalKind, query: string) => `/admin/legal/${kind}${query}`

function kindOf(fd: FormData): LegalKind {
  const kind = String(fd.get('kind') ?? '')
  if (!isLegalKind(kind)) redirect('/admin/legal')
  return kind
}

export async function doSaveLegalDraft(fd: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const kind = kindOf(fd)
  const outcome = await saveLegalDraft(admin.id, kind, {
    title: String(fd.get('titulo') ?? ''),
    body: String(fd.get('texto') ?? ''),
  })
  if (outcome !== 'ok') redirect(page(kind, '?erro=longo'))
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
  return { version, date, effectiveAt: effectiveAt as Date | null }
}

/** Step one: nothing is written; the page shows what would be published. */
export async function doReviewLegalPublication(fd: FormData): Promise<void> {
  await requireProfile('admin')
  const kind = kindOf(fd)
  const { version, date } = publication(fd, kind)
  redirect(page(kind, `?publicar=confirmar&versao=${encodeURIComponent(version)}&data=${date}#publicar`))
}

const PUBLISH_ERROR: Record<string, string> = {
  needs_mfa: 'mfa', forbidden: 'mfa', placeholder: 'marcadores', empty: 'vazio',
  backdated: 'passado', version: 'versao', version_taken: 'versao-usada',
}

/** Step two: publish the saved draft. */
export async function doPublishLegal(fd: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const kind = kindOf(fd)
  const { version, date, effectiveAt } = publication(fd, kind)
  const aal = (await currentUser())?.aal ?? 'aal1'
  const outcome = await publishLegalDocument(admin.id, aal, { kind, version, effectiveAt })
  if (!outcome.ok) {
    redirect(page(kind, `?erro=${PUBLISH_ERROR[outcome.reason]}&versao=${encodeURIComponent(version)}&data=${date}#publicar`))
  }
  redirect(page(kind, `?publicado=${encodeURIComponent(version)}#versoes`))
}
