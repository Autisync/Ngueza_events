import 'server-only'

import type { PoolClient } from 'pg'

import { assignableCategories, categoriesWithSupply, type CategoryOption } from '@/lib/categories'

import { asUser, asVisitor } from '@/lib/db'
import { isUuid } from '@/lib/safe'
import type { Minor } from '@/lib/money'
import type { PlanItemStatus } from '@/lib/project-math'

/**
 * The event planner (0046, slice 50).
 *
 * A client's plans run as that client, so RLS keeps them private: no
 * query here can see anyone else's plan, and none needs a WHERE clause to
 * be safe. Event types and their needs are public reference lists, read
 * as a visitor; administrators change them as themselves (audited by
 * `auth.uid()`, like every other admin decision).
 *
 * Dates cross as YYYY-MM-DD text (`::text`), never as a JS Date, which pg
 * would put at local midnight and shift by a day. Money crosses as bigint.
 */

const big = (v: unknown): Minor | null => (v === null || v === undefined ? null : BigInt(v as string))

// ---- templates and their needs ------------------------------------------------

/** What a need is (0056): booked on NGUEZA, bought (slice 64), a task, or
 *  arranged outside NGUEZA. A closed mechanic, like a status. */
export const NEED_KINDS = ['book', 'order', 'task', 'offline'] as const
export type NeedKind = (typeof NEED_KINDS)[number]

export interface EventTypeNeed {
  id: string
  eventTypeId: string
  name: string
  categoryId: string | null
  categorySlug: string | null
  categoryName: string | null
  budgetShareBp: number
  weeksBefore: number
  sortOrder: number
  isActive: boolean
  kind: NeedKind
  /** Thousandths per person (100 = one per ten people), or null. */
  qtyMilliPerPerson: number | null
  tip: string | null
  isOptional: boolean
  /** Applies only when this question was answered `whenAnswer`. */
  questionId: string | null
  whenAnswer: boolean | null
  predecessorId: string | null
}

export interface TemplateQuestion { id: string; prompt: string; sortOrder: number; isActive: boolean }

/** A template, or a group of templates (0056). Kept as EventType for the
 *  callers that predate Projects. */
export interface EventType {
  id: string
  slug: string
  name: string
  description: string | null
  sortOrder: number
  isActive: boolean
  parentId: string | null
  isGroup: boolean
  /** What the date means ("Data do casamento", "Prazo"); null: not asked. */
  dateLabel: string | null
  /** What the people count means ("Convidados"); null: not asked. */
  peopleLabel: string | null
  asksForWhom: boolean
  /** A fixed day of the year, as Natal on 25 Dez: month and day. */
  defaultMonth: number | null
  defaultDay: number | null
  keywords: string | null
  questions: TemplateQuestion[]
  needs: EventTypeNeed[]
}

const NEEDS_SQL = `
  select n.id, n.project_type_id, n.name, n.category_id, c.slug as category_slug, c.name as category_name,
         n.budget_share_bp, n.weeks_before, n.sort_order, n.is_active, n.kind, n.qty_milli_per_person,
         n.tip, n.is_optional, n.question_id, n.when_answer, n.predecessor_id
    from project_type_needs n
    left join categories c on c.id = n.category_id
   order by n.sort_order, n.name`

const QUESTIONS_SQL = `
  select id, project_type_id, prompt, sort_order, is_active from project_type_questions order by sort_order, prompt`

const TYPES_SQL = `
  select id, slug, name, description, sort_order, is_active, parent_id, is_group, date_label, people_label,
         asks_for_whom, default_month, default_day, keywords
    from project_types order by sort_order, name`

function assemble(types: any[], needs: any[], questions: any[]): EventType[] {
  return types.map((t) => ({
    id: t.id, slug: t.slug, name: t.name, description: t.description,
    sortOrder: t.sort_order, isActive: t.is_active,
    parentId: t.parent_id, isGroup: t.is_group, dateLabel: t.date_label, peopleLabel: t.people_label,
    asksForWhom: t.asks_for_whom, defaultMonth: t.default_month, defaultDay: t.default_day, keywords: t.keywords,
    questions: questions.filter((q) => q.project_type_id === t.id).map((q) => ({
      id: q.id, prompt: q.prompt, sortOrder: q.sort_order, isActive: q.is_active,
    })),
    needs: needs.filter((n) => n.project_type_id === t.id).map((n) => ({
      id: n.id, eventTypeId: n.project_type_id, name: n.name,
      categoryId: n.category_id, categorySlug: n.category_slug, categoryName: n.category_name,
      budgetShareBp: n.budget_share_bp, weeksBefore: n.weeks_before,
      sortOrder: n.sort_order, isActive: n.is_active, kind: n.kind, qtyMilliPerPerson: n.qty_milli_per_person,
      tip: n.tip, isOptional: n.is_optional, questionId: n.question_id, whenAnswer: n.when_answer,
      predecessorId: n.predecessor_id,
    })),
  }))
}

