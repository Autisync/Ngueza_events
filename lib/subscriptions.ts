// Server-only. Parceiro subscriptions and the launch free period
// (slice 72, 0070), as the person each call runs for.
import 'server-only'

import type { PoolClient } from 'pg'
import { asUser, isAlreadyExists, isConstraint } from '@/lib/db'
import type { Minor } from '@/lib/money'
import type { PlanInput, SubscriptionState, SubscriptionStatus } from '@/lib/subscription-labels'

/**
 * Nothing here charges anyone, issues an invoice or talks to a payment
 * provider (CLAUDE.md, "never automate"). It reads the free period and
 * status the database computes, and lets an administrator set launch
 * day, manage plans and put a business on one. Every change is in
 * audit_log by trigger, under the administrator's name.
 */

// ---- the parceiro's view ---------------------------------------------------

/** subscription_state() does not exist: the build is ahead of 0070. */
const UNDEFINED_FUNCTION = '42883'

/** One business's state, for its owner or an administrator; null for
 *  anyone else (subscription_state() returns no row), and null while
 *  0070 is not applied, so a build deployed before the migration leaves
 *  the dashboard line out instead of failing every /painel page. */
export async function subscriptionState(userId: string, providerId: string): Promise<SubscriptionState | null> {
  try {
    return await readSubscriptionState(userId, providerId)
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === UNDEFINED_FUNCTION) return null
    throw error
  }
}

async function readSubscriptionState(userId: string, providerId: string): Promise<SubscriptionState | null> {
  return asUser(userId, async (c) => {
    const { rows } = await c.query<{
      status: SubscriptionStatus; launch_on: string | null; parceiro_since: string | null
      free_last_day: string | null; active_last_day: string | null; plan_name: string | null
    }>(
      `select status, launch_on::text, parceiro_since::text, free_last_day::text, plan_name,
              ((active_until - interval '1 microsecond') at time zone 'Africa/Luanda')::date::text as active_last_day
         from subscription_state($1)`,
      [providerId])
    const r = rows[0]
    return r
      ? { status: r.status, launchOn: r.launch_on, parceiroSince: r.parceiro_since, freeLastDay: r.free_last_day,
          activeLastDay: r.active_last_day, planName: r.plan_name }
      : null
  })
}

// ---- launch day -------------------------------------------------------------

export interface LaunchDay {
  /** YYYY-MM-DD, or null while unset. */
  launchOn: string | null
  /** The reason given for the last move, if it ever moved. */
  lastReason: string | null
}

/** Null for anyone RLS hides the settings row from (all but administrators). */
export async function launchDay(adminId: string): Promise<LaunchDay | null> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{ launch_on: string | null; launch_change_reason: string | null }>(
      `select launch_on::text, launch_change_reason from platform_settings`)
    return rows[0] ? { launchOn: rows[0].launch_on, lastReason: rows[0].launch_change_reason } : null
  })
}

export type LaunchDayResult = 'ok' | 'unchanged' | 'stale' | 'needs_reason' | 'out_of_range'

/**
 * Sets or moves launch day. `expected` is the date the administrator saw
 * on the screen (null when unset): when it no longer holds, someone else
 * changed it meanwhile and nothing is written ('stale'; also what a
 * non-administrator gets, as RLS matches no row). Moving a date already
 * set needs `reason`; the database refuses it otherwise.
 */
export async function setLaunchDay(
  adminId: string,
  change: { expected: string | null; day: string; reason: string | null },
): Promise<LaunchDayResult> {
  if (change.expected === change.day) return 'unchanged'
  try {
    return await asUser(adminId, async (c) => {
      const { rowCount } = await c.query(
        `update platform_settings
            set launch_on = $1::date,
                launch_change_reason = coalesce($2, launch_change_reason)
          where launch_on is not distinct from $3::date`,
        [change.day, change.reason, change.expected])
      return (rowCount ?? 0) > 0 ? 'ok' : 'stale'
    })
  } catch (error) {
    if (isConstraint(error, 'platform_settings_launch_change_reason')
        || isConstraint(error, 'platform_settings_launch_change_reason_length')) return 'needs_reason'
    if (isConstraint(error, 'platform_settings_launch_on_range')) return 'out_of_range'
    throw error
  }
}

