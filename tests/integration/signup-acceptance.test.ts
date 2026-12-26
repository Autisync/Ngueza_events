import { Client } from 'pg'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asUser } from '@/lib/db'
import { needsSignupAcceptance } from '@/lib/auth'
import { acceptSignupTerms, recordSignupAcceptance, signupDocuments } from '@/lib/legal'
import { requestBooking } from '@/lib/booking'
import { postQuoteRequest } from '@/lib/quotes'
import { createProvider, providerInput } from '@/lib/onboarding'
import { fileAccountReport } from '@/lib/reports'
import { restoreSeededBookings, truncateBookings } from './signup-fixtures'

/**
 * Slice 41c — every account accepts the terms and states it is 18 or over,
 * whichever way it was created (0065). Runs as the person each step is
 * for: the Google account on the screen, the client booking, the server
 * recording an email sign-up.
 */

const GOOGLE = '41c00000-0000-0000-0000-000000000001'   // created with Google, nothing recorded
const OLDTIMER = '41c00000-0000-0000-0000-000000000002' // accepted terms and privacy, no 18+ record
const EMAIL = '41c00000-0000-0000-0000-000000000003'    // email sign-up, recorded by the server
const STAFF = '41c00000-0000-0000-0000-000000000004'    // an administrator with nothing recorded
const JOAO = '40000000-0000-0000-0000-000000000091'      // demo client, signed up
const HORIZONTE = '50000000-0000-0000-0000-000000000001'
const SALAO = '60000000-0000-0000-0000-000000000001'
const SALOES = '20000000-0000-0000-0000-000000000010'
const TALATONA = '10000000-0000-0000-0000-000000000010'
const MINE = [GOOGLE, OLDTIMER, EMAIL, STAFF]

async function asOwner<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: process.env.DATABASE_URL })
  await c.connect()
  try { return await fn(c) } finally { await c.end() }
}

async function clean(): Promise<void> {
  await asSystem(async (c) => {
    // booking_events is append-only; booking.test.ts empties both the same way.
    await truncateBookings(c)
    // Other files assert against the seeded booking and block.
    await restoreSeededBookings(c)
    await c.query(`delete from quote_requests where client_id = any($1::uuid[])`, [MINE])
    await c.query(`delete from reports where reporter_id = any($1::uuid[])`, [MINE])
    await c.query(`delete from resources where provider_id in (select id from providers where owner_id = any($1::uuid[]))`, [MINE])
    await c.query(`delete from providers where owner_id = any($1::uuid[])`, [MINE])
    await c.query(`delete from legal_acceptances where profile_id = any($1::uuid[])`, [MINE])
    await c.query(`delete from rate_limit_hits`)
    await c.query(`delete from profiles where id = any($1::uuid[])`, [MINE])
    await c.query(`delete from auth.users where id = any($1::uuid[])`, [MINE])
  })
  await asOwner((c) => c.query(`delete from legal_documents where version like 'teste-41c-%'`))
}

beforeEach(async () => {
  await clean()
  await asSystem(async (c) => {
    // Google: Supabase confirms the address and names the provider.
    await c.query(
      `insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values
         ($1, 'google-41c@gmail.com', now(), '{"provider":"google"}'),
         ($2, 'antigo-41c@teste.ao', now(), '{}'),
         ($3, 'email-41c@teste.ao', now(), '{}'),
         ($4, 'staff-41c@ngueza.co.ao', now(), '{"app_role":"admin"}')`,
      [GOOGLE, OLDTIMER, EMAIL, STAFF])
    // Signed up before the 18+ statement was recorded anywhere.
    await c.query(
      `insert into legal_acceptances (profile_id, document_id, context)
       select $1, id, 'signup' from legal_current where kind in ('terms', 'privacy')`, [OLDTIMER])
  })
})
afterAll(clean)

const missing = (who: string) => asSystem(async (c) =>
  (await c.query<{ m: string[] }>(`select signup_requirements_missing($1) as m`, [who])).rows[0]!.m)

const recorded = (who: string) => asSystem(async (c) => ({
  documents: (await c.query<{ kind: string; version: string; context: string }>(
    `select d.kind, d.version, a.context from legal_acceptances a join legal_documents d on d.id = a.document_id
      where a.profile_id = $1 order by d.kind`, [who])).rows,
  adult: ((await c.query(`select 1 from age_confirmations where profile_id = $1`, [who])).rowCount ?? 0) > 0,
}))

