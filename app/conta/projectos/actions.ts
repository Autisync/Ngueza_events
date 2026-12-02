'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { requireProfile } from '@/lib/auth'
import { parseMajor, type Minor } from '@/lib/money'
import { isUuid } from '@/lib/safe'
import { isItemStatus } from '@/lib/project-math'
import {
  activeEventTypes, addPlanItem, createPlan, planDetail, removePlanItem, saveAnswers, setPlanArchived, updatePlan,
  updatePlanItem, type PlanFields,
} from '@/lib/projects'

/**
 * Every answer goes back to a page whose data just changed. Without the
 * revalidation, a redirect that differs from the current address only by
 * its #anchor ("Marcar como tratado" twice) is a scroll, not a reload, and
 * the page keeps showing the old state.
 */
function go(url: string): never {
  revalidatePath('/conta', 'layout')
  redirect(url)
}

/**
 * The planner's forms (slice 50). Plain server actions, so planning works
 * without JavaScript; each one comes back to the page it was sent from,
 * with ?guardado=1 or ?erro=<what>.
 */

class Bad extends Error {
  constructor(readonly field: string) { super(field) }
}

const text = (fd: FormData, key: string, max: number): string =>
  String(fd.get(key) ?? '').trim().slice(0, max)

const optionalText = (fd: FormData, key: string, max: number): string | null => text(fd, key, max) || null

/** An amount as people type it ("1.500.000" or "1 500 000,50"); blank is none. */
function money(fd: FormData, key: string): Minor | null {
  const raw = text(fd, key, 40)
  if (!raw) return null
  try {
    const v = parseMajor(raw)
    if (v < 0n) throw new Bad(key)
    return v
  } catch {
    throw new Bad(key)
  }
}

/** A <input type="date"> value, YYYY-MM-DD; blank is none. */
function date(fd: FormData, key: string): string | null {
  const raw = text(fd, key, 10)
  if (!raw) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) throw new Bad(key)
  return raw
}

function whole(fd: FormData, key: string, min: number, max: number): number | null {
  const raw = text(fd, key, 12).replace(/\s|\./g, '')
  if (!raw) return null
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) throw new Bad(key)
  return n
}

function uuidOrNull(fd: FormData, key: string): string | null {
  const raw = text(fd, key, 40)
  if (!raw) return null
  if (!isUuid(raw)) throw new Bad(key)
  return raw
}

/** The template's Sim/Não questions, posted as `q_<question id>` = sim | nao.
 *  Unanswered ones are simply absent. */
function answersFrom(fd: FormData): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const [key, value] of fd.entries()) {
    if (!key.startsWith('q_')) continue
    const id = key.slice(2)
    if (isUuid(id) && (value === 'sim' || value === 'nao')) out[id] = value === 'sim'
  }
  return out
}

function planFields(fd: FormData, fallbackTitle: string): PlanFields {
  const title = text(fd, 'titulo', 120) || fallbackTitle
  if (title.length < 2) throw new Bad('titulo')
  return {
    title,
    eventDate: date(fd, 'data'),
    guestCount: whole(fd, 'convidados', 1, 100_000),
    locationId: uuidOrNull(fd, 'zona'),
    budgetMinor: money(fd, 'orcamento'),
    notes: optionalText(fd, 'notas', 2000),
  }
}

export async function doCreatePlan(fd: FormData): Promise<void> {
  const me = await requireProfile()
  const typeId = text(fd, 'tipo', 40)
  const type = (await activeEventTypes()).find((t) => t.id === typeId)
  const back = (erro: string) => `/conta/projectos/novo?erro=${erro}${type ? `&tipo=${type.slug}` : ''}`
  if (!type || type.isGroup) go(back('tipo'))

  let fields: PlanFields
  try {
    fields = planFields(fd, type.name)
  } catch (e) {
    go(back(e instanceof Bad ? e.field : 'dados'))
  }
  const made = await createPlan(me.id, type.id, fields, answersFrom(fd))
  if (!made.ok) go(back(made.reason === 'limit' ? 'limite' : 'dados'))
  go(`/conta/projectos/${made.id}?novo=1`)
}

export async function doUpdatePlan(fd: FormData): Promise<void> {
  const me = await requireProfile()
  const planId = text(fd, 'plano', 40)
  if (!isUuid(planId)) go('/conta/projectos')
  const back = `/conta/projectos/${planId}`
  let fields: PlanFields
  try {
    fields = planFields(fd, '')
  } catch (e) {
    go(`${back}?erro=${e instanceof Bad ? e.field : 'dados'}#detalhes`)
  }
  const done = await updatePlan(me.id, planId, fields)
  go(done.ok ? `${back}?guardado=1` : `${back}?erro=dados#detalhes`)
}

/** The template's questions, answered on the project page (0056). */
export async function doSaveAnswers(fd: FormData): Promise<void> {
  const me = await requireProfile()
  const planId = text(fd, 'plano', 40)
  if (!isUuid(planId)) go('/conta/projectos')
  const back = `/conta/projectos/${planId}`
  const done = await saveAnswers(me.id, planId, answersFrom(fd))
  go(done.ok ? `${back}?guardado=1#perguntas` : `${back}?erro=${done.reason === 'limit' ? 'limite_linhas' : 'dados'}#perguntas`)
}

