'use server'

import { redirect } from 'next/navigation'
import { requireProfile } from '@/lib/auth'
import { isUuid } from '@/lib/safe'
import {
  addRequirement, createKind, endGrace, kindInput, removeRequirement, requirementInput,
  setKindActive, updateKind,
} from '@/lib/document-requirements'

/** Plain server actions: /admin/documentos works without JavaScript. */
const BACK = '/admin/documentos'
const field = (f: FormData, k: string) => String(f.get(k) ?? '')

export async function doAddRequirement(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const parsed = requirementInput.safeParse({
    kind: field(formData, 'kind'),
    categoryId: field(formData, 'categoryId'),
    supplierType: field(formData, 'supplierType'),
  })
  if (!parsed.success) redirect(`${BACK}?erro=dados#pedidos`)
  const result = await addRequirement(admin.id, parsed.data)
  redirect(result === 'ok' ? `${BACK}?guardado=pedido#pedidos`
    : `${BACK}?erro=${result === 'duplicate' ? 'pedido_repetido' : 'dados'}#pedidos`)
}

export async function doRemoveRequirement(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const id = field(formData, 'id')
  if (!isUuid(id)) redirect(BACK)
  await removeRequirement(admin.id, id)
  redirect(`${BACK}?guardado=removido#pedidos`)
}

export async function doCreateKind(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const parsed = kindInput.safeParse({
    slug: field(formData, 'slug').trim(),
    name: field(formData, 'name'),
    hint: field(formData, 'hint'),
    sortOrder: field(formData, 'sortOrder') || '0',
  })
  if (!parsed.success) redirect(`${BACK}?erro=${String(parsed.error.issues[0]?.path[0] ?? 'dados')}#tipos`)
  const result = await createKind(admin.id, parsed.data)
  redirect(result === 'ok' ? `${BACK}?guardado=tipo#tipos` : `${BACK}?erro=slug_taken#tipos`)
}

export async function doUpdateKind(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const parsed = kindInput.safeParse({
    slug: field(formData, 'slug'),
    name: field(formData, 'name'),
    hint: field(formData, 'hint'),
    sortOrder: field(formData, 'sortOrder') || '0',
  })
  if (!parsed.success) redirect(`${BACK}?erro=${String(parsed.error.issues[0]?.path[0] ?? 'dados')}#tipos`)
  await updateKind(admin.id, parsed.data.slug, parsed.data)
  redirect(`${BACK}?guardado=tipo#tipos`)
}

export async function doToggleKind(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const slug = field(formData, 'slug')
  if (!/^[a-z0-9]+(_[a-z0-9]+)*$/.test(slug)) redirect(BACK)
  await setKindActive(admin.id, slug, field(formData, 'active') === 'true')
  redirect(`${BACK}?guardado=tipo#tipos`)
}

/** Applies the rule to every parceiro verified before it (slice 54a). Two
 *  steps on the page: the confirmation box must be ticked. */
export async function doApplyRule(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  if (field(formData, 'confirm') !== 'sim') redirect(`${BACK}?erro=confirmar#regra`)
  const n = await endGrace(admin.id)
  redirect(`${BACK}?aplicada=${n}#regra`)
}
