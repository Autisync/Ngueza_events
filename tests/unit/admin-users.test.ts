import { describe, expect, it } from 'vitest'
import { ROLES, ROLE_REFUSALS, STATUSES, parseCursor, roleChoices } from '@/lib/admin-users'
import {
  ACCOUNT_STATUS_REFUSALS, ACCOUNT_STATUS_REFUSAL_MESSAGE, ROLE_ACTION, ROLE_LABEL, ROLE_REFUSAL_MESSAGE, STATUS_LABEL,
  countLabel, isAccountStatusRefusal,
} from '@/lib/admin-user-labels'

/** Slice 40c: what the user screens offer and say, without a database. */

const ME = '40000000-0000-0000-0000-000000000099'
const OTHER = '40000000-0000-0000-0000-000000000091'

describe('roleChoices', () => {
  it("offers nothing on the administrator's own account", () => {
    expect(roleChoices({ id: ME, role: 'admin', status: 'active', suppliersOwned: 0 }, ME)).toEqual([])
  })

  it('offers admin to an active client or supplier, and nothing to a suspended one', () => {
    expect(roleChoices({ id: OTHER, role: 'client', status: 'active', suppliersOwned: 0 }, ME)).toEqual(['admin'])
    expect(roleChoices({ id: OTHER, role: 'provider', status: 'active', suppliersOwned: 1 }, ME)).toEqual(['admin'])
    expect(roleChoices({ id: OTHER, role: 'client', status: 'suspended', suppliersOwned: 0 }, ME)).toEqual([])
    expect(roleChoices({ id: OTHER, role: 'client', status: 'deleted', suppliersOwned: 0 }, ME)).toEqual([])
  })

  it('offers an administrator client, and provider only when they own a supplier', () => {
    expect(roleChoices({ id: OTHER, role: 'admin', status: 'active', suppliersOwned: 0 }, ME)).toEqual(['client'])
    expect(roleChoices({ id: OTHER, role: 'admin', status: 'active', suppliersOwned: 2 }, ME)).toEqual(['client', 'provider'])
  })
})

describe('parseCursor', () => {
  it('reads a cursor the list wrote, to the microsecond', () => {
    expect(parseCursor(`2026-12-08T10:00:00.000123Z_${OTHER}`)).toEqual({ created: '2026-12-08T10:00:00.000123Z', id: OTHER })
  })

  it('refuses anything else', () => {
    for (const bad of [undefined, null, '', 'x', `2026-12-08T10:00:00Z_${OTHER}`, `2026-12-08T10:00:00.000123Z_nope`,
                       `2026-13-45T10:00:00.000123Z_${OTHER}`, `2026-12-08T10:00:00.000123Z_${OTHER}; drop`]) {
      expect(parseCursor(bad)).toBeNull()
    }
  })
})

describe('labels', () => {
  it('names every role, status and refusal, in Portuguese', () => {
    for (const r of ROLES) {
      expect(ROLE_LABEL[r]).toBeTruthy()
      expect(ROLE_ACTION[r]).toBeTruthy()
    }
    for (const s of STATUSES) expect(STATUS_LABEL[s]).toBeTruthy()
    for (const reason of ROLE_REFUSALS) expect(ROLE_REFUSAL_MESSAGE[reason]).toMatch(/\.$/)
    for (const reason of ACCOUNT_STATUS_REFUSALS) expect(ACCOUNT_STATUS_REFUSAL_MESSAGE[reason]).toMatch(/\.$/)
  })

  it("knows the status guard's refusals and nothing else", () => {
    expect(isAccountStatusRefusal('aal2')).toBe(true)
    expect(isAccountStatusRefusal('last_admin')).toBe(true)
    expect(isAccountStatusRefusal('transition')).toBe(false)
    expect(isAccountStatusRefusal(undefined)).toBe(false)
  })

  it('uses the pre-1990 spelling the rest of the site uses', () => {
    const all = [...Object.values(ROLE_LABEL), ...Object.values(STATUS_LABEL), ...Object.values(ROLE_REFUSAL_MESSAGE),
                 ...Object.values(ACCOUNT_STATUS_REFUSAL_MESSAGE)].join(' ')
    expect(all).toContain('Activa')
    expect(all).not.toMatch(/\bAtiva\b|\bativ/)
  })

  it('counts in the singular and the plural', () => {
    expect(countLabel(1, 'sessão', 'sessões')).toBe('1 sessão')
    expect(countLabel(3, 'sessão', 'sessões')).toBe('3 sessões')
    expect(countLabel(0, 'sessão', 'sessões')).toBe('0 sessões')
  })
})
