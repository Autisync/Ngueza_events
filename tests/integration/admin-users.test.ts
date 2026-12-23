import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, type SessionIdentity } from '@/lib/db'
import { MAX_PAGE_SIZE, listUsers, parseCursor, setUserRole, userDetail, type UserListFilter } from '@/lib/admin-users'
import { setAccountStatus } from '@/lib/admin'
import { claimsOf } from '@/lib/db'

/**
 * Slice 40c — administrators' user list, user page and roles (0060),
 * through lib/admin-users.ts, as the person each call runs for in the app:
 * `authenticated`, with session_id and aal in the JWT claims. The seeded
 * administrator acts; the accounts it acts on are throwaways.
 */

const ADMIN = '40000000-0000-0000-0000-000000000099'
const JOAO = '40000000-0000-0000-0000-000000000091'
const OWNER = '40000000-0000-0000-0000-000000000005' // owns Kianda (seed)
// Throwaway accounts, so no seeded person's role changes.
const TEMP_CLIENT = '30000000-0000-0000-0000-0000000040c1'
const TEMP_ADMIN = '30000000-0000-0000-0000-0000000040c2'
const TEMP_EMAIL = 'utilizadores-40c@teste.ao'
const sid = (n: number) => `40c00000-0000-0000-0000-${String(n).padStart(12, '0')}`

const on = (id: string, aal: 'aal1' | 'aal2', sessionId: string | null = null): SessionIdentity => ({ id, sessionId, aal })
const admin1 = on(ADMIN, 'aal1')
const admin2 = on(ADMIN, 'aal2')

async function reset() {
  await asSystem(async (c) => {
    await c.query(`delete from legal_acceptances where profile_id in ($1, $2)`, [TEMP_CLIENT, TEMP_ADMIN])
    await c.query(`delete from profiles where id in ($1, $2)`, [TEMP_CLIENT, TEMP_ADMIN])
    await c.query(`delete from auth.users where id in ($1, $2)`, [TEMP_CLIENT, TEMP_ADMIN])
  })
}

