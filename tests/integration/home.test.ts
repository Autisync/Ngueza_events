import { rm } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSystem, asVisitor } from '@/lib/db'
import { categoriesWithSupply, searchPicker } from '@/lib/categories'
import { footerLinks, freeVenuesOn, homeCatalogue, parceirosWithPhotos, verifiedCount, RAIL_CARDS } from '@/lib/home'
import { CONSENT_TEXT } from '@/lib/newsletter'
import { search } from '@/lib/search'
import { LIMITS, rateLimitKey } from '@/lib/rate-limit'
import { POST as joinFromFooter } from '@/app/api/novidades/route'

/**
 * Slice 76 (V5): what the home page and the footer read, as the visitor
 * they are read for, against the seeded demo catalogue.
 *
 * The demo venues have no photos, and the home rails show none without
 * one, so this file gives each a photo row (`<provider id>/home-test-…`,
 * under the provider's own prefix as 0055 requires) and removes them
 * afterwards. The seeded confirmed booking on 15 Dec 2037 (Salão
 * Horizonte, slice 43c) is the taken day.
 */

const TAKEN = '2037-12-15'
const NEXT_DAY = '2037-12-16'
const OUTBOX = '.outbox/test-home-mail.jsonl'
const IP = '203.0.113.76'
// rate_limit_hits stores sha256(bucket, NUL, ip), never the address
// (lib/rate-limit.ts): clean up the key the footer's limit really writes,
// or a sixth run within the hour gets «limite» instead of «ok».
const IP_KEY = rateLimitKey(LIMITS.waitlistIp.bucket, IP)

const provider = (slug: string) =>
  asSystem(async (c) => (await c.query<{ id: string }>(`select id from providers where slug = $1`, [slug])).rows[0]!.id)

async function addPhoto(slug: string) {
  const id = await provider(slug)
  await asSystem((c) => c.query(
    `insert into media (provider_id, kind, external_id, alt_text, sort_order)
     values ($1, 'image', $2, 'Fotografia de teste', 0)`,
    [id, `${id}/home-test-${slug}`],
  ))
}

const removePhoto = (slug: string) =>
  asSystem((c) => c.query(`delete from media where external_id like $1`, [`%/home-test-${slug}`]))

const VENUES = ['salao-horizonte-talatona', 'espaco-mirante-viana', 'centro-kianda-conferencias',
  'casa-da-baia', 'quinta-das-palmeiras', 'salao-central-cazenga']

beforeAll(async () => {
  process.env.MAIL_OUTBOX = OUTBOX
  await asSystem((c) => c.query(`delete from rate_limit_hits where key = $1`, [IP_KEY]))
  for (const slug of VENUES) await addPhoto(slug)
})

afterAll(async () => {
  await asSystem((c) => c.query(`delete from media where external_id like '%/home-test-%'`))
  await asSystem((c) => c.query(`delete from newsletter_subscribers where email like '%@home-teste.ao'`))
  await asSystem((c) => c.query(`delete from rate_limit_hits where key = $1`, [IP_KEY]))
  await rm(OUTBOX, { force: true })
})