async function loadTemplates(c: PoolClient): Promise<EventType[]> {
  const [types, needs, questions] = [await c.query(TYPES_SQL), await c.query(NEEDS_SQL), await c.query(QUESTIONS_SQL)]
  return assemble(types.rows, needs.rows, questions.rows)
}

/** What the "new project" pages offer: active templates and groups with
 *  their active needs and questions (RLS hides retired ones from everyone
 *  but administrators). */
export async function activeEventTypes(): Promise<EventType[]> {
  return asVisitor(loadTemplates)
}

/**
 * The templates a person is offered when starting a projecto (slice 43c):
 * only those with at least one active need in a category somebody can be
 * found under, by the query the search pickers use (categoriesWithSupply).
 * A template whose every need has no supply (a Natal list before any shop
 * is listed) would hand over a plan with nothing to book. Groups stay; the
 * picker drops a group left empty. Run as the person: RLS decides which
 * listings count.
 */
export async function templatesWithSupply(userId: string): Promise<EventType[]> {
  return asUser(userId, async (c) => {
    const [all, supplied] = [await loadTemplates(c), await categoriesWithSupply(c)]
    return offeredTemplates(all, new Set(supplied.map((s) => s.id)))
  })
}

/** Groups, and templates with an active need in a supplied category. */
export function offeredTemplates(all: EventType[], supplied: ReadonlySet<string>): EventType[] {
  return all.filter((t) => t.isGroup
    || t.needs.some((n) => n.isActive && n.categoryId !== null && supplied.has(n.categoryId)))
}

/** /admin/modelos: everything, retired rows included. */
export async function allEventTypes(adminId: string): Promise<EventType[]> {
  return asUser(adminId, loadTemplates)
}

/** The groups with their templates, in order, for the template picker. */
export function groupTemplates(all: EventType[]): Array<{ group: EventType | null; templates: EventType[] }> {
  const groups = all.filter((t) => t.isGroup)
  const out = groups.map((g) => ({ group: g as EventType | null, templates: all.filter((t) => t.parentId === g.id && !t.isGroup) }))
  const loose = all.filter((t) => !t.isGroup && (t.parentId === null || !groups.some((g) => g.id === t.parentId)))
  if (loose.length) out.push({ group: null, templates: loose })
  return out.filter((g) => g.templates.length > 0)
}

export { nextDefaultDate } from '@/lib/project-math'

/** A template rule the database refused, by the name its guard gives. */
export const TEMPLATE_RULES = [
  'project_type_needs_limit', 'project_type_needs_predecessor', 'project_type_needs_question',
  'project_types_group_needs', 'project_types_group_projects', 'project_types_parent_group',
  'project_types_group_is_root', 'project_types_default_day',
] as const
export type TemplateRule = (typeof TEMPLATE_RULES)[number]

export type AdminOutcome = 'ok' | 'invalid' | 'duplicate' | 'not_allowed' | TemplateRule

function adminOutcome(error: unknown): AdminOutcome {
  const code = (error as { code?: string }).code
  const name = (error as { constraint?: string }).constraint
  if (code === '23514' && (TEMPLATE_RULES as readonly string[]).includes(name ?? '')) return name as TemplateRule
  if (code === '23505') return 'duplicate'
  if (code === '23514' || code === '23503' || code === '22P02' || code === '23502') return 'invalid'
  if (code === '42501') return 'not_allowed'
  throw error
}

export interface TemplateInput {
  id?: string | null
  name: string
  description?: string | null
  sortOrder?: number
  isActive?: boolean
  parentId?: string | null
  isGroup?: boolean
  dateLabel?: string | null
  peopleLabel?: string | null
  asksForWhom?: boolean
  defaultMonth?: number | null
  defaultDay?: number | null
  keywords?: string | null
}

