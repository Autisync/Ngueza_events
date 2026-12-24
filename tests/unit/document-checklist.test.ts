import { describe, expect, it } from 'vitest'
import {
  badgeState, checklist, documentCounts, formatDay, notYetAccepted, outstanding,
  type DocumentKind, type DocumentRow,
} from '@/lib/document-checklist'

/** Slice 46 (review R035), slice 54a: what a parceiro still has to send,
 *  and what a reviewer still has to accept. Which kinds are owed is the
 *  database's answer (provider_required_document_kinds); these tests hand
 *  it in. */

const K = (slug: string): DocumentKind => ({ slug, name: slug, hint: null })
const KINDS = [K('identity'), K('nif'), K('space_rights'), K('other')]
const VENUE = ['identity', 'nif', 'space_rights']
const SERVICE = ['identity', 'nif']
const TODAY = '2037-06-15'
const D = (
  kind: string, status: DocumentRow['status'], createdAt: string,
  reviewNote: string | null = null, validUntil: string | null = null,
): DocumentRow => ({ kind, status, createdAt, reviewNote, validUntil })

describe('checklist', () => {
  it('lists exactly the kinds the database says are owed', () => {
    expect(checklist(KINDS, [], VENUE, TODAY).map((i) => i.kind.slug)).toEqual(['identity', 'nif', 'space_rights'])
    expect(checklist(KINDS, [], SERVICE, TODAY).map((i) => i.kind.slug)).toEqual(['identity', 'nif'])
    // A trade's own paper (a category requirement) is just another owed kind.
    expect(checklist(KINDS, [], ['other'], TODAY).map((i) => [i.kind.slug, i.required])).toEqual([['other', true]])
  })

  it('owes nothing when nothing is required, and ignores owed kinds that are not active', () => {
    expect(checklist(KINDS, [], [], TODAY)).toEqual([])
    expect(checklist(KINDS, [], ['retired_kind'], TODAY)).toEqual([])
  })

  it('lists an optional kind only when something was sent', () => {
    const items = checklist(KINDS, [D('other', 'submitted', '2037-01-01')], SERVICE, TODAY)
    expect(items.map((i) => [i.kind.slug, i.required, i.state])).toContainEqual(['other', false, 'submitted'])
  })

  it('accepted wins over a later rejection; waiting wins over an older rejection', () => {
    const items = checklist(KINDS, [
      D('identity', 'accepted', '2037-01-01'), D('identity', 'rejected', '2037-01-05', 'Ilegível'),
      D('nif', 'rejected', '2037-01-01', 'Expirado'), D('nif', 'submitted', '2037-01-03'),
    ], SERVICE, TODAY)
    expect(items.map((i) => i.state)).toEqual(['accepted', 'submitted'])
  })

  it("carries the latest rejection's note", () => {
    const items = checklist(KINDS, [
      D('identity', 'rejected', '2037-01-01', 'Primeira'), D('identity', 'rejected', '2037-01-04', 'Ilegível'),
    ], SERVICE, TODAY)
    expect(items[0]).toMatchObject({ state: 'rejected', note: 'Ilegível' })
  })

  it('an accepted paper past its last valid day is expired, and counts on its last day', () => {
    const expired = checklist(KINDS, [D('identity', 'accepted', '2037-01-01', null, '2037-06-14')], SERVICE, TODAY)
    expect(expired[0]).toMatchObject({ state: 'expired', validUntil: null, note: null })
    const lastDay = checklist(KINDS, [D('identity', 'accepted', '2037-01-01', null, TODAY)], SERVICE, TODAY)
    expect(lastDay[0]).toMatchObject({ state: 'accepted', validUntil: TODAY })
  })

  it('a waiting paper wins over an expired one; a rejection after an expiry is rejected', () => {
    const waiting = checklist(KINDS, [
      D('identity', 'accepted', '2037-01-01', null, '2037-02-01'), D('identity', 'submitted', '2037-06-01'),
    ], SERVICE, TODAY)
    expect(waiting[0]!.state).toBe('submitted')
    const rejected = checklist(KINDS, [
      D('identity', 'accepted', '2037-01-01', null, '2037-02-01'), D('identity', 'rejected', '2037-06-01', 'Ilegível'),
    ], SERVICE, TODAY)
    expect(rejected[0]).toMatchObject({ state: 'rejected', note: 'Ilegível' })
  })

  it('shows the longest validity among accepted papers; one that never expires wins', () => {
    const two = checklist(KINDS, [
      D('identity', 'accepted', '2037-01-01', null, '2038-01-01'), D('identity', 'accepted', '2037-02-01', null, '2039-01-01'),
    ], SERVICE, TODAY)
    expect(two[0]!.validUntil).toBe('2039-01-01')
    const forever = checklist(KINDS, [
      D('identity', 'accepted', '2037-01-01', null, '2038-01-01'), D('identity', 'accepted', '2037-02-01'),
    ], SERVICE, TODAY)
    expect(forever[0]!.validUntil).toBeNull()
  })

  it('outstanding: required and missing, rejected or expired; notYetAccepted also counts waiting', () => {
    const items = checklist(KINDS, [
      D('identity', 'submitted', '2037-01-01'), D('nif', 'rejected', '2037-01-01'),
      D('space_rights', 'accepted', '2036-01-01', null, '2036-12-31'),
    ], VENUE, TODAY)
    expect(outstanding(items).map((i) => i.kind.slug)).toEqual(['nif', 'space_rights'])
    expect(notYetAccepted(items).map((i) => i.kind.slug)).toEqual(['identity', 'nif', 'space_rights'])
  })
})