const shownIds = async () => (await signupDocuments()).map((d) => d.id)

const refusal = { code: '23514', constraint: 'signup_acceptance_required' }

describe('what an account still lacks', () => {
  it('is everything for a Google account, only the 18+ statement for an older one, nothing for the demo client', async () => {
    expect(await missing(GOOGLE)).toEqual(['terms', 'privacy', 'age'])
    expect(await missing(OLDTIMER)).toEqual(['age'])
    expect(await missing(JOAO)).toEqual([])
    expect(await needsSignupAcceptance(GOOGLE)).toBe(true)
    expect(await needsSignupAcceptance(OLDTIMER)).toBe(true)
    expect(await needsSignupAcceptance(JOAO)).toBe(false)
  })

  it('never sends an administrator to the screen', async () => {
    expect(await missing(STAFF)).toEqual(['terms', 'privacy', 'age'])
    expect(await needsSignupAcceptance(STAFF)).toBe(false)
  })

  it('tells a signed-in user nothing about someone else (asked about another account, it answers "everything")', async () => {
    expect(await asUser(GOOGLE, async (c) =>
      (await c.query<{ m: string[] }>(`select signup_requirements_missing($1) as m`, [JOAO])).rows[0]!.m))
      .toEqual(['terms', 'privacy', 'age'])
  })

  it('is complete after an email sign-up, which now records the 18+ statement too', async () => {
    await recordSignupAcceptance(EMAIL)
    expect(await missing(EMAIL)).toEqual([])
    expect((await recorded(EMAIL)).adult).toBe(true)
  })
})

describe('the database refuses key writes until then', () => {
  it('refuses a booking request from a Google account that has not accepted', async () => {
    const r = await requestBooking(GOOGLE, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: new Date('2040-09-01T09:00:00Z'), endsAt: new Date('2040-09-01T22:00:00Z'), acceptsLegal: true,
    })
    expect(r.ok).toBe(false)
    expect(await asSystem(async (c) => (await c.query(`select 1 from bookings where client_id = $1`, [GOOGLE])).rowCount)).toBe(0)
  })

  it('refuses the same insert made straight through the API (PostgREST, the anon key and the user\'s own token)', async () => {
    await expect(asUser(GOOGLE, (c) => c.query(
      `insert into bookings (provider_id, client_id, resource_id, starts_at, ends_at)
       values ($1, $2, $3, '2040-09-02 09:00+00', '2040-09-02 22:00+00')`, [HORIZONTE, GOOGLE, SALAO])))
      .rejects.toMatchObject(refusal)
  })

  it('refuses a quote request, a supplier registration and a report', async () => {
    expect(await postQuoteRequest(GOOGLE, {
      categoryId: SALOES, locationId: TALATONA, description: 'Casamento para 200 pessoas em Talatona.',
    })).toMatchObject({ ok: false })
    await expect(asUser(GOOGLE, (c) => c.query(
      `insert into quote_requests (client_id, category_id, location_id, description)
       values ($1, $2, $3, 'Pedido directo pela API, sem aceitar os termos.')`, [GOOGLE, SALOES, TALATONA])))
      .rejects.toMatchObject(refusal)
    await expect(createProvider(GOOGLE, providerInput.parse({ name: 'Salão Sem Termos', categoryId: SALOES, locationId: TALATONA }),
      { acceptsSupplierTerms: true })).rejects.toMatchObject(refusal)
    // file_report() inserts as its owner, with the caller's auth.uid().
    await expect(fileAccountReport(GOOGLE, {
      target: 'provider', targetId: HORIZONTE, reason: 'wrong_info', detail: null, email: null,
    })).rejects.toMatchObject(refusal)
  })

  it('refuses reviews and quote offers before anything else about them is checked', async () => {
    await expect(asUser(GOOGLE, (c) => c.query(
      `insert into reviews (provider_id, author_id, rating_overall) values ($1, $2, 5)`, [HORIZONTE, GOOGLE])))
      .rejects.toMatchObject(refusal)
    await expect(asUser(OLDTIMER, (c) => c.query(
      `insert into quote_offers (quote_request_id, provider_id, price_minor, message)
       values (gen_random_uuid(), $1, 100000, 'x')`, [HORIZONTE])))
      .rejects.toMatchObject(refusal)
  })

  it('lets an administrator through, and the server', async () => {
    const r = await requestBooking(STAFF, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: new Date('2040-09-03T09:00:00Z'), endsAt: new Date('2040-09-03T22:00:00Z'), acceptsLegal: true,
    })
    expect(r.ok).toBe(true)
  })
})