export async function saveEventType(adminId: string, input: TemplateInput): Promise<AdminOutcome> {
  const args = [
    input.name.trim(), input.description?.trim() || null, input.sortOrder ?? 0,
    input.parentId || null, input.isGroup ?? false, input.dateLabel?.trim() || null,
    input.peopleLabel?.trim() || null, input.asksForWhom ?? false, input.defaultMonth ?? null,
    input.defaultDay ?? null, input.keywords?.trim() || null,
  ]
  try {
    const { rowCount } = await asUser(adminId, (c) =>
      input.id
        ? c.query(
            `update project_types
                set name = $2, description = $3, sort_order = $4, parent_id = $5, is_group = $6,
                    date_label = $7, people_label = $8, asks_for_whom = $9, default_month = $10,
                    default_day = $11, keywords = $12, is_active = $13
              where id = $1`,
            [input.id, ...args, input.isActive ?? true],
          )
        : c.query(
            // slugify() (0001) turns "Festa de finalistas" into festa-de-finalistas.
            `insert into project_types (slug, name, description, sort_order, parent_id, is_group, date_label,
                                        people_label, asks_for_whom, default_month, default_day, keywords)
             values (slugify($1), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            args,
          ),
    )
    return rowCount ? 'ok' : 'not_allowed'
  } catch (error) {
    return adminOutcome(error)
  }
}

export interface NeedInput {
  id?: string | null; eventTypeId: string; name: string; categoryId?: string | null
  budgetShareBp: number; weeksBefore: number; sortOrder?: number; isActive?: boolean
  kind?: NeedKind; qtyMilliPerPerson?: number | null; tip?: string | null; isOptional?: boolean
  questionId?: string | null; whenAnswer?: boolean | null; predecessorId?: string | null
}

export async function saveEventTypeNeed(adminId: string, input: NeedInput): Promise<AdminOutcome> {
  const gate = input.questionId ? (input.whenAnswer ?? true) : null
  const kind = input.kind ?? (input.categoryId ? 'book' : 'task')
  try {
    const { rowCount } = await asUser(adminId, (c) =>
      input.id
        ? c.query(
            `update project_type_needs
                set name = $2, category_id = $3, budget_share_bp = $4, weeks_before = $5,
                    sort_order = $6, is_active = $7, kind = $8, qty_milli_per_person = $9, tip = $10,
                    is_optional = $11, question_id = $12, when_answer = $13, predecessor_id = $14
              where id = $1`,
            [input.id, input.name.trim(), input.categoryId || null, input.budgetShareBp,
             input.weeksBefore, input.sortOrder ?? 0, input.isActive ?? true, kind,
             input.qtyMilliPerPerson ?? null, input.tip?.trim() || null, input.isOptional ?? false,
             input.questionId || null, gate, input.predecessorId || null],
          )
        : c.query(
            `insert into project_type_needs (project_type_id, name, category_id, budget_share_bp, weeks_before,
                                             sort_order, kind, qty_milli_per_person, tip, is_optional,
                                             question_id, when_answer, predecessor_id)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
            [input.eventTypeId, input.name.trim(), input.categoryId || null, input.budgetShareBp,
             input.weeksBefore, input.sortOrder ?? 0, kind, input.qtyMilliPerPerson ?? null,
             input.tip?.trim() || null, input.isOptional ?? false, input.questionId || null, gate,
             input.predecessorId || null],
          ),
    )
    return rowCount ? 'ok' : 'not_allowed'
  } catch (error) {
    return adminOutcome(error)
  }
}

export async function saveTemplateQuestion(
  adminId: string,
  input: { id?: string | null; eventTypeId: string; prompt: string; sortOrder?: number; isActive?: boolean },
): Promise<AdminOutcome> {
  try {
    const { rowCount } = await asUser(adminId, (c) =>
      input.id
        ? c.query(`update project_type_questions set prompt = $2, sort_order = $3, is_active = $4 where id = $1`,
                  [input.id, input.prompt.trim(), input.sortOrder ?? 0, input.isActive ?? true])
        : c.query(`insert into project_type_questions (project_type_id, prompt, sort_order) values ($1, $2, $3)`,
                  [input.eventTypeId, input.prompt.trim(), input.sortOrder ?? 0]),
    )
    return rowCount ? 'ok' : 'not_allowed'
  } catch (error) {
    return adminOutcome(error)
  }
}

export interface PreviewLine {
  needId: string; name: string; kind: NeedKind; categoryId: string | null; quantity: number | null
  estimateMinor: Minor | null; dueDate: string | null; tip: string | null; isOptional: boolean
}

/**
 * "Pré-visualizar" (0056): the lines a template gives for these answers,
 * people, date and budget, computed by the same function reconcile uses
 * (project_type_lines). Writes nothing: administrators cannot read
 * clients' projects, and a preview creates none.
 */
