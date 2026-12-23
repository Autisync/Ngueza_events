// Server-only. Importing this from a client component is a BUILD
// ERROR, not a code-review question. Lists accounts and changes roles.
import 'server-only'

import { asUser, claimsOf, type SessionIdentity } from '@/lib/db'
import { isUuid } from '@/lib/safe'

/**
 * Administrators' view of every account (slice 40c, 0060).
 *
 * Every call runs as the signed-in administrator on their session
 * (`authenticated`, claims with session_id and aal), never as the service
 * role. The database decides: admin_users() and admin_user() refuse
 * anyone who is not an administrator, and admin_set_role() holds every
 * guard on who may become or stop being one. Nothing here re-implements
 * those rules; it only translates the database's answer for the screen.
 */

export const ROLES = ['client', 'provider', 'admin'] as const
export type Role = (typeof ROLES)[number]
export const STATUSES = ['active', 'suspended', 'deleted'] as const
export type AccountStatus = (typeof STATUSES)[number]

export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v)
export const isStatus = (v: unknown): v is AccountStatus =>
  typeof v === 'string' && (STATUSES as readonly string[]).includes(v)

/** Searches shorter than this are ignored, by the database too. */
export const MIN_SEARCH = 2
export const PAGE_SIZE = 50
/** admin_users() returns at most 100 rows, and listUsers asks for one
 *  more than the page to know whether there is a next one. */
export const MAX_PAGE_SIZE = 99

export interface UserListRow {
  id: string
  email: string
  fullName: string | null
  phone: string | null
  role: Role
  status: AccountStatus
  createdAt: Date
  lastSignInAt: Date | null
}

export interface UserListFilter {
  q?: string
  role?: Role
  status?: AccountStatus
  /** The opaque cursor of the previous page's last row (`next`). */
  after?: string
}

export interface UserPage {
  rows: UserListRow[]
  /** Pass as `after` for the next page; null on the last page. */
  next: string | null
}

// A cursor is the last row's created_at, to the microsecond as Postgres
// keeps it (a JS Date would drop the microseconds and skip or repeat rows
// on the page boundary), and its id.
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)_([0-9a-f-]{36})$/i

export function parseCursor(raw: string | undefined | null): { created: string; id: string } | null {
  const m = CURSOR.exec(raw ?? '')
  if (!m || !isUuid(m[2]!) || Number.isNaN(Date.parse(m[1]!))) return null
  return { created: m[1]!, id: m[2]!.toLowerCase() }
}

interface ListDbRow {
  id: string; email: string; full_name: string | null; phone: string | null
  role: Role; status: AccountStatus; created_at: Date; last_sign_in_at: Date | null; cursor: string
}

/** One page of accounts, newest first. Throws 42501 for a non-administrator. */
export async function listUsers(admin: SessionIdentity, filter: UserListFilter = {}, pageSize = PAGE_SIZE): Promise<UserPage> {
  const q = (filter.q ?? '').trim().slice(0, 120)
  const after = parseCursor(filter.after)
  const size = Math.min(Math.max(Math.trunc(pageSize) || PAGE_SIZE, 1), MAX_PAGE_SIZE)
  return asUser(claimsOf(admin), async (c) => {
    // One row more than the page, to know whether there is a next one.
    const { rows } = await c.query<ListDbRow>(
      `select u.*,
              to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '_' || u.id as cursor
         from admin_users($1, $2, $3, $4::timestamptz, $5::uuid, $6) u`,
      [
        q.length >= MIN_SEARCH ? q : null,
        isRole(filter.role) ? filter.role : null,
        isStatus(filter.status) ? filter.status : null,
        after?.created ?? null,
        after?.id ?? null,
        size + 1,
      ],
    )
    const page = rows.slice(0, size)
    return {
      rows: page.map((r) => ({
        id: r.id,
        email: r.email,
        fullName: r.full_name,
        phone: r.phone,
        role: r.role,
        status: r.status,
        createdAt: r.created_at,
        lastSignInAt: r.last_sign_in_at,
      })),
      next: rows.length > size ? page[page.length - 1]!.cursor : null,
    }
  })
}

export interface OwnedSupplier {
  id: string
  name: string
  slug: string
  verificationStatus: string
}

export interface LegalAcceptance {
  kind: 'terms' | 'privacy' | 'cancellation'
  version: string
  acceptedAt: Date
  context: 'signup' | 'booking'
  bookingId: string | null
}

export interface UserDetail {
  id: string
  email: string
  fullName: string | null
  phone: string | null
  role: Role
  status: AccountStatus
  /** The reason the person was given, while suspended (0067). */
  suspensionReason: string | null
  emailVerified: boolean
  phoneVerified: boolean
  createdAt: Date
  deletedAt: Date | null
  lastSignInAt: Date | null
  bookingsAsClient: number
  suppliersOwned: number
  reviewsWritten: number
  /** Up to 50, oldest first; suppliersOwned counts them all. */
  suppliers: OwnedSupplier[]
  /** Newest first, up to ACCEPTANCE_LIMIT. */
  acceptances: LegalAcceptance[]
}