// Slice 43c, S0: «Em análise» only when there is something to analyse.
describe('verification label', () => {
  it('a pending listing with no documents is told documents are missing', async () => {
    const { verificationLabel } = await import('@/lib/painel-labels')
    expect(verificationLabel('pending', 0).label).toBe('Faltam documentos')
    expect(verificationLabel('pending', 2).label).toBe('Em análise')
    expect(verificationLabel('pending').label).toBe('Em análise')
    expect(verificationLabel('verified', 0).label).toBe('Verificado')
    expect(verificationLabel('nonsense').label).toBe('Por submeter')
  })
})

describe('documentCounts (the same rule as document_counts() in 0068)', () => {
  it('only an accepted paper on or before its last valid day counts', () => {
    expect(documentCounts({ status: 'accepted', validUntil: null }, TODAY)).toBe(true)
    expect(documentCounts({ status: 'accepted', validUntil: TODAY }, TODAY)).toBe(true)
    expect(documentCounts({ status: 'accepted', validUntil: '2037-06-14' }, TODAY)).toBe(false)
    expect(documentCounts({ status: 'submitted', validUntil: null }, TODAY)).toBe(false)
    expect(documentCounts({ status: 'rejected', validUntil: '2040-01-01' }, TODAY)).toBe(false)
  })
})

describe('badgeState', () => {
  const p = (verificationStatus: string, documentsComplete: boolean, documentsGrace = false) =>
    badgeState({ verificationStatus, documentsComplete, documentsGrace })

  it('needs verified and complete papers, or the grace given to those verified before the rule', () => {
    expect(p('verified', true)).toBe('shown')
    expect(p('verified', false, true)).toBe('grace')
    expect(p('verified', false)).toBe('missing')
  })

  it('is never shown for anyone not verified, whatever their papers', () => {
    for (const s of ['pending', 'rejected', 'suspended', 'unverified']) {
      expect(p(s, true)).toBe('not_verified')
      expect(p(s, false, true)).toBe('not_verified')
    }
  })
})

describe('formatDay', () => {
  it('writes a day the Angolan way', () => {
    expect(formatDay('2037-03-31')).toBe('31/03/2037')
  })
})