describe('«Com datas livres neste sábado» (freeVenuesOn)', () => {
  it('lists real, public venues with a photo that the database says are free that day', async () => {
    const hits = await freeVenuesOn(TAKEN)
    const slugs = hits.map((h) => h.slug)
    expect(hits.length).toBeGreaterThanOrEqual(4)
    expect(hits.length).toBeLessThanOrEqual(RAIL_CARDS)
    for (const h of hits) {
      expect(h.supplierType).toBe('venue')
      expect(h.coverImageId).not.toBeNull()
      expect(h.isDemo).toBe(false)
      expect(h.resourceIds.length).toBeGreaterThan(0)
    }
    // Booked that day (the seed's confirmed booking): never «Livre».
    expect(slugs).not.toContain('salao-horizonte-talatona')
    // One of its two spaces is blocked that day, the other is free.
    expect(slugs).toContain('quinta-das-palmeiras')
    // Pending and unpublished: invisible to a visitor, photo or not.
    expect(slugs).not.toContain('salao-central-cazenga')
  })

  it('a day later the same venue is free again', async () => {
    expect((await freeVenuesOn(NEXT_DAY)).map((h) => h.slug)).toContain('salao-horizonte-talatona')
  })

  it('a visitor sees no booking row, so the answer cannot come from one', async () => {
    const rows = await asVisitor(async (c) => (await c.query(`select count(*)::int as n from bookings`)).rows[0].n)
    expect(rows).toBe(0)
  })

  it('never lists a venue without a photo', async () => {
    await removePhoto('espaco-mirante-viana')
    try {
      expect((await freeVenuesOn(NEXT_DAY)).map((h) => h.slug)).not.toContain('espaco-mirante-viana')
    } finally {
      await addPhoto('espaco-mirante-viana')
    }
  })

  it('never lists a venue with no active space: it has no day to be free on', async () => {
    const id = await provider('casa-da-baia')
    const active = await asSystem(async (c) =>
      (await c.query<{ id: string }>(`select id from resources where provider_id = $1 and is_active`, [id])).rows.map((r) => r.id))
    await asSystem((c) => c.query(`update resources set is_active = false where id = any($1::uuid[])`, [active]))
    try {
      expect((await freeVenuesOn(NEXT_DAY)).map((h) => h.slug)).not.toContain('casa-da-baia')
      // Without the venue filter, search() still lists it (no date asked).
      expect((await search({})).hits.map((h) => h.slug)).toContain('casa-da-baia')
    } finally {
      await asSystem((c) => c.query(`update resources set is_active = true where id = any($1::uuid[])`, [active]))
    }
  })

  it('leaves the example profiles out: they are never bookable', async () => {
    const id = await provider('centro-kianda-conferencias')
    await asSystem((c) => c.query(`update providers set is_demo = true where id = $1`, [id]))
    try {
      expect((await freeVenuesOn(NEXT_DAY)).map((h) => h.slug)).not.toContain('centro-kianda-conferencias')
    } finally {
      await asSystem((c) => c.query(`update providers set is_demo = false where id = $1`, [id]))
    }
  })
})

describe('the other home lists', () => {
  it('the search card offers exactly what /procurar offers, and the rail only those', async () => {
    const home = await homeCatalogue()
    const procurar = await asVisitor(async (c) => searchPicker(await categoriesWithSupply(c)))
    expect(home.picker.options.map((o) => o.id)).toEqual(procurar.options.map((o) => o.id))
    const offered = new Set(home.picker.options.map((o) => o.id))
    expect(home.rail.length).toBeGreaterThan(0)
    for (const tile of home.rail) expect(offered.has(tile.id)).toBe(true)
    // A real parceiro's cover photo for the tile, once one exists.
    expect(home.rail.some((t) => t.coverImageId?.includes('/home-test-'))).toBe(true)
    // One vertical open in the seed: no pills.
    expect(home.verticals).toEqual([])
    expect(home.municipalities.length).toBeGreaterThan(0)
  })

  it('promises the hours to answer that the expiry itself uses, read as the visitor', async () => {
    const { answerHours } = await homeCatalogue()
    const expiry = await asSystem(async (c) => Number((await c.query<{ h: string }>(
      `select (extract(epoch from booking_hold_window('requested')) / 3600)::text as h`)).rows[0]!.h))
    expect(answerHours).toBe(expiry)
    expect(answerHours).toBeGreaterThan(0)
  })

  it('the fallback rail holds parceiros with a photo only', async () => {
    const hits = await parceirosWithPhotos()
    expect(hits.length).toBeGreaterThan(0)
    for (const h of hits) expect(h.coverImageId).not.toBeNull()
  })

  it('shows no verified count under the floor', async () => {
    expect(await verifiedCount()).toBeNull()
  })
})