export async function previewTemplate(
  adminId: string, typeId: string,
  input: { answers: Record<string, boolean>; people: number | null; date: string | null; budgetMinor: Minor | null },
): Promise<PreviewLine[]> {
  if (!isUuid(typeId)) return []
  return asUser(adminId, async (c) => {
    const { rows } = await c.query(
      `select need_id, name, kind, category_id, quantity, estimate_minor::text as estimate_minor,
              due_date::text as due_date, tip, is_optional
         from project_type_lines($1, $2::jsonb, $3, $4::date, $5::bigint)`,
      [typeId, JSON.stringify(input.answers), input.people, input.date, input.budgetMinor?.toString() ?? null],
    )
    return rows.map((r: any) => ({
      needId: r.need_id, name: r.name, kind: r.kind, categoryId: r.category_id, quantity: r.quantity,
      estimateMinor: big(r.estimate_minor), dueDate: r.due_date, tip: r.tip, isOptional: r.is_optional,
    }))
  })
}

// ---- a client's plans --------------------------------------------------------

export interface PlanSummary {
  id: string
  title: string
  eventTypeId: string
  eventTypeName: string
  eventTypeSlug: string
  eventDate: string | null
  guestCount: number | null
  locationName: string | null
  budgetMinor: Minor | null
  estimatedMinor: Minor
  spentMinor: Minor
  itemsTotal: number
  itemsDone: number
  archivedAt: string | null
}

// Every selected column of p is grouped by name, not through its primary
// key: in slice 57 these tables are briefly reached through views with the
// old names, and a view has no primary key to group by.
const SUMMARY_SQL = `
  select p.id, p.title, p.project_type_id, t.name as type_name, t.slug as type_slug,
         p.target_date::text as target_date, p.people_count, l.name as location_name,
         p.budget_minor, p.archived_at,
         coalesce(sum(i.estimate_minor) filter (where i.status <> 'skipped'), 0) as estimated,
         coalesce(sum(i.actual_minor), 0)   as spent,
         (count(i.id) filter (where i.status <> 'skipped'))::int as items_total,
         (count(i.id) filter (where i.status = 'done'))::int as items_done
    from projects p
    join project_types t on t.id = p.project_type_id
    left join locations l on l.id = p.location_id
    left join project_items i on i.project_id = p.id`

function toSummary(r: any): PlanSummary {
  return {
    id: r.id, title: r.title, eventTypeId: r.project_type_id,
    eventTypeName: r.type_name, eventTypeSlug: r.type_slug,
    eventDate: r.target_date, guestCount: r.people_count, locationName: r.location_name,
    budgetMinor: big(r.budget_minor), estimatedMinor: BigInt(r.estimated), spentMinor: BigInt(r.spent),
    itemsTotal: r.items_total, itemsDone: r.items_done,
    archivedAt: r.archived_at ? new Date(r.archived_at).toISOString() : null,
  }
}

/** The client's plans: soonest first, undated after, newest of those first.
 *  At most 30 can be active (0046), so no pagination is needed. */
export async function myPlans(ownerId: string, opts: { archived?: boolean } = {}): Promise<PlanSummary[]> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query(
      `${SUMMARY_SQL}
        where p.owner_id = $1 and (p.archived_at is not null) = $2
        group by p.id, p.title, p.project_type_id, p.target_date, p.people_count, p.budget_minor,
                 p.archived_at, p.created_at, t.name, t.slug, l.name
        order by p.target_date nulls last, p.created_at desc
        limit 100`,
      [ownerId, Boolean(opts.archived)],
    )
    return rows.map(toSummary)
  })
}

export interface LinkedBooking {
  id: string
  status: string
  providerName: string
  providerSlug: string
  startsAt: string
  totalMinor: Minor | null
}

export interface PlanItem {
  id: string
  name: string
  categoryId: string | null
  categorySlug: string | null
  categoryName: string | null
  status: PlanItemStatus
  estimateMinor: Minor | null
  actualMinor: Minor | null
  dueDate: string | null
  notes: string | null
  sortOrder: number
  booking: LinkedBooking | null
  /** The template need it came from (0056), or null for one the person added. */
  needId: string | null
  kind: NeedKind
  quantity: number | null
  /** "Para quem": the owner's only. */
  forWhom: string | null
  tip: string | null
  /** Its need hangs on a question now answered the other way: shown as "Já
   *  não se aplica", never deleted (the person decides). */
  noLongerApplies: boolean
  /** Its date was brought forward because the time left is shorter than
   *  the plan's longest lead (0071): the page reads «Prioritário». Never a
   *  date the owner set by hand (due_date_by_hand). */
  compressed: boolean
}

export interface PlanDetail extends PlanSummary {
  locationId: string | null
  locationSlug: string | null
  notes: string | null
  items: PlanItem[]
  /** The owner's answers to the template's questions (0056). */
  answers: Record<string, boolean>
}