async function account(id: string, email: string, role: 'client' | 'admin') {
  await asSystem(async (c) => {
    await c.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, last_sign_in_at)
       values ($1, $2, now(), jsonb_build_object('app_role', $3::text), now() - interval '3 hours')`,
      [id, email, role],
    )
  })
}

async function session(id: string, userId: string) {
  await asSystem((c) =>
    c.query(`insert into auth.sessions (id, user_id, created_at, updated_at, aal) values ($1, $2, now(), now(), 'aal1')`,
            [id, userId]))
}

const roleOf = (id: string) =>
  asSystem(async (c) => (await c.query<{ role: string }>(`select role from profiles where id = $1`, [id])).rows[0]?.role)

beforeEach(reset)
afterAll(reset)

/** Every account the filter matches, paging to the end rather than
 *  trusting one page to hold them all. */
async function everyAccount(filter: Omit<UserListFilter, 'after'>): Promise<string[]> {
  const ids: string[] = []
  let after: string | undefined
  for (let i = 0; i < 1000; i++) {
    const page = await listUsers(admin1, { ...filter, after }, MAX_PAGE_SIZE)
    ids.push(...page.rows.map((r) => r.id))
    if (!page.next) return ids
    after = page.next
  }
  throw new Error('more than 1000 pages')
}

describe('listUsers', () => {
  it('lists every account to an administrator, aal1 included, newest first with the last sign-in', async () => {
    await account(TEMP_CLIENT, TEMP_EMAIL, 'client')
    const page = await listUsers(admin1, { q: 'utilizadores-40c' })
    expect(page.rows.map((r) => r.id)).toEqual([TEMP_CLIENT])
    expect(page.rows[0]!.role).toBe('client')
    expect(page.rows[0]!.status).toBe('active')
    expect(page.rows[0]!.lastSignInAt).toBeInstanceOf(Date)
    expect(page.next).toBeNull()
  })

  it('refuses anyone who is not an administrator', async () => {
    await expect(listUsers(on(JOAO, 'aal2'))).rejects.toMatchObject({ code: '42501' })
  })

  it('filters by role and status, and ignores a one-character search', async () => {
    const admins = await listUsers(admin1, { role: 'admin' })
    expect(admins.rows.length).toBeGreaterThan(0)
    expect(admins.rows.every((r) => r.role === 'admin')).toBe(true)
    const suspended = await listUsers(admin1, { status: 'suspended' })
    expect(suspended.rows.every((r) => r.status === 'suspended')).toBe(true)
    expect(await everyAccount({ q: 'a' })).toEqual(await everyAccount({}))
  })

  it('pages by keyset: every account once, in the same order as one page', async () => {
    const whole = await everyAccount({})
    const seen: string[] = []
    let after: string | undefined
    for (let i = 0; i < 1000; i++) {
      const page = await listUsers(admin1, { after }, 3)
      seen.push(...page.rows.map((r) => r.id))
      if (!page.next) break
      after = page.next
    }
    expect(seen).toEqual(whole)
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('treats a tampered cursor as the first page', async () => {
    expect(parseCursor('not-a-cursor')).toBeNull()
    expect(parseCursor(`2026-12-08T10:00:00.123456Z_${ADMIN}`)).toEqual({ created: '2026-12-08T10:00:00.123456Z', id: ADMIN })
    const first = await listUsers(admin1, {}, 5)
    const tampered = await listUsers(admin1, { after: "x'; drop table profiles; --" }, 5)
    expect(tampered.rows.map((r) => r.id)).toEqual(first.rows.map((r) => r.id))
  })
})

describe('userDetail', () => {
  it('gives a supplier owner their suppliers and counts', async () => {
    const d = await userDetail(admin1, OWNER)
    expect(d).not.toBeNull()
    expect(d!.suppliersOwned).toBeGreaterThanOrEqual(1)
    expect(d!.suppliers.map((s) => s.id)).toContain('50000000-0000-0000-0000-000000000005')
  })

  it("counts a client's bookings as the database does", async () => {
    const expected = await asSystem(async (c) =>
      Number((await c.query<{ n: string }>(`select count(*)::text as n from bookings where client_id = $1`, [JOAO])).rows[0]!.n))
    const d = await userDetail(admin1, JOAO)
    expect(d!.bookingsAsClient).toBe(expected)
    expect(d!.suppliersOwned).toBe(0)
  })

  it('lists legal acceptances, newest first', async () => {
    await account(TEMP_CLIENT, TEMP_EMAIL, 'client')
    await asSystem((c) => c.query(
      `insert into legal_acceptances (profile_id, document_id, context, accepted_at)
       select $1::uuid, id, 'signup', now() - interval '1 day' from legal_current where kind = 'terms'
       union all
       select $1::uuid, id, 'signup', now() from legal_current where kind = 'privacy'`,
      [TEMP_CLIENT],
    ))
    const d = await userDetail(admin1, TEMP_CLIENT)
    expect(d!.acceptances.map((a) => a.kind)).toEqual(['privacy', 'terms'])
    expect(d!.acceptances[0]!.context).toBe('signup')
    expect(d!.acceptances[0]!.version).toBeTruthy()
    expect(d!.lastSignInAt).toBeInstanceOf(Date)
  })

  it('is null for no such account, and refused to a non-administrator', async () => {
    expect(await userDetail(admin1, '30000000-0000-0000-0000-0000000040ff')).toBeNull()
    expect(await userDetail(admin1, 'not-a-uuid')).toBeNull()
    await expect(userDetail(on(JOAO, 'aal2'), OWNER)).rejects.toMatchObject({ code: '42501' })
  })
})

describe('setUserRole', () => {
  it('needs an aal2 session', async () => {
    await account(TEMP_CLIENT, TEMP_EMAIL, 'client')
    expect(await setUserRole(admin1, TEMP_CLIENT, 'admin')).toEqual({ ok: false, reason: 'aal2' })
    expect(await roleOf(TEMP_CLIENT)).toBe('client')
  })

  it('refuses a non-administrator, even on aal2', async () => {
    await account(TEMP_CLIENT, TEMP_EMAIL, 'client')
    expect(await setUserRole(on(JOAO, 'aal2'), TEMP_CLIENT, 'admin')).toEqual({ ok: false, reason: 'admin' })
  })

  it("promotes, records it under the administrator, and ends the account's sessions", async () => {
    await account(TEMP_CLIENT, TEMP_EMAIL, 'client')
    await session(sid(1), TEMP_CLIENT)
    expect(await setUserRole(admin2, TEMP_CLIENT, 'admin')).toEqual({ ok: true })
    expect(await roleOf(TEMP_CLIENT)).toBe('admin')
    const audit = await asSystem(async (c) => (await c.query<{ actor_id: string; before: unknown; after: unknown }>(
      `select actor_id, before, after from audit_log
        where target_type = 'profile' and target_id = $1 and after ? 'role' order by id desc limit 1`,
      [TEMP_CLIENT])).rows[0])
    expect(audit).toEqual({ actor_id: ADMIN, before: { role: 'client' }, after: { role: 'admin' } })
    const left = await asSystem(async (c) => (await c.query(`select 1 from auth.sessions where id = $1`, [sid(1)])).rowCount)
    expect(left).toBe(0)
  })

  it('demotes another administrator to client, but not to supplier without a supplier', async () => {
    await account(TEMP_ADMIN, 'admin-40c@teste.ao', 'admin')
    expect(await setUserRole(admin2, TEMP_ADMIN, 'provider')).toEqual({ ok: false, reason: 'no_supplier' })
    expect(await setUserRole(admin2, TEMP_ADMIN, 'client')).toEqual({ ok: true })
    expect(await roleOf(TEMP_ADMIN)).toBe('client')
  })

  it("refuses the administrator's own role, an unchanged role, and a change not involving admin", async () => {
    await account(TEMP_CLIENT, TEMP_EMAIL, 'client')
    expect(await setUserRole(admin2, ADMIN, 'client')).toEqual({ ok: false, reason: 'self' })
    expect(await setUserRole(admin2, TEMP_CLIENT, 'client')).toEqual({ ok: false, reason: 'unchanged' })
    expect(await setUserRole(admin2, TEMP_CLIENT, 'provider')).toEqual({ ok: false, reason: 'transition' })
    expect(await setUserRole(admin2, '30000000-0000-0000-0000-0000000040ff', 'admin')).toEqual({ ok: false, reason: 'target' })
    expect(await roleOf(ADMIN)).toBe('admin')
  })

  it('refuses to make a suspended account an administrator', async () => {
    await account(TEMP_CLIENT, TEMP_EMAIL, 'client')
    await asSystem((c) => c.query(`update profiles set status = 'suspended' where id = $1`, [TEMP_CLIENT]))
    expect(await setUserRole(admin2, TEMP_CLIENT, 'admin')).toEqual({ ok: false, reason: 'inactive' })
  })
})

describe("setAccountStatus on an administrator's account (0060)", () => {
  const statusOf = (id: string) =>
    asSystem(async (c) => (await c.query<{ status: string }>(`select status from profiles where id = $1`, [id])).rows[0]?.status)

  it('needs an aal2 session, and says so as a reason rather than throwing', async () => {
    await account(TEMP_ADMIN, 'admin-40c@teste.ao', 'admin')
    expect(await setAccountStatus(claimsOf(admin1), TEMP_ADMIN, 'suspended', 'Teste de suspensão.')).toEqual({ ok: false, reason: 'aal2' })
    expect(await statusOf(TEMP_ADMIN)).toBe('active')
  })

  it("suspends and reactivates another administrator on aal2, but never one's own account", async () => {
    await account(TEMP_ADMIN, 'admin-40c@teste.ao', 'admin')
    expect(await setAccountStatus(claimsOf(admin2), TEMP_ADMIN, 'suspended', 'Teste de suspensão.')).toEqual({ ok: true })
    expect(await statusOf(TEMP_ADMIN)).toBe('suspended')
    expect(await setAccountStatus(claimsOf(admin2), TEMP_ADMIN, 'active')).toEqual({ ok: true })
    expect(await statusOf(TEMP_ADMIN)).toBe('active')
    expect(await setAccountStatus(claimsOf(admin2), ADMIN, 'suspended', 'Teste de suspensão.')).toEqual({ ok: false, reason: 'self' })
    expect(await statusOf(ADMIN)).toBe('active')
  })

  it("still suspends a client's account on aal1", async () => {
    await account(TEMP_CLIENT, TEMP_EMAIL, 'client')
    expect(await setAccountStatus(claimsOf(admin1), TEMP_CLIENT, 'suspended', 'Teste de suspensão.')).toEqual({ ok: true })
    expect(await statusOf(TEMP_CLIENT)).toBe('suspended')
  })
})