// ---- plans ------------------------------------------------------------------

export interface AdminPlan {
  id: string
  name: string
  priceMinor: Minor
  periodMonths: number
  isActive: boolean
  /** Businesses on this plan. */
  providers: number
}

/** Every plan, active first, then by name. Few rows: no paging. */
export async function listPlans(adminId: string): Promise<AdminPlan[]> {
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{
      id: string; name: string; price_minor: string; period_months: number; is_active: boolean; providers: number
    }>(
      `select p.id, p.name, p.price_minor::text, p.period_months, p.is_active,
              (select count(*) from provider_subscriptions s where s.plan_id = p.id)::int as providers
         from subscription_plans p
        order by p.is_active desc, lower(p.name), p.id`)
    return rows.map((r) => ({
      id: r.id, name: r.name, priceMinor: BigInt(r.price_minor), periodMonths: r.period_months,
      isActive: r.is_active, providers: r.providers,
    }))
  })
}

export type PlanResult = 'ok' | 'name_taken'

export async function createPlan(adminId: string, plan: PlanInput): Promise<PlanResult> {
  try {
    await asUser(adminId, (c) => c.query(
      `insert into subscription_plans (name, price_minor, period_months, is_active) values ($1, $2::bigint, $3, $4)`,
      [plan.name, plan.priceMinor.toString(), plan.periodMonths, plan.isActive]))
    return 'ok'
  } catch (error) {
    if (isAlreadyExists(error)) return 'name_taken'
    throw error
  }
}

export async function updatePlan(adminId: string, planId: string, plan: Omit<PlanInput, 'isActive'>): Promise<PlanResult> {
  try {
    await asUser(adminId, (c) => c.query(
      `update subscription_plans set name = $2, price_minor = $3::bigint, period_months = $4 where id = $1`,
      [planId, plan.name, plan.priceMinor.toString(), plan.periodMonths]))
    return 'ok'
  } catch (error) {
    if (isAlreadyExists(error)) return 'name_taken'
    throw error
  }
}

/** Retiring a plan takes it out of the choices; businesses on it stay. */
export async function setPlanActive(adminId: string, planId: string, active: boolean): Promise<void> {
  await asUser(adminId, (c) => c.query(`update subscription_plans set is_active = $2 where id = $1`, [planId, active]))
}

/**
 * Puts a business on a plan (or on none, with null). 'retired' when the
 * plan was retired meanwhile. Update first, insert when the business had
 * no row; two administrators inserting at once meet the unique key, and
 * the second one updates.
 */
export async function assignPlan(adminId: string, providerId: string, planId: string | null): Promise<'ok' | 'retired'> {
  const update = (c: PoolClient) =>
    c.query(`update provider_subscriptions set plan_id = $2 where provider_id = $1`, [providerId, planId])
  try {
    await asUser(adminId, async (c) => {
      if (((await update(c)).rowCount ?? 0) > 0) return
      try {
        await c.query('savepoint assign_plan')
        await c.query(`insert into provider_subscriptions (provider_id, plan_id) values ($1, $2)`, [providerId, planId])
      } catch (error) {
        if (!isAlreadyExists(error)) throw error
        await c.query('rollback to savepoint assign_plan')
        await update(c)
      }
    })
    return 'ok'
  } catch (error) {
    if (isConstraint(error, 'provider_subscriptions_plan_active')) return 'retired'
    throw error
  }
}

// ---- every business's state, for the team --------------------------------

export interface AdminSubscriptionRow {
  providerId: string
  providerName: string
  registeredAt: string
  status: SubscriptionStatus
  /** YYYY-MM-DD: the Luanda day the owner account registered its first
   *  business, which its free period counts from (shared by all of them). */
  parceiroSince: string | null
  freeLastDay: string | null
  planName: string | null
  cursor: string
}