export async function planDetail(ownerId: string, planId: string): Promise<PlanDetail | null> {
  if (!isUuid(planId)) return null
  return asUser(ownerId, async (c) => {
    const head = await c.query(
      `${SUMMARY_SQL}
        where p.id = $1
        group by p.id, p.title, p.project_type_id, p.target_date, p.people_count, p.budget_minor,
                 p.archived_at, p.created_at, t.name, t.slug, l.name`,
      [planId],
    )
    if (!head.rows[0]) return null
    const extra = await c.query(
      `select p.location_id, l.slug as location_slug, p.notes
         from projects p left join locations l on l.id = p.location_id where p.id = $1`,
      [planId],
    )
    const answers = await c.query(`select question_id, answer from project_answers where project_id = $1`, [planId])
    const items = await c.query(
      `select i.id, i.name, i.category_id, c.slug as category_slug, c.name as category_name,
              i.status, i.estimate_minor, i.actual_minor, i.due_date::text as due_date, i.notes, i.sort_order,
              b.id as booking_id, b.status as booking_status, b.starts_at as booking_starts_at,
              b.total_minor as booking_total, pr.name as provider_name, pr.slug as provider_slug,
              i.need_id, i.quantity, i.for_whom, n.tip,
              coalesce(n.kind, case when i.category_id is null then 'task' else 'book' end) as kind,
              (n.question_id is not null and a.answer is distinct from n.when_answer) as no_longer_applies,
              coalesce(not i.due_date_by_hand and i.due_date > p.target_date - n.weeks_before * 7, false) as compressed
         from project_items i
         join projects p on p.id = i.project_id
         left join categories c on c.id = i.category_id
         left join bookings b on b.id = i.booking_id
         left join providers pr on pr.id = b.provider_id
         left join project_type_needs n on n.id = i.need_id
         left join project_answers a on a.project_id = i.project_id and a.question_id = n.question_id
        where i.project_id = $1
        order by i.due_date nulls last, i.sort_order, i.created_at`,
      [planId],
    )
    return {
      ...toSummary(head.rows[0]),
      locationId: extra.rows[0]?.location_id ?? null,
      locationSlug: extra.rows[0]?.location_slug ?? null,
      notes: extra.rows[0]?.notes ?? null,
      items: items.rows.map((r: any) => ({
        id: r.id, name: r.name, categoryId: r.category_id, categorySlug: r.category_slug,
        categoryName: r.category_name, status: r.status, estimateMinor: big(r.estimate_minor),
        actualMinor: big(r.actual_minor), dueDate: r.due_date, notes: r.notes, sortOrder: r.sort_order,
        booking: r.booking_id ? {
          id: r.booking_id, status: r.booking_status, providerName: r.provider_name,
          providerSlug: r.provider_slug, startsAt: new Date(r.booking_starts_at).toISOString(),
          totalMinor: big(r.booking_total),
        } : null,
        needId: r.need_id, kind: r.kind, quantity: r.quantity, forWhom: r.for_whom, tip: r.tip,
        noLongerApplies: Boolean(r.no_longer_applies),
        compressed: Boolean(r.compressed),
      })),
      answers: Object.fromEntries(answers.rows.map((a: any) => [a.question_id, a.answer])),
    }
  })
}

export type PlanOutcome =
  | { ok: true; id: string }
  | { ok: false; reason: 'invalid' | 'limit' | 'not_allowed' | 'state' | 'booking' }

function planFailure(error: unknown): { ok: false; reason: 'invalid' | 'limit' | 'not_allowed' | 'state' | 'booking' } {
  const e = error as { code?: string; constraint?: string }
  // The planner becomes Projects (slice 57): the caps keep their meaning
  // under new names, and this build must read both while the rename lands.
  if (e.code === '23514' && (e.constraint === 'projects_limit' || e.constraint === 'project_items_limit')) {
    return { ok: false, reason: 'limit' }
  }
  // "Não preciso" is for a template's line; a line the person added is removed.
  if (e.code === '23514' && (e.constraint === 'project_items_skip_template_only' || e.constraint === 'project_items_need_template')) {
    return { ok: false, reason: 'state' }
  }
  if (e.code === '23514' && e.constraint === 'project_items_own_booking') return { ok: false, reason: 'booking' }
  // A number past bigint (a budget of 40 digits) is bad data, not a crash.
  if (e.code === '22003') return { ok: false, reason: 'invalid' }
  if (e.code === '23514' || e.code === '23503' || e.code === '22P02' || e.code === '22007' || e.code === '22008') {
    return { ok: false, reason: 'invalid' }
  }
  if (e.code === '42501') return { ok: false, reason: 'not_allowed' }
  throw error
}

export interface PlanFields {
  title: string
  eventDate: string | null
  guestCount: number | null
  locationId: string | null
  budgetMinor: Minor | null
  notes: string | null
}

