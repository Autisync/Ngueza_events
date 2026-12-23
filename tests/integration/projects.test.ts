import { beforeAll, describe, expect, it } from 'vitest'
import { asSystem } from '@/lib/db'
import { requestBooking } from '@/lib/booking'
import {
  activeEventTypes, addPlanItem, createPlan, templatesWithSupply, linkableBookings, marketPrices, myPlans, nextNeeds, planDetail, removePlanItem, setPlanArchived, updatePlan, updatePlanItem, previewTemplate, saveAnswers,
} from '@/lib/projects'
import { addDays, dueDate, itemTiming, luandaToday } from '@/lib/project-math'

/**
 * Slice 50: a client plans an event. Creating a plan copies its type's
 * needs with estimates (budget × share, integer cêntimos) and "reservar
 * até" dates (event date − lead time); the plan is the client's alone.
 */

const JOAO = '40000000-0000-0000-0000-000000000091'
const ANA = '40000000-0000-0000-0000-000000000090'
const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const SALAO = '60000000-0000-0000-0000-000000000001'
const SALOES = '20000000-0000-0000-0000-000000000010'

// A far, random day so reruns never collide with an earlier run's rows.
const farDay = () => {
  const d = new Date(Date.UTC(2032, 0, 1) + Math.floor(Math.random() * 3000) * 86_400_000)
  return d.toISOString().slice(0, 10)
}

