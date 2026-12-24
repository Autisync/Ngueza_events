'use server'

import { redirect } from 'next/navigation'
import { requireProfile } from '@/lib/auth'
import { isUuid } from '@/lib/safe'
import { parseLaunchDay, parseLaunchReason, parsePlanInput } from '@/lib/subscription-labels'
import { assignPlan, createPlan, setLaunchDay, setPlanActive, updatePlan } from '@/lib/subscriptions'

/** Plain server actions (slice 72): the subscription screens work without
 *  JavaScript. Nothing here charges anyone. */
const BACK = '/admin/subscricoes'

export async function doSetLaunchDay(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const day = parseLaunchDay(formData.get('day'))
  if (!day) redirect(`${BACK}?erro=dia#lancamento`)
  const expectedRaw = String(formData.get('expected') ?? '')
  const expected = expectedRaw === '' ? null : parseLaunchDay(expectedRaw)
  if (expectedRaw !== '' && !expected) redirect(`${BACK}#lancamento`)
  // A move (a date was already set) needs a reason; the first setting does not.
  const reason = expected ? parseLaunchReason(formData.get('reason')) : null
  if (expected && !reason) redirect(`${BACK}?erro=motivo#lancamento`)
  // The first setting is confirmed with a checkbox: it starts every
  // parceiro's free months.
  if (!expected && formData.get('confirm') !== 'on') redirect(`${BACK}?erro=confirmar#lancamento`)
  const result = await setLaunchDay(admin.id, { expected, day, reason })
  redirect(result === 'ok' ? `${BACK}?feito=lancamento#lancamento`
    : result === 'unchanged' ? `${BACK}#lancamento`
    : result === 'stale' ? `${BACK}?erro=mudou#lancamento`
    : result === 'needs_reason' ? `${BACK}?erro=motivo#lancamento`
    : `${BACK}?erro=dia#lancamento`)
}

const planFields = (formData: FormData) => ({
  name: formData.get('name'),
  price: formData.get('price'),
  period: formData.get('period'),
  active: true,
})

export async function doCreatePlan(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const parsed = parsePlanInput(planFields(formData))
  if (!parsed.ok) redirect(`${BACK}?erro=plano_${parsed.field}#planos`)
  const result = await createPlan(admin.id, parsed.plan)
  redirect(result === 'ok' ? `${BACK}?feito=plano#planos` : `${BACK}?erro=plano_nome_usado#planos`)
}

export async function doUpdatePlan(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const planId = String(formData.get('planId') ?? '')
  if (!isUuid(planId)) redirect(BACK)
  const parsed = parsePlanInput(planFields(formData))
  if (!parsed.ok) redirect(`${BACK}?erro=plano_${parsed.field}#planos`)
  const { name, priceMinor, periodMonths } = parsed.plan
  const result = await updatePlan(admin.id, planId, { name, priceMinor, periodMonths })
  redirect(result === 'ok' ? `${BACK}?feito=plano#planos` : `${BACK}?erro=plano_nome_usado#planos`)
}

export async function doTogglePlan(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const planId = String(formData.get('planId') ?? '')
  if (!isUuid(planId)) redirect(BACK)
  await setPlanActive(admin.id, planId, formData.get('active') === 'true')
  redirect(`${BACK}?feito=plano#planos`)
}

export async function doAssignPlan(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect(BACK)
  const raw = String(formData.get('planId') ?? '')
  if (raw !== '' && !isUuid(raw)) redirect(`${BACK}/${providerId}`)
  const result = await assignPlan(admin.id, providerId, raw === '' ? null : raw)
  redirect(`${BACK}/${providerId}?${result === 'ok' ? 'feito=plano' : 'erro=retirado'}`)
}