describe('the footer’s rows', () => {
  it('lists zones where a listing a visitor can open is, the most supplied first', async () => {
    const { zones, categories } = await footerLinks()
    const names = zones.map((z) => z.label)
    expect(names[0]).toBe('Belas') // Casa da Baía and Quinta das Palmeiras
    expect(names).toEqual(expect.arrayContaining(['Talatona', 'Viana', 'Ingombota']))
    // Salão Central is unpublished: Cazenga has nothing a visitor can open.
    expect(names).not.toContain('Cazenga')
    for (const z of zones) expect(z.href).toMatch(/^\/procurar\?zona=[0-9a-f-]{36}$/)
    expect(categories.map((c) => c.href)).toContain('/procurar?categoria=saloes-de-festas')
    expect(categories.length).toBeLessThanOrEqual(5)
  })
})

describe('the footer’s newsletter (POST /api/novidades)', () => {
  const post = (fields: Record<string, string>, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) =>
    joinFromFooter(new Request('http://localhost/api/novidades', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-real-ip': IP, ...headers },
      body: new URLSearchParams(fields).toString(),
    }))

  const rows = (email: string) => asSystem(async (c) => (await c.query(
    `select s.status, s.source, e.action, e.consent_text, e.source_url
       from newsletter_subscribers s left join newsletter_consent_events e on e.subscriber_id = s.id
      where s.email = $1`, [email])).rows)

  it('subscribes, records the stored consent text and the page, and goes back to that page', async () => {
    const res = await post({ email: 'Ana@Home-Teste.ao', consent: 'on', from: '/procurar?categoria=saloes-de-festas' })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/procurar?categoria=saloes-de-festas&novidades=ok#novidades')
    expect(await rows('ana@home-teste.ao')).toEqual([{
      status: 'pending', source: 'footer', action: 'subscribed', consent_text: CONSENT_TEXT, source_url: '/procurar',
    }])
  })

  it('keeps no token from the page in the consent trail', async () => {
    // /cancelar/<token> draws the public footer; its token unsubscribes.
    const token = 'b'.repeat(48)
    const res = await post({ email: 'teo@home-teste.ao', consent: 'on', from: `/cancelar/${token}` })
    expect(res.headers.get('location')).toBe(`/cancelar/${token}?novidades=ok#novidades`)
    const trail = await rows('teo@home-teste.ao')
    expect(trail).toHaveLength(1)
    expect(trail[0]!.source_url).toBe('/cancelar')
  })

  it('answers a duplicate exactly like a new address, with no second row or consent', async () => {
    const res = await post({ email: 'ana@home-teste.ao', consent: 'on', from: '/' })
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/?novidades=ok#novidades')
    expect(await rows('ana@home-teste.ao')).toHaveLength(1)
  })

  it('without consent or with a bad address, says so and stores nothing', async () => {
    const noConsent = await post({ email: 'bia@home-teste.ao', from: '/ajuda' })
    expect(noConsent.headers.get('location')).toBe('/ajuda?novidades=consentimento#novidades')
    const bad = await post({ email: 'nao-e-email', consent: 'on', from: '/ajuda' })
    expect(bad.headers.get('location')).toBe('/ajuda?novidades=email#novidades')
    expect(await rows('bia@home-teste.ao')).toEqual([])
  })

  it('never sends a visitor off the site', async () => {
    const res = await post({ email: 'nao-e-email', consent: 'on', from: '//evil.example/x' })
    expect(res.headers.get('location')).toBe('/?novidades=email#novidades')
  })

  it('refuses a post from another site', async () => {
    const res = await post({ email: 'eva@home-teste.ao', consent: 'on' }, { 'sec-fetch-site': 'cross-site' })
    expect(res.status).toBe(403)
    expect(await rows('eva@home-teste.ao')).toEqual([])
  })
})