describe('the screen records it, once, for the person only', () => {
  it('records terms and privacy at the versions shown, as an email sign-up does, and the 18+ statement', async () => {
    expect(await acceptSignupTerms(GOOGLE, await shownIds(), true)).toBe('ok')
    const r = await recorded(GOOGLE)
    expect(r.documents).toEqual([
      { kind: 'privacy', version: 'provisorio-2026-11', context: 'signup' },
      { kind: 'terms', version: 'provisorio-2026-11', context: 'signup' },
    ])
    expect(r.adult).toBe(true)
    expect(await missing(GOOGLE)).toEqual([])
    expect(await needsSignupAcceptance(GOOGLE)).toBe(false)
  })

  it('then lets the account book', async () => {
    expect(await acceptSignupTerms(GOOGLE, await shownIds(), true)).toBe('ok')
    const r = await requestBooking(GOOGLE, {
      providerId: HORIZONTE, resourceId: SALAO,
      startsAt: new Date('2040-09-04T09:00:00Z'), endsAt: new Date('2040-09-04T22:00:00Z'), acceptsLegal: true,
    })
    expect(r.ok).toBe(true)
  })

  it('asks an older account only for the 18+ statement, and records no second acceptance of the terms', async () => {
    expect(await acceptSignupTerms(OLDTIMER, [], true)).toBe('ok')
    const r = await recorded(OLDTIMER)
    expect(r.documents).toHaveLength(2)
    expect(r.adult).toBe(true)
  })

  it('refuses without the 18+ statement while it is missing, and records nothing', async () => {
    expect(await acceptSignupTerms(GOOGLE, await shownIds(), false)).toBe('age_required')
    expect(await recorded(GOOGLE)).toEqual({ documents: [], adult: false })
  })

  it('refuses a version that is no longer the one in force, so the person sees the new one', async () => {
    const shown = await shownIds()
    await asOwner((c) => c.query(
      `insert into legal_documents (kind, version, url, published_at)
       values ('terms', 'teste-41c-v2', '/termos', now() - interval '1 second')`))
    expect(await acceptSignupTerms(GOOGLE, shown, true)).toBe('stale')
    expect(await recorded(GOOGLE)).toEqual({ documents: [], adult: false })
    expect(await acceptSignupTerms(GOOGLE, await shownIds(), true)).toBe('ok')
    expect((await recorded(GOOGLE)).documents.find((d) => d.kind === 'terms')?.version).toBe('teste-41c-v2')
  })

  it('records once when pressed twice', async () => {
    const shown = await shownIds()
    await Promise.all([acceptSignupTerms(GOOGLE, shown, true), acceptSignupTerms(GOOGLE, shown, true)])
    expect((await recorded(GOOGLE)).documents).toHaveLength(2)
  })

  it('refuses a suspended account', async () => {
    await asSystem((c) => c.query(`update profiles set status = 'suspended' where id = $1`, [GOOGLE]))
    expect(await acceptSignupTerms(GOOGLE, await shownIds(), true)).toBe('forbidden')
  })

  it('cannot be written around: no session role inserts, changes or removes an 18+ record', async () => {
    await expect(asUser(GOOGLE, (c) => c.query(`insert into age_confirmations (profile_id) values ($1)`, [GOOGLE])))
      .rejects.toMatchObject({ code: '42501' })
    await recordSignupAcceptance(EMAIL)
    await expect(asUser(EMAIL, (c) => c.query(`delete from age_confirmations where profile_id = $1`, [EMAIL])))
      .rejects.toMatchObject({ code: '42501' })
    await expect(asUser(EMAIL, (c) => c.query(
      `update age_confirmations set confirmed_at = now() - interval '9 years' where profile_id = $1`, [EMAIL])))
      .rejects.toMatchObject({ code: '42501' })
  })
})