/** The answers a form posted, kept only for questions of this template. */
async function writeAnswers(c: PoolClient, projectId: string, answers: Record<string, boolean>): Promise<void> {
  for (const [questionId, answer] of Object.entries(answers)) {
    if (!isUuid(questionId)) continue
    await c.query(
      `insert into project_answers (project_id, question_id, answer) values ($1, $2, $3)
       on conflict (project_id, question_id) do update set answer = excluded.answer, answered_at = now()`,
      [projectId, questionId, answer],
    )
  }
}

/**
 * A new project, its answers, and its template's lines, in one transaction.
 * The lines come from project_reconcile (0056), the same computation the
 * administrator previews: each estimate is budget × share in bigint, each
 * "reservar até" the date minus the lead time, each quantity per person
 * rounded up; a need behind a question only when it was answered so.
 */
export async function createPlan(
  ownerId: string, eventTypeId: string, fields: PlanFields, answers: Record<string, boolean> = {},
): Promise<PlanOutcome> {
  if (!isUuid(eventTypeId)) return { ok: false, reason: 'invalid' }
  try {
    const id = await asUser(ownerId, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into projects (project_type_id, title, target_date, people_count, location_id, budget_minor, notes,
                               needs_seen_at)
         values ($1, $2, $3, $4, $5, $6, $7, null)
         returning id`,
        [eventTypeId, fields.title.trim(), fields.eventDate, fields.guestCount, fields.locationId,
         fields.budgetMinor?.toString() ?? null, fields.notes?.trim() || null],
      )
      const planId = rows[0]!.id
      await writeAnswers(c, planId, answers)
      await c.query(`select project_reconcile($1)`, [planId])
      return planId
    })
    return { ok: true, id }
  } catch (error) {
    return planFailure(error)
  }
}

/**
 * Edit a plan's details. A changed date re-dates every open template line
 * by the rule creation uses (project_due_date, 0071): its lead time, or,
 * when the longest lead no longer fits before the date, every lead
 * compressed in proportion from tomorrow. Lines already treated, lines
 * the owner added, and lines whose date the owner set by hand
 * (due_date_by_hand) keep their distance to the date. A plan that had no
 * date gets the same rule on the lines that still lack one.
 */
export async function updatePlan(ownerId: string, planId: string, fields: PlanFields): Promise<PlanOutcome> {
  if (!isUuid(planId)) return { ok: false, reason: 'invalid' }
  try {
    const updated = await asUser(ownerId, async (c) => {
      const before = await c.query<{ target_date: string | null; project_type_id: string }>(
        // "No key": a line added at the same moment checks this row's key
        // (FOR KEY SHARE) under the lines' lock, which reconcile then takes.
        `select target_date::text as target_date, project_type_id from projects where id = $1 for no key update`, [planId],
      )
      if (!before.rows[0]) return false
      await c.query(
        `update projects
            set title = $2, target_date = $3, people_count = $4, location_id = $5, budget_minor = $6, notes = $7
          where id = $1`,
        [planId, fields.title.trim(), fields.eventDate, fields.guestCount, fields.locationId,
         fields.budgetMinor?.toString() ?? null, fields.notes?.trim() || null],
      )
      const old = before.rows[0].target_date
      if (fields.eventDate && old !== fields.eventDate) {
        // By the need the line came from, not by its name: a line the person
        // renamed, or a need an administrator renamed, still gets its date.
        // A line with no need (made by an older build) falls back to the
        // need of the same name, as that build did. The longest lead is the
        // longest still open, so what is left is spread over the time left.
        const redated = await c.query<{ id: string }>(
          `with lines as (
             select i.id, i.due_date, n.weeks_before
               from project_items i
               join project_type_needs n
                 on n.id = i.need_id
                 or (i.need_id is null and n.project_type_id = $3 and n.name = i.name)
              where i.project_id = $1 and i.status in ('todo', 'doing') and not i.due_date_by_hand
           ), longest as (select max(weeks_before) as weeks from lines)
           update project_items i
              set due_date = project_due_date($2::date, l.weeks_before, longest.weeks,
                                              (now() at time zone 'Africa/Luanda')::date)
             from lines l, longest
            where i.id = l.id and ($4::boolean or l.due_date is null)
           returning i.id`,
          [planId, fields.eventDate, before.rows[0].project_type_id, old !== null],
        )
        if (old) {
          await c.query(
            `update project_items set due_date = due_date + ($2::date - $3::date)
              where project_id = $1 and due_date is not null and id <> all($4::uuid[])`,
            [planId, fields.eventDate, old, redated.rows.map((r) => r.id)],
          )
        }
      }
      // Lines the template now gives (a need added since) arrive; none twice.
      await c.query(`select project_reconcile($1)`, [planId])
      return true
    })
    return updated ? { ok: true, id: planId } : { ok: false, reason: 'not_allowed' }
  } catch (error) {
    return planFailure(error)
  }
}

export async function setPlanArchived(ownerId: string, planId: string, archived: boolean): Promise<PlanOutcome> {
  if (!isUuid(planId)) return { ok: false, reason: 'invalid' }
  try {
    const { rowCount } = await asUser(ownerId, (c) =>
      c.query(`update projects set archived_at = case when $2 then now() else null end where id = $1`,
              [planId, archived]),
    )
    return rowCount ? { ok: true, id: planId } : { ok: false, reason: 'not_allowed' }
  } catch (error) {
    // Restoring a 31st active plan meets the cap.
    return planFailure(error)
  }
}

export async function addPlanItem(
  ownerId: string, planId: string,
  input: { name: string; categoryId: string | null; estimateMinor: Minor | null; dueDate: string | null },
): Promise<PlanOutcome> {
  if (!isUuid(planId)) return { ok: false, reason: 'invalid' }
  try {
    const { rows } = await asUser(ownerId, (c) =>
      c.query<{ id: string }>(
        `insert into project_items (project_id, name, category_id, estimate_minor, due_date, sort_order)
         values ($1, $2, $3, $4, $5,
                 (select coalesce(max(sort_order), 0) + 10 from project_items where project_id = $1))
         returning id`,
        [planId, input.name.trim(), input.categoryId, input.estimateMinor?.toString() ?? null, input.dueDate],
      ),
    )
    return { ok: true, id: rows[0]!.id }
  } catch (error) {
    return planFailure(error)
  }
}

export interface ItemFields {
  name: string
  status: PlanItemStatus
  estimateMinor: Minor | null
  actualMinor: Minor | null
  dueDate: string | null
  bookingId: string | null
  notes: string | null
  /** "Para quem" (0056); undefined leaves it as it is. */
  forWhom?: string | null
  quantity?: number | null
}

export async function updatePlanItem(ownerId: string, itemId: string, fields: ItemFields): Promise<PlanOutcome> {
  if (!isUuid(itemId)) return { ok: false, reason: 'invalid' }
  try {
    const { rows } = await asUser(ownerId, (c) =>
      c.query<{ project_id: string }>(
        `update project_items
            set name = $2, status = $3, estimate_minor = $4, actual_minor = $5,
                due_date = $6, booking_id = $7, notes = $8,
                -- A date changed on the line's own form is the owner's
                -- from now on: re-dating by the rule leaves it (0071).
                due_date_by_hand = due_date_by_hand or $6::date is distinct from due_date,
                for_whom = case when $9 then $10 else for_whom end,
                quantity = case when $11 then $12::int else quantity end
          where id = $1
          returning project_id`,
        [itemId, fields.name.trim(), fields.status, fields.estimateMinor?.toString() ?? null,
         fields.actualMinor?.toString() ?? null, fields.dueDate, fields.bookingId, fields.notes?.trim() || null,
         fields.forWhom !== undefined, fields.forWhom?.trim() || null,
         fields.quantity !== undefined, fields.quantity ?? null],
      ),
    )
    return rows[0] ? { ok: true, id: rows[0].project_id } : { ok: false, reason: 'not_allowed' }
  } catch (error) {
    return planFailure(error)
  }
}

/**
 * A line the person added is deleted. A line from the template becomes
 * "Não preciso" (skipped) instead: deleted, the next reconcile would bring
 * it back.
 */
export async function removePlanItem(ownerId: string, itemId: string): Promise<PlanOutcome> {
  if (!isUuid(itemId)) return { ok: false, reason: 'invalid' }
  const { rows } = await asUser(ownerId, async (c) => {
    const skipped = await c.query<{ project_id: string }>(
      `update project_items set status = 'skipped' where id = $1 and need_id is not null returning project_id`, [itemId])
    if (skipped.rows[0]) return skipped
    return c.query<{ project_id: string }>(`delete from project_items where id = $1 returning project_id`, [itemId])
  })
  return rows[0] ? { ok: true, id: rows[0].project_id } : { ok: false, reason: 'not_allowed' }
}

/**
 * The owner answers the template's questions (Sim/Não); the lines the new
 * answers call for are added. A line whose question is now answered the
 * other way stays, flagged on the page: the person decides.
 */
export async function saveAnswers(
  ownerId: string, planId: string, answers: Record<string, boolean>,
): Promise<PlanOutcome> {
  if (!isUuid(planId)) return { ok: false, reason: 'invalid' }
  try {
    const found = await asUser(ownerId, async (c) => {
      const { rowCount } = await c.query(`select 1 from projects where id = $1`, [planId])
      if (!rowCount) return false
      await writeAnswers(c, planId, answers)
      await c.query(`select project_reconcile($1)`, [planId])
      return true
    })
    return found ? { ok: true, id: planId } : { ok: false, reason: 'not_allowed' }
  } catch (error) {
    return planFailure(error)
  }
}

/** The client's own bookings that a line can point at: everything still
 *  alive, newest event first. */
export async function linkableBookings(ownerId: string): Promise<LinkedBooking[]> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query(
      `select b.id, b.status, b.starts_at, b.total_minor, p.name as provider_name, p.slug as provider_slug
         from bookings b join providers p on p.id = b.provider_id
        where b.client_id = $1
          and b.status in ('requested', 'accepted', 'awaiting_payment', 'confirmed', 'completed')
        order by b.starts_at desc
        limit 50`,
      [ownerId],
    )
    return rows.map((r: any) => ({
      id: r.id, status: r.status, providerName: r.provider_name, providerSlug: r.provider_slug,
      startsAt: new Date(r.starts_at).toISOString(), totalMinor: big(r.total_minor),
    }))
  })
}

/** "Por tratar": the next lines across the client's active plans, by the
 *  date they should be booked. */
export interface NextNeed {
  itemId: string
  planId: string
  planTitle: string
  name: string
  status: PlanItemStatus
  dueDate: string | null
  categorySlug: string | null
}

export async function nextNeeds(ownerId: string, limit = 6): Promise<NextNeed[]> {
  return asUser(ownerId, async (c) => {
    const { rows } = await c.query(
      `select i.id, i.project_id, p.title as plan_title, i.name, i.status, i.due_date::text as due_date,
              c.slug as category_slug
         from project_items i
         join projects p on p.id = i.project_id
         left join categories c on c.id = i.category_id
        where p.owner_id = $1 and p.archived_at is null and i.status not in ('done', 'skipped')
        order by i.due_date nulls last, p.target_date nulls last, i.sort_order
        limit $2`,
      [ownerId, limit],
    )
    return rows.map((r: any) => ({
      itemId: r.id, planId: r.project_id, planTitle: r.plan_title, name: r.name,
      status: r.status, dueDate: r.due_date, categorySlug: r.category_slug,
    }))
  })
}

// ---- what things cost on NGUEZA ----------------------------------------------

export interface MarketPrice {
  minor: Minor
  /** The price unit's slug and label (price_units, 0050). */
  unit: string
  unitLabel: string
  /** Per person: the planner multiplies it by the guest count. */
  countsPeople: boolean
}

/**
 * The lowest public price per category, from published, verified, real
 * suppliers only (example profiles carry made-up prices, 0041). One per
 * category, preferring a price per event: comparing "5 000 Kz por pessoa"
 * with "300 000 Kz por evento" by size alone would be meaningless.
 */
export async function marketPrices(categoryIds: string[]): Promise<Map<string, MarketPrice>> {
  const ids = categoryIds.filter(isUuid)
  if (ids.length === 0) return new Map()
  return asVisitor(async (c) => {
    const { rows } = await c.query(
      `select distinct on (s.category_id) s.category_id, s.price_minor, s.price_unit,
              pu.label as unit_label, pu.counts_people
         from services s
         join providers p on p.id = s.provider_id
         join price_units pu on pu.slug = s.price_unit
        where s.category_id = any($1::uuid[])
          and s.is_active and s.price_mode in ('exact', 'from', 'range') and s.price_minor is not null
          and p.is_published and p.verification_status = 'verified' and not p.is_demo
        order by s.category_id, (s.price_unit = 'event') desc, s.price_minor`,
      [ids],
    )
    return new Map(rows.map((r: any) => [r.category_id, {
      minor: BigInt(r.price_minor), unit: r.price_unit, unitLabel: r.unit_label, countsPeople: r.counts_people,
    }]))
  })
}

// ---- what the forms offer ----------------------------------------------------

export interface Option {
  id: string
  slug: string
  name: string
}

/** Municipalities (the same list the search filters on) and the
 *  categories a need can point at: the assignable ones (0049), in
 *  vertical order. */
export async function planningOptions(): Promise<{ municipalities: Option[]; categories: CategoryOption[] }> {
  return asVisitor(async (c) => {
    const locs = await c.query<Option>(
      `select id, slug, name from locations where is_active and level = 'municipality' order by name`,
    )
    return { municipalities: locs.rows, categories: await assignableCategories(c) }
  })
}
