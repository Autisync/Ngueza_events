'use server'

import { redirect } from 'next/navigation'
import { requireProfile } from '@/lib/auth'
import { createPriceUnit, priceUnitInput, setPriceUnitActive, updatePriceUnit } from '@/lib/price-units'

/** Plain server actions: managing price units works without JavaScript. */
const BACK = '/admin/unidades'

const fields = (formData: FormData) => ({
  slug: String(formData.get('slug') ?? ''),
  label: String(formData.get('label') ?? ''),
  plural: String(formData.get('plural') ?? ''),
  countsPeople: formData.get('countsPeople') === 'on',
  sortOrder: String(formData.get('sortOrder') ?? '100') || '100',
})

export async function doCreatePriceUnit(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const parsed = priceUnitInput.safeParse(fields(formData))
  if (!parsed.success) redirect(`${BACK}?erro=${String(parsed.error.issues[0]?.path[0] ?? 'dados')}`)
  const result = await createPriceUnit(admin.id, parsed.data)
  redirect(result === 'ok' ? `${BACK}?guardado=1` : `${BACK}?erro=slug_taken`)
}

export async function doUpdatePriceUnit(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const parsed = priceUnitInput.safeParse(fields(formData))
  if (!parsed.success) redirect(`${BACK}?erro=${String(parsed.error.issues[0]?.path[0] ?? 'dados')}`)
  const { slug, ...rest } = parsed.data
  await updatePriceUnit(admin.id, slug, rest)
  redirect(`${BACK}?guardado=1`)
}

export async function doTogglePriceUnit(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const slug = String(formData.get('slug') ?? '')
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) redirect(BACK)
  await setPriceUnitActive(admin.id, slug, String(formData.get('active') ?? '') === 'true')
  redirect(`${BACK}?guardado=1`)
}