const minusDays = (ymd: string, days: number) => {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

async function aBookingFor(clientId: string): Promise<string> {
  const date = farDay()
  const made = await requestBooking(clientId, {
    providerId: HORIZONTE, resourceId: SALAO,
    startsAt: new Date(`${date}T09:00:00+01:00`), endsAt: new Date(`${date}T22:00:00+01:00`),
    clientPhone: '+244923000091', acceptsLegal: true,
  })
  if (!made.ok) throw new Error(`request failed: ${made.reason}`)
  return made.bookingId
}

// Earlier runs leave plans behind; archive them so the 30-active-plan cap
// (0046) never decides whether this file passes.
beforeAll(async () => {
  await asSystem((c) => c.query(
    `update projects set archived_at = now() where owner_id = $1 and archived_at is null`, [JOAO]))
})

async function casamentoId(): Promise<string> {
  const types = await activeEventTypes()
  return types.find((t) => t.slug === 'casamento')!.id
}

describe('event types', () => {
  it('are reference rows, each needs list adding up to the whole budget', async () => {
    const types = await activeEventTypes()
    expect(types.map((t) => t.slug)).toEqual(expect.arrayContaining(['casamento', 'alambamento', 'conferencia']))
    // Templates that carry budget shares share out the whole budget; lists
    // (Natal, desejos) carry none, and groups hold no needs (0056).
    for (const t of types.filter((x) => !x.isGroup)) {
      const sum = t.needs.reduce((s, n) => s + n.budgetShareBp, 0)
      expect([0, 10_000]).toContain(sum)
    }
    const local = types.find((t) => t.slug === 'casamento')!.needs.find((n) => n.name === 'Local da festa')!
    expect(local).toMatchObject({ categorySlug: 'saloes-de-festas', budgetShareBp: 3000, weeksBefore: 26 })
  })
})

describe('a new plan', () => {
  it('copies its type\'s needs with estimates and booking deadlines', async () => {
    const date = farDay()
    const made = await createPlan(JOAO, await casamentoId(), {
      title: 'Casamento do João', eventDate: date, guestCount: 150, locationId: null,
      budgetMinor: 500_000_000n, notes: null,
    })
    expect(made.ok).toBe(true)
    if (!made.ok) return

    const plan = (await planDetail(JOAO, made.id))!
    expect(plan.items).toHaveLength(12)
    const local = plan.items.find((i) => i.name === 'Local da festa')!
    expect(local.estimateMinor).toBe(150_000_000n)            // 30 % of 5 000 000 Kz
    expect(local.dueDate).toBe(minusDays(date, 26 * 7))
    expect(local.categorySlug).toBe('saloes-de-festas')
    // The shares add up to 100 %, so the estimates add up to the budget.
    expect(plan.estimatedMinor).toBe(500_000_000n)
    expect(plan.spentMinor).toBe(0n)

    const mine = await myPlans(JOAO)
    expect(mine.map((p) => p.id)).toContain(made.id)
  })

  it('without a budget or a date, the lines still come, unpriced and undated', async () => {
    const made = await createPlan(JOAO, await casamentoId(), {
      title: 'Ainda sem data', eventDate: null, guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    if (!made.ok) throw new Error(made.reason)
    const plan = (await planDetail(JOAO, made.id))!
    expect(plan.items.every((i) => i.estimateMinor === null && i.dueDate === null)).toBe(true)

    // Choosing a date later gives the lines their type's lead times.
    const date = farDay()
    expect(await updatePlan(JOAO, made.id, {
      title: 'Agora com data', eventDate: date, guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })).toEqual({ ok: true, id: made.id })
    const after = (await planDetail(JOAO, made.id))!
    expect(after.items.find((i) => i.name === 'Local da festa')!.dueDate).toBe(minusDays(date, 26 * 7))
  })

  it('moving the date moves every deadline by the same days', async () => {
    const date = farDay()
    const made = await createPlan(JOAO, await casamentoId(), {
      title: 'Data móvel', eventDate: date, guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    if (!made.ok) throw new Error(made.reason)
    const later = minusDays(date, -10)
    await updatePlan(JOAO, made.id, {
      title: 'Data móvel', eventDate: later, guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    const plan = (await planDetail(JOAO, made.id))!
    expect(plan.eventDate).toBe(later)
    expect(plan.items.find((i) => i.name === 'Local da festa')!.dueDate).toBe(minusDays(later, 26 * 7))
  })
})

describe('lines', () => {
  it('track status, estimate and actual, and link only the owner\'s bookings', async () => {
    const made = await createPlan(JOAO, await casamentoId(), {
      title: 'Linhas', eventDate: farDay(), guestCount: 100, locationId: null, budgetMinor: 100_000_000n, notes: null,
    })
    if (!made.ok) throw new Error(made.reason)
    const plan = (await planDetail(JOAO, made.id))!
    const local = plan.items.find((i) => i.name === 'Local da festa')!

    const mine = await aBookingFor(JOAO)
    const hers = await aBookingFor(ANA)
    expect((await linkableBookings(JOAO)).map((b) => b.id)).toContain(mine)

    const base = { name: local.name, estimateMinor: local.estimateMinor, dueDate: local.dueDate, notes: null }
    expect(await updatePlanItem(JOAO, local.id, { ...base, status: 'done', actualMinor: 32_000_000n, bookingId: hers }))
      .toEqual({ ok: false, reason: 'booking' })
    expect(await updatePlanItem(JOAO, local.id, { ...base, status: 'done', actualMinor: 32_000_000n, bookingId: mine }))
      .toEqual({ ok: true, id: made.id })

    const after = (await planDetail(JOAO, made.id))!
    const line = after.items.find((i) => i.id === local.id)!
    expect(line).toMatchObject({ status: 'done', actualMinor: 32_000_000n })
    expect(line.booking?.id).toBe(mine)
    expect(after.spentMinor).toBe(32_000_000n)
    expect(after.itemsDone).toBe(1)

    // Added and removed freely.
    const added = await addPlanItem(JOAO, made.id, { name: 'Transporte dos convidados', categoryId: null, estimateMinor: 5_000_000n, dueDate: null })
    expect(added.ok).toBe(true)
    if (added.ok) expect(await removePlanItem(JOAO, added.id)).toEqual({ ok: true, id: made.id })
  })

  it('"por tratar" lists the open lines by deadline', async () => {
    const next = await nextNeeds(JOAO, 50)
    expect(next.length).toBeGreaterThan(0)
    expect(next.every((n) => n.status !== 'done')).toBe(true)
    const dated = next.filter((n) => n.dueDate).map((n) => n.dueDate!)
    expect([...dated].sort()).toEqual(dated)
  })
})

describe('privacy', () => {
  it('another client neither reads nor edits the plan', async () => {
    const made = await createPlan(JOAO, await casamentoId(), {
      title: 'Privado', eventDate: null, guestCount: null, locationId: null, budgetMinor: 10_000_000n, notes: null,
    })
    if (!made.ok) throw new Error(made.reason)
    const plan = (await planDetail(JOAO, made.id))!

    expect(await planDetail(ANA, made.id)).toBeNull()
    expect((await myPlans(ANA)).map((p) => p.id)).not.toContain(made.id)
    expect(await updatePlanItem(ANA, plan.items[0]!.id, {
      name: 'x', status: 'done', estimateMinor: null, actualMinor: null, dueDate: null, bookingId: null, notes: null,
    })).toEqual({ ok: false, reason: 'not_allowed' })
    expect(await setPlanArchived(ANA, made.id, true)).toEqual({ ok: false, reason: 'not_allowed' })
  })

  it('archiving hides a plan from the active list', async () => {
    const made = await createPlan(JOAO, await casamentoId(), {
      title: 'Arquivar', eventDate: null, guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    if (!made.ok) throw new Error(made.reason)
    await setPlanArchived(JOAO, made.id, true)
    expect((await myPlans(JOAO)).map((p) => p.id)).not.toContain(made.id)
    expect((await myPlans(JOAO, { archived: true })).map((p) => p.id)).toContain(made.id)
  })
})

describe('market prices', () => {
  it('come from real, verified, published suppliers, one per category', async () => {
    const prices = await marketPrices([SALOES])
    const p = prices.get(SALOES)
    expect(p?.unit).toBe('event')
    // The cheapest public salão price among non-example suppliers.
    const { rows } = await asSystem((c) => c.query<{ min: string }>(
      `select min(s.price_minor)::text as min from services s join providers p on p.id = s.provider_id
        where s.category_id = $1 and s.is_active and s.price_unit = 'event'
          and s.price_mode in ('exact','from','range') and p.is_published
          and p.verification_status = 'verified' and not p.is_demo`, [SALOES]))
    expect(p?.minor).toBe(BigInt(rows[0]!.min))
  })
})

describe('templates for any goal (0056, slice 57b)', () => {
  const ANA_ID = '40000000-0000-0000-0000-000000000090'
  async function template(slug: string) {
    return (await activeEventTypes()).find((t) => t.slug === slug)!
  }
  async function lines(projectId: string) {
    return (await planDetail(ANA_ID, projectId))!.items
  }

  it('creates a project from its answers, with quantities and kinds', async () => {
    const t = await template('casamento')
    const ceremony = t.questions.find((q) => q.prompt.includes('religiosa'))!
    const transport = t.questions.find((q) => q.prompt.includes('transporte'))!
    const made = await createPlan(ANA_ID, t.id, {
      title: 'Casamento 57b', eventDate: '2037-09-18', guestCount: 150, locationId: null,
      budgetMinor: 1_000_000_00n, notes: null,
    }, { [ceremony.id]: true, [transport.id]: false })
    if (!made.ok) throw new Error('create failed')
    const items = await lines(made.id)
    const names = items.map((i) => i.name)
    expect(names).toContain('Cerimónia religiosa')
    expect(names).not.toContain('Transporte dos convidados')
    expect(items.find((i) => i.name === 'Convites')?.quantity).toBe(150)
    expect(items.find((i) => i.name === 'Vestido e fato')?.kind).toBe('offline')
    // The preview gives the same lines, minus the ideas it would not add.
    const preview = await previewTemplate('40000000-0000-0000-0000-000000000099', t.id, {
      answers: { [ceremony.id]: true, [transport.id]: false }, people: 150, date: '2037-09-18', budgetMinor: 1_000_000_00n,
    })
    expect(preview.filter((l) => !l.isOptional).map((l) => l.name).sort()).toEqual([...names].sort())
  })

  it('adds what a new answer calls for, never twice, and flags what no longer applies', async () => {
    const t = await template('casamento')
    const ceremony = t.questions.find((q) => q.prompt.includes('religiosa'))!
    const transport = t.questions.find((q) => q.prompt.includes('transporte'))!
    const made = await createPlan(ANA_ID, t.id, {
      title: 'Casamento respostas', eventDate: null, guestCount: 80, locationId: null, budgetMinor: null, notes: null,
    }, { [ceremony.id]: true, [transport.id]: false })
    if (!made.ok) throw new Error('create failed')
    const before = (await lines(made.id)).length

    expect(await saveAnswers(ANA_ID, made.id, { [transport.id]: true })).toEqual({ ok: true, id: made.id })
    expect(await saveAnswers(ANA_ID, made.id, { [transport.id]: true })).toEqual({ ok: true, id: made.id })
    const after = await lines(made.id)
    expect(after.length).toBe(before + 1)
    expect(after.filter((i) => i.name === 'Transporte dos convidados')).toHaveLength(1)
    expect(after.find((i) => i.name === 'Transporte dos convidados')?.quantity).toBe(2) // 80 x 20/1000, rounded up

    await saveAnswers(ANA_ID, made.id, { [ceremony.id]: false })
    const flagged = (await lines(made.id)).find((i) => i.name === 'Cerimónia religiosa')!
    expect(flagged.noLongerApplies).toBe(true)
  })

  it('"Não preciso" keeps a template line out for good; a line the person added is deleted', async () => {
    const t = await template('mudanca-de-casa')
    const made = await createPlan(ANA_ID, t.id, {
      title: 'Mudança', eventDate: null, guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    if (!made.ok) throw new Error('create failed')
    const limpeza = (await lines(made.id)).find((i) => i.name === 'Limpeza da casa nova')!
    expect(await removePlanItem(ANA_ID, limpeza.id)).toEqual({ ok: true, id: made.id })
    await updatePlan(ANA_ID, made.id, {
      title: 'Mudança', eventDate: '2037-02-01', guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    const again = (await lines(made.id)).filter((i) => i.name === 'Limpeza da casa nova')
    expect(again).toHaveLength(1)
    expect(again[0]!.status).toBe('skipped')

    const own = await addPlanItem(ANA_ID, made.id, { name: 'Caixas', categoryId: null, estimateMinor: null, dueDate: null })
    if (!own.ok) throw new Error('add failed')
    await removePlanItem(ANA_ID, own.id)
    expect((await lines(made.id)).some((i) => i.name === 'Caixas')).toBe(false)
  })

  it('gives a dateless project its deadlines by need, even after the line was renamed', async () => {
    const t = await template('renovar-uma-divisao')
    const made = await createPlan(ANA_ID, t.id, {
      title: 'Cozinha', eventDate: null, guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    if (!made.ok) throw new Error('create failed')
    const pintura = (await lines(made.id)).find((i) => i.name === 'Pintura')!
    await updatePlanItem(ANA_ID, pintura.id, {
      name: 'Pintar paredes', status: 'todo', estimateMinor: null, actualMinor: null, dueDate: null, bookingId: null, notes: null,
    })
    await updatePlan(ANA_ID, made.id, {
      title: 'Cozinha', eventDate: '2037-03-31', guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    const renamed = (await lines(made.id)).find((i) => i.id === pintura.id)!
    expect(renamed.dueDate).toBe('2037-02-24') // 31 Mar minus 5 weeks
  })

  it('does not plan a group', async () => {
    const group = (await activeEventTypes()).find((t) => t.isGroup)!
    const made = await createPlan(ANA_ID, group.id, {
      title: 'Grupo', eventDate: null, guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    expect(made.ok).toBe(false)
  })
})

describe('a projecto never starts overdue (0071, slice 43c)', () => {
  const ANA_ID = '40000000-0000-0000-0000-000000000090'
  const plusDays = (n: number) => addDays(luandaToday(), n)

  it('a wedding 39 days away: nothing late today or tomorrow, the longest lead due tomorrow, in order', async () => {
    const t = (await activeEventTypes()).find((x) => x.slug === 'casamento')!
    const date = plusDays(39)
    const made = await createPlan(ANA_ID, t.id, {
      title: 'Casamento em breve', eventDate: date, guestCount: 80, locationId: null, budgetMinor: null, notes: null,
    })
    if (!made.ok) throw new Error(made.reason)
    const items = (await planDetail(ANA_ID, made.id))!.items
    const weeks = new Map(t.needs.map((n) => [n.id, n.weeksBefore]))
    const dated = items.filter((i) => i.needId && i.dueDate)
    expect(dated.length).toBeGreaterThan(5)

    for (const day of [plusDays(0), plusDays(1)]) {
      expect(items.filter((i) => itemTiming(i, day) === 'late').map((i) => i.name)).toEqual([])
    }
    const longest = Math.max(...dated.map((i) => weeks.get(i.needId!)!))
    expect(dated.filter((i) => weeks.get(i.needId!) === longest).every((i) => i.dueDate === plusDays(1))).toBe(true)
    for (const a of dated) for (const b of dated) {
      if (weeks.get(a.needId!)! > weeks.get(b.needId!)!) expect(a.dueDate! <= b.dueDate!).toBe(true)
    }
    // Brought forward, so «Prioritário» while the date is ahead; untreated
    // past it, «Atrasado» like any other line.
    expect(dated.some((i) => i.compressed && itemTiming(i, plusDays(0)) === 'priority')).toBe(true)
    expect(dated.filter((i) => itemTiming(i, plusDays(2)) === 'late').length).toBeGreaterThan(0)
  })

  it('moving the date applies the same rule to the open lines, from today', async () => {
    const t = (await activeEventTypes()).find((x) => x.slug === 'casamento')!
    const made = await createPlan(ANA_ID, t.id, {
      title: 'Casamento adiantado', eventDate: plusDays(300), guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    if (!made.ok) throw new Error(made.reason)
    const before = (await planDetail(ANA_ID, made.id))!.items
    const treated = before.find((i) => i.needId && i.dueDate)!
    await updatePlanItem(ANA_ID, treated.id, {
      name: treated.name, status: 'done', estimateMinor: null, actualMinor: null, dueDate: treated.dueDate,
      bookingId: null, notes: null,
    })
    expect(await updatePlan(ANA_ID, made.id, {
      title: 'Casamento adiantado', eventDate: plusDays(20), guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })).toEqual({ ok: true, id: made.id })

    const after = (await planDetail(ANA_ID, made.id))!.items
    const weeks = new Map(t.needs.map((n) => [n.id, n.weeksBefore]))
    const open = after.filter((i) => i.needId && (i.status === 'todo' || i.status === 'doing'))
    const longest = Math.max(...open.map((i) => weeks.get(i.needId!)!))
    for (const i of open) {
      expect(i.dueDate).toBe(dueDate(plusDays(20), weeks.get(i.needId!)!, { longestWeeks: longest, today: luandaToday() }))
    }
    expect(open.every((i) => i.dueDate! >= plusDays(1))).toBe(true)
    // A treated line keeps its distance to the date (280 days earlier now).
    expect(after.find((i) => i.id === treated.id)!.dueDate).toBe(addDays(treated.dueDate!, -280))
  })

  it('a date the owner set by hand keeps its distance when the date moves, and never reads «Prioritário»', async () => {
    const t = (await activeEventTypes()).find((x) => x.slug === 'casamento')!
    const made = await createPlan(ANA_ID, t.id, {
      title: 'Casamento à mão', eventDate: plusDays(300), guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })
    if (!made.ok) throw new Error(made.reason)
    const weeks = new Map(t.needs.map((n) => [n.id, n.weeksBefore]))
    const before = (await planDetail(ANA_ID, made.id))!.items
    // The line with the longest lead, moved by its owner to ten days before the date.
    const mine = [...before].filter((i) => i.needId && i.dueDate)
      .sort((a, b) => weeks.get(b.needId!)! - weeks.get(a.needId!)!)[0]!
    expect(await updatePlanItem(ANA_ID, mine.id, {
      name: mine.name, status: 'todo', estimateMinor: null, actualMinor: null, dueDate: plusDays(290),
      bookingId: null, notes: null,
    })).toEqual({ ok: true, id: made.id })
    // Ticking another line with its date as it is does not make that date the owner's.
    const ticked = before.find((i) => i.needId && i.dueDate && i.id !== mine.id)!
    await updatePlanItem(ANA_ID, ticked.id, {
      name: ticked.name, status: 'doing', estimateMinor: null, actualMinor: null, dueDate: ticked.dueDate,
      bookingId: null, notes: null,
    })

    expect(await updatePlan(ANA_ID, made.id, {
      title: 'Casamento à mão', eventDate: plusDays(40), guestCount: null, locationId: null, budgetMinor: null, notes: null,
    })).toEqual({ ok: true, id: made.id })
    const after = (await planDetail(ANA_ID, made.id))!.items

    // Hand-set: 260 days earlier, like the date; not brought forward by the rule.
    const kept = after.find((i) => i.id === mine.id)!
    expect(kept.dueDate).toBe(plusDays(30))
    expect(kept.compressed).toBe(false)
    expect(itemTiming(kept, plusDays(0))).toBeNull()

    // The rule's lines, the ticked one included, follow the rule over what is left.
    const rule = after.filter((i) => i.needId && i.id !== mine.id && (i.status === 'todo' || i.status === 'doing'))
    const longest = Math.max(...rule.map((i) => weeks.get(i.needId!)!))
    for (const i of rule) {
      expect(i.dueDate).toBe(dueDate(plusDays(40), weeks.get(i.needId!)!, { longestWeeks: longest, today: luandaToday() }))
    }
    expect(after.find((i) => i.id === ticked.id)!.dueDate)
      .toBe(dueDate(plusDays(40), weeks.get(ticked.needId!)!, { longestWeeks: longest, today: luandaToday() }))
    expect(rule.some((i) => i.compressed)).toBe(true)
  })

  it('offers only templates with something to book, as the client sees supply', async () => {
    const empty = await asSystem(async (c) => {
      const cat = await c.query<{ id: string }>(
        `insert into categories (slug, name, parent_id)
         select 'g43c-sem-oferta-' || substr(md5(random()::text), 1, 8), 'Sem oferta', id
           from categories where parent_id is null order by sort_order limit 1
         returning id`)
      const t = await c.query<{ id: string; slug: string }>(
        `insert into project_types (slug, name) values ('g43c-sem-oferta-' || substr(md5(random()::text), 1, 8), 'Sem oferta')
         returning id, slug`)
      await c.query(`insert into project_type_needs (project_type_id, name, category_id) values ($1, 'Algo', $2)`,
                    [t.rows[0]!.id, cat.rows[0]!.id])
      return { ...t.rows[0]!, categoryId: cat.rows[0]!.id }
    })
    try {
      const offered = await templatesWithSupply(ANA_ID)
      const slugs = offered.map((t) => t.slug)
      expect(slugs).toContain('casamento')
      expect(slugs).not.toContain(empty.slug)
      // Every offered template has a need someone can be booked for.
      const supplied = new Set((await asSystem((c) => c.query<{ id: string }>(
        `select id from categories cp where exists (
           select 1 from category_scope(cp.id) sc
            where exists (select 1 from providers p where p.category_id = sc.id and p.is_published
                                                      and p.verification_status = 'verified')
               or exists (select 1 from services s join providers p on p.id = s.provider_id
                           where s.category_id = sc.id and s.is_active and p.is_published
                             and p.verification_status = 'verified'))`))).rows.map((r) => r.id))
      for (const t of offered.filter((x) => !x.isGroup)) {
        expect(t.needs.some((n) => n.categoryId && supplied.has(n.categoryId))).toBe(true)
      }
      // A link to it still opens it (activeEventTypes is unfiltered).
      expect((await activeEventTypes()).map((t) => t.slug)).toContain(empty.slug)
    } finally {
      await asSystem(async (c) => {
        await c.query(`delete from project_types where slug = $1`, [empty.slug])
        await c.query(`delete from categories where id = $1`, [empty.categoryId])
      })
    }
  })
})