export const ACCEPTANCE_LIMIT = 50

/** One account, or null when there is none. Throws 42501 for a non-administrator. */
export async function userDetail(admin: SessionIdentity, userId: string): Promise<UserDetail | null> {
  if (!isUuid(userId)) return null
  return asUser(claimsOf(admin), async (c) => {
    const { rows } = await c.query<{
      id: string; email: string; full_name: string | null; phone: string | null
      role: Role; status: AccountStatus; email_verified: boolean; phone_verified: boolean
      created_at: Date; deleted_at: Date | null; last_sign_in_at: Date | null
      bookings_as_client: string; suppliers_owned: string; reviews_written: string
      suppliers: Array<{ id: string; name: string; slug: string; verification_status: string }>
    }>(`select * from admin_user($1)`, [userId])
    const r = rows[0]
    if (!r) return null
    // The reason the person was emailed (0067), read under profiles_admin_all.
    const reason = await c.query<{ suspension_reason: string | null }>(
      `select suspension_reason from profiles where id = $1`, [userId])
    // An administrator reads acceptances under RLS (0042: own or is_admin()).
    const acc = await c.query<{
      kind: LegalAcceptance['kind']; version: string; accepted_at: Date
      context: LegalAcceptance['context']; booking_id: string | null
    }>(
      `select d.kind, d.version, a.accepted_at, a.context, a.booking_id
         from legal_acceptances a
         join legal_documents d on d.id = a.document_id
        where a.profile_id = $1
        order by a.accepted_at desc, a.id desc
        limit ${ACCEPTANCE_LIMIT}`,
      [userId],
    )
    return {
      id: r.id,
      email: r.email,
      fullName: r.full_name,
      phone: r.phone,
      role: r.role,
      status: r.status,
      suspensionReason: reason.rows[0]?.suspension_reason ?? null,
      emailVerified: r.email_verified,
      phoneVerified: r.phone_verified,
      createdAt: r.created_at,
      deletedAt: r.deleted_at,
      lastSignInAt: r.last_sign_in_at,
      bookingsAsClient: Number(r.bookings_as_client),
      suppliersOwned: Number(r.suppliers_owned),
      reviewsWritten: Number(r.reviews_written),
      suppliers: r.suppliers.map((s) => ({
        id: s.id, name: s.name, slug: s.slug, verificationStatus: s.verification_status,
      })),
      acceptances: acc.rows.map((a) => ({
        kind: a.kind, version: a.version, acceptedAt: a.accepted_at, context: a.context, bookingId: a.booking_id,
      })),
    }
  })
}

/** Why admin_set_role() refused, as the constraint it named (0060). */
export const ROLE_REFUSALS = [
  'admin', 'aal2', 'role', 'target', 'unchanged', 'self', 'transition', 'inactive', 'no_supplier', 'last_admin',
] as const
export type RoleRefusal = (typeof ROLE_REFUSALS)[number]

export type SetRoleResult = { ok: true } | { ok: false; reason: RoleRefusal }

function refusalOf(error: unknown): RoleRefusal | null {
  if (typeof error !== 'object' || error === null) return null
  const name = (error as { constraint?: string }).constraint ?? ''
  if (!name.startsWith('admin_set_role_')) return null
  const reason = name.slice('admin_set_role_'.length)
  return (ROLE_REFUSALS as readonly string[]).includes(reason) ? (reason as RoleRefusal) : null
}

/**
 * Makes an account an administrator, or stops it being one. Every guard
 * is the database's; a refusal comes back as its reason, anything else
 * is thrown. On success the account's sessions have ended (0059) and the
 * change is in audit_log under the administrator's name.
 */
export async function setUserRole(admin: SessionIdentity, targetId: string, role: Role): Promise<SetRoleResult> {
  if (!isUuid(targetId)) return { ok: false, reason: 'target' }
  if (!isRole(role)) return { ok: false, reason: 'role' }
  try {
    await asUser(claimsOf(admin), (c) => c.query(`select admin_set_role($1, $2)`, [targetId, role]))
    return { ok: true }
  } catch (error) {
    const reason = refusalOf(error)
    if (reason) return { ok: false, reason }
    throw error
  }
}

/**
 * The role changes the screen offers for an account, by the same rules
 * admin_set_role() enforces, so it does not show a button that can only
 * be refused. The database still decides: a change offered here may yet
 * be refused (a concurrent change, the last administrator).
 */
export function roleChoices(target: { id: string; role: Role; status: AccountStatus; suppliersOwned: number },
                            adminId: string): Role[] {
  if (target.id === adminId) return []
  if (target.role !== 'admin') return target.status === 'active' ? ['admin'] : []
  return target.suppliersOwned > 0 ? ['client', 'provider'] : ['client']
}
