'use server'

import { redirect } from 'next/navigation'
import { requireProfile } from '@/lib/auth'
import { isUuid } from '@/lib/safe'
import { parseWeek, timeOffInput } from '@/lib/schedule-input'
import { addTimeOff, removeTimeOff, saveWeek } from '@/lib/schedule'

/**
 * «Horário e ausências» (slice 59a). Plain server actions: the page works
 * without JavaScript. Each redirects back to /painel/[id]/horario.
 */

const page = (providerId: string, serviceId: string | null, query: string, hash = '') =>
  `/painel/${providerId}/horario?${serviceId ? `servico=${serviceId}&` : ''}${query}${hash}`

/** Saves one scope's week, all or nothing. */
export async function doSaveWeek(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  const rawService = String(formData.get('serviceId') ?? '')
  const serviceId = isUuid(rawService) ? rawService : null

  const week = parseWeek((name) => {
    const v = formData.get(name)
    return v === null ? null : String(v)
  })
  if (!week.ok) redirect(page(providerId, serviceId, `erro=semana_${week.error}&dia=${week.weekday}`, '#semana'))

  const saved = await saveWeek(profile.id, providerId, serviceId, week.intervals)
  if (saved === 'not_allowed') redirect('/painel')
  redirect(page(providerId, serviceId, saved === 'ok' ? 'feito=semana' : 'erro=semana_dados', '#semana'))
}

export async function doAddTimeOff(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  const parsed = timeOffInput.safeParse({
    fromDate: String(formData.get('fromDate') ?? ''),
    fromTime: formData.get('fromTime'),
    toDate: String(formData.get('toDate') ?? ''),
    toTime: formData.get('toTime'),
    serviceId: formData.get('serviceId'),
    note: formData.get('note'),
  })
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? 'dados')
    redirect(page(providerId, null, `erro=ausencia_${field === 'toDate' ? 'ordem' : 'dados'}`, '#ausencias'))
  }
  const added = await addTimeOff(profile.id, providerId, parsed.data)
  if (!added.ok) {
    if (added.reason === 'not_allowed') redirect('/painel')
    redirect(page(providerId, null, `erro=ausencia_${added.reason}`, '#ausencias'))
  }
  redirect(page(providerId, null, `feito=ausencia&nova=${added.id}`, `#ausencia-${added.id}`))
}

export async function doRemoveTimeOff(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  const timeOffId = String(formData.get('timeOffId') ?? '')
  if (!isUuid(providerId) || !isUuid(timeOffId)) redirect('/painel')
  const removed = await removeTimeOff(profile.id, providerId, timeOffId)
  redirect(page(providerId, null, removed ? 'feito=ausencia_removida' : 'erro=ausencia_dados', '#ausencias'))
}