export async function doArchivePlan(fd: FormData): Promise<void> {
  const me = await requireProfile()
  const planId = text(fd, 'plano', 40)
  const archive = text(fd, 'arquivar', 1) === '1'
  if (!isUuid(planId)) go('/conta/projectos')
  const done = await setPlanArchived(me.id, planId, archive)
  if (!done.ok) go(`/conta/projectos/${planId}?erro=${done.reason === 'limit' ? 'limite' : 'dados'}`)
  go(archive ? '/conta/projectos?arquivado=1' : `/conta/projectos/${planId}?guardado=1`)
}

export async function doAddItem(fd: FormData): Promise<void> {
  const me = await requireProfile()
  const planId = text(fd, 'plano', 40)
  if (!isUuid(planId)) go('/conta/projectos')
  const back = `/conta/projectos/${planId}`
  let input: { name: string; categoryId: string | null; estimateMinor: Minor | null; dueDate: string | null }
  try {
    const name = text(fd, 'nome', 80)
    if (name.length < 2) throw new Bad('nome')
    input = { name, categoryId: uuidOrNull(fd, 'categoria'), estimateMinor: money(fd, 'previsto'), dueDate: date(fd, 'ate') }
  } catch (e) {
    go(`${back}?erro=${e instanceof Bad ? e.field : 'dados'}#acrescentar`)
  }
  const added = await addPlanItem(me.id, planId, input)
  if (!added.ok) go(`${back}?erro=${added.reason === 'limit' ? 'limite_linhas' : 'dados'}#acrescentar`)
  go(`${back}?guardado=1#necessidade-${added.id}`)
}

export async function doUpdateItem(fd: FormData): Promise<void> {
  const me = await requireProfile()
  const planId = text(fd, 'plano', 40)
  const itemId = text(fd, 'linha', 40)
  if (!isUuid(planId) || !isUuid(itemId)) go('/conta/projectos')
  const back = `/conta/projectos/${planId}`
  const status = text(fd, 'estado', 10)
  let fields: Parameters<typeof updatePlanItem>[2]
  try {
    const name = text(fd, 'nome', 80)
    if (name.length < 2) throw new Bad('nome')
    if (!isItemStatus(status)) throw new Bad('estado')
    fields = {
      name, status,
      estimateMinor: money(fd, 'previsto'),
      actualMinor: money(fd, 'gasto'),
      dueDate: date(fd, 'ate'),
      bookingId: uuidOrNull(fd, 'reserva'),
      notes: optionalText(fd, 'notas', 500),
      // Only forms that show the fields send them; absent leaves them as they are.
      ...(fd.has('paraQuem') ? { forWhom: optionalText(fd, 'paraQuem', 60) } : {}),
      ...(fd.has('quantidade') ? { quantity: whole(fd, 'quantidade', 1, 100_000) } : {}),
    }
  } catch (e) {
    go(`${back}?erro=${e instanceof Bad ? e.field : 'dados'}&linha=${itemId}#necessidade-${itemId}`)
  }
  const done = await updatePlanItem(me.id, itemId, fields)
  if (!done.ok) {
    const key = { booking: 'reserva', invalid: 'dados', limit: 'limite_linhas', state: 'estado', not_allowed: 'dados' }[done.reason]
    go(`${back}?erro=${key}&linha=${itemId}#necessidade-${itemId}`)
  }
  go(`${back}?guardado=1#necessidade-${itemId}`)
}

/** One click from the list: "tratado" or back to "por tratar". */
export async function doToggleItem(fd: FormData): Promise<void> {
  const me = await requireProfile()
  const planId = text(fd, 'plano', 40)
  const itemId = text(fd, 'linha', 40)
  if (!isUuid(planId) || !isUuid(itemId)) go('/conta/projectos')
  const plan = await planDetail(me.id, planId)
  const item = plan?.items.find((i) => i.id === itemId)
  if (!item) go(`/conta/projectos/${planId}`)
  const toggled = await updatePlanItem(me.id, itemId, {
    name: item.name, status: item.status === 'done' || item.status === 'skipped' ? 'todo' : 'done',
    estimateMinor: item.estimateMinor, actualMinor: item.actualMinor, dueDate: item.dueDate,
    bookingId: item.booking?.id ?? null, notes: item.notes,
  })
  // "Afinal preciso" needs a place among the 60 lines.
  if (!toggled.ok) {
    go(`/conta/projectos/${planId}?erro=${toggled.reason === 'limit' ? 'limite_linhas' : 'dados'}#necessidade-${itemId}`)
  }
  go(`/conta/projectos/${planId}#necessidade-${itemId}`)
}

export async function doRemoveItem(fd: FormData): Promise<void> {
  const me = await requireProfile()
  const planId = text(fd, 'plano', 40)
  const itemId = text(fd, 'linha', 40)
  if (!isUuid(planId) || !isUuid(itemId)) go('/conta/projectos')
  await removePlanItem(me.id, itemId)
  go(`/conta/projectos/${planId}?guardado=1#necessidades`)
}