export const SUBSCRIPTIONS_PAGE = 50

const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

/** A cursor from the URL, or null when missing or malformed (the list
 *  then starts from the newest). */
export function parseSubscriptionCursor(raw: string | undefined | null): { at: string; id: string } | null {
  const m = raw ? CURSOR.exec(raw) : null
  return m ? { at: m[1]!, id: m[2]! } : null
}

const STATUSES: readonly SubscriptionStatus[] = ['free_period', 'active', 'lapsed']
export const isSubscriptionStatus = (v: unknown): v is SubscriptionStatus =>
  STATUSES.includes(v as SubscriptionStatus)

/**
 * Businesses newest first, with the state the database computes, a page
 * at a time (keyset on registration, never OFFSET). Optionally only one
 * status. Empty for anyone but an administrator.
 *
 * subscription_page() computes it (0070): the free period is the owner
 * account's (from its first business), which needs owner_id, a column no
 * session role reads (0058), and the same functions subscription_state()
 * uses. A status filter does not compute every business's state: see
 * the function for how each status is bounded.
 */
export async function subscriptionPage(
  adminId: string,
  opts: { status?: SubscriptionStatus | null; after?: string | null; limit?: number } = {},
): Promise<{ rows: AdminSubscriptionRow[]; next: string | null }> {
  const size = Math.min(Math.max(opts.limit ?? SUBSCRIPTIONS_PAGE, 1), 200)
  const after = parseSubscriptionCursor(opts.after)
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{
      id: string; name: string; registered_at: Date; status: SubscriptionStatus; parceiro_since: string | null
      free_last_day: string | null; plan_name: string | null; cursor_at: string
    }>(
      `select provider_id as id, name, registered_at, status, parceiro_since::text,
              free_last_day::text as free_last_day, plan_name,
              to_char(registered_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at
         from subscription_page($1, $2::timestamptz, $3::uuid, $4)`,
      [opts.status ?? null, after?.at ?? null, after?.id ?? null, size + 1])
    const page = rows.slice(0, size).map((r) => ({
      providerId: r.id, providerName: r.name, registeredAt: r.registered_at.toISOString(),
      status: r.status, parceiroSince: r.parceiro_since, freeLastDay: r.free_last_day, planName: r.plan_name,
      cursor: `${r.cursor_at}|${r.id}`,
    }))
    return { rows: page, next: rows.length > size ? page[page.length - 1]!.cursor : null }
  })
}

export interface AdminSubscription {
  providerId: string
  providerName: string
  registeredAt: string
  state: SubscriptionState
  planId: string | null
  history: { at: string; actor: string | null; before: Record<string, unknown>; after: Record<string, unknown> }[]
}

/** One business, its state, its plan and who changed the plan when. */
export async function adminSubscription(adminId: string, providerId: string): Promise<AdminSubscription | null> {
  const state = await subscriptionState(adminId, providerId)
  if (!state) return null
  return asUser(adminId, async (c) => {
    const { rows } = await c.query<{ id: string; name: string; created_at: Date; plan_id: string | null; sub_id: string | null }>(
      `select p.id, p.name, p.created_at, s.plan_id, s.id as sub_id
         from providers p left join provider_subscriptions s on s.provider_id = p.id
        where p.id = $1`, [providerId])
    const r = rows[0]
    if (!r) return null
    const history = r.sub_id
      ? (await c.query<{ created_at: Date; email: string | null; before: Record<string, unknown>; after: Record<string, unknown> }>(
          `select a.created_at, pr.email::text as email, a.before, a.after
             from audit_log a left join profiles pr on pr.id = a.actor_id
            where a.target_type = 'subscription' and a.target_id = $1
            order by a.created_at desc, a.id desc limit 20`, [r.sub_id])).rows
      : []
    return {
      providerId: r.id, providerName: r.name, registeredAt: r.created_at.toISOString(), state, planId: r.plan_id,
      history: history.map((h) => ({ at: h.created_at.toISOString(), actor: h.email, before: h.before, after: h.after })),
    }
  })
}
