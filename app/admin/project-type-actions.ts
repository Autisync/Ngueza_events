'use server'

import { redirect } from 'next/navigation'
import { requireProfile } from '@/lib/auth'
import { isUuid } from '@/lib/safe'
import { NEED_KINDS, saveEventType, saveEventTypeNeed, saveTemplateQuestion, type AdminOutcome, type NeedKind } from '@/lib/projects'
import { percentToBp } from '@/lib/project-math'

/** Managing project templates, their questions and needs (slices 50, 57b).
 *  Plain server actions. Every form posts every field it shows. */
const BACK = '/admin/modelos'

const text = (fd: FormData, key: string, max: number) => String(fd.get(key) ?? '').trim().slice(0, max)

function wholeIn(raw: string, min: number, max: number): number | null {
  if (!/^\d{1,4}$/.test(raw.trim())) return null
  const n = Number(raw.trim())
  return n >= min && n <= max ? n : null
}

/** The error key the page explains: a rule the database named, a repeated
 *  name, or the form's own "check the data" message. */
const RULE_KEY: Record<string, string> = {
  project_type_needs_limit: 'cheio',
  project_type_needs_predecessor: 'antes',
  project_type_needs_question: 'pergunta-outra',
  project_types_group_needs: 'grupo-necessidades',
  project_types_group_projects: 'grupo-projectos',
  project_types_parent_group: 'pai',
  project_types_group_is_root: 'grupo-raiz',
  project_types_default_day: 'data-fixa',
}

/** Back to the list, or to the model that was open (slice 92). */
function back(result: string, typeId: string | null): string {
  return typeId && isUuid(typeId) ? `${BACK}?abrir=${typeId}&${result}#tipo-${typeId}` : `${BACK}?${result}`
}

function done(outcome: AdminOutcome, typeId: string | null, fallback: string): never {
  if (outcome === 'ok') redirect(back('guardado=1', typeId))
  const key = outcome === 'duplicate' ? 'repetido' : (RULE_KEY[outcome] ?? fallback)
  redirect(back(`erro=${key}`, typeId))
}

/** Days in a month, February counted as 29: "29-02" is a fixed date that
 *  falls on 28 Fev in the other years. */
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

export async function doSaveEventType(fd: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const id = text(fd, 'id', 40) || null
  const name = text(fd, 'nome', 60)
  const order = wholeIn(text(fd, 'ordem', 4) || '0', 0, 9999)
  if (name.length < 2 || order === null || (id && !isUuid(id))) redirect(back('erro=dados', id))
  // "25-12" → day 25, month 12; blank is none.
  const fixed = text(fd, 'dataFixa', 5)
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(fixed)
  const day = m ? Number.parseInt(m[1]!, 10) : null
  const month = m ? Number.parseInt(m[2]!, 10) : null
  if (fixed && (!m || !day || !month || month > 12 || day > DAYS_IN_MONTH[month - 1]!)) {
    redirect(back('erro=data-fixa', id))
  }
  const parentId = text(fd, 'pai', 40) || null
  if (parentId && !isUuid(parentId)) redirect(back('erro=dados', id))
  const outcome = await saveEventType(admin.id, {
    id, name, description: text(fd, 'descricao', 200) || null, sortOrder: order,
    isActive: id ? fd.get('activo') === 'on' : true,
    isGroup: fd.get('grupo') === 'on',
    parentId,
    dateLabel: text(fd, 'rotuloData', 40) || null,
    peopleLabel: text(fd, 'rotuloPessoas', 40) || null,
    asksForWhom: fd.get('paraQuem') === 'on',
    defaultMonth: month, defaultDay: day,
    keywords: text(fd, 'palavras', 500) || null,
  })
  done(outcome, id, 'dados')
}

export async function doSaveEventTypeNeed(fd: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const id = text(fd, 'id', 40) || null
  const typeId = text(fd, 'tipo', 40)
  const name = text(fd, 'nome', 80)
  const categoryId = text(fd, 'categoria', 40) || null
  const share = percentToBp(text(fd, 'parte', 6) || '0')
  const weeks = wholeIn(text(fd, 'semanas', 3) || '0', 0, 104)
  const order = wholeIn(text(fd, 'ordem', 4) || '0', 0, 9999)
  const kindRaw = text(fd, 'tipoNecessidade', 10)
  const kind = (NEED_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as NeedKind) : undefined
  const qtyRaw = text(fd, 'quantidade', 20)
  // Thousandths per person: 1000 is one each, at most 1000 each (0056).
  const qtyParsed = qtyRaw && /^\d{1,7}$/.test(qtyRaw) ? Number.parseInt(qtyRaw, 10) : -1
  const qty = qtyRaw ? (qtyParsed <= 1_000_000 ? qtyParsed : -1) : null
  // "<question id>:sim" or ":nao"; blank is "always".
  const gate = text(fd, 'pergunta', 50)
  const [questionId, answer] = gate ? gate.split(':') : [null, null]
  const predecessorId = text(fd, 'antes', 40) || null
  if (!isUuid(typeId) || name.length < 2 || share === null || weeks === null || order === null
      || (id && !isUuid(id)) || (categoryId && !isUuid(categoryId)) || (qty !== null && qty < 0)
      || (questionId && !isUuid(questionId)) || (predecessorId && !isUuid(predecessorId))) {
    redirect(back('erro=necessidade', typeId))
  }
  const outcome = await saveEventTypeNeed(admin.id, {
    id, eventTypeId: typeId, name, categoryId, budgetShareBp: share, weeksBefore: weeks, sortOrder: order,
    isActive: id ? fd.get('activo') === 'on' : true,
    kind, qtyMilliPerPerson: qty, tip: text(fd, 'dica', 280) || null, isOptional: fd.get('opcional') === 'on',
    questionId: questionId || null, whenAnswer: questionId ? answer === 'sim' : null, predecessorId,
  })
  done(outcome, typeId, 'necessidade')
}

export async function doSaveQuestion(fd: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const id = text(fd, 'id', 40) || null
  const typeId = text(fd, 'tipo', 40)
  const prompt = text(fd, 'pergunta', 140)
  const order = wholeIn(text(fd, 'ordem', 4) || '0', 0, 9999)
  if (!isUuid(typeId) || prompt.length < 5 || order === null || (id && !isUuid(id))) {
    redirect(back('erro=pergunta', typeId))
  }
  const outcome = await saveTemplateQuestion(admin.id, {
    id, eventTypeId: typeId, prompt, sortOrder: order, isActive: id ? fd.get('activo') === 'on' : true,
  })
  done(outcome, typeId, 'pergunta')
}
