import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem } from '@/lib/db'
import { reportQueue } from '@/lib/admin'
import { bookingDetail, clientBookings } from '@/lib/booking'
import {
  decideReport, hiddenContentPage, hiddenForProvider, myReviewForBooking, restoreContent,
} from '@/lib/moderation'
import { render } from '@/lib/notify'
import { ownedPhotos, setCover } from '@/lib/photos'
import { getProvider } from '@/lib/provider'
import { providerReviews } from '@/lib/reviews'
import { acceptOffer, offersOnRequest } from '@/lib/quotes'
import { search } from '@/lib/search'
import { supplierOverview } from '@/lib/dashboard'
import sitemap from '@/app/sitemap'

/**
 * Slice 58c: upholding a report can hide what was reported. Each read
 * runs as the person it is for (a visitor through asVisitor inside the
 * lib functions, the owner, the review's author, an administrator), so
 * what this proves is what RLS and the definer functions of 0066 let
 * through. The per-role refusals are in tests/sql/22_moderation_hide.sql.
 */

// Seeded people only: provisioning.test.ts counts profiles by role, and
// bookings (append-only events) keep anyone who made one from being
// deleted. The owner of the seed's one unpublished supplier owns the two
// listings below as well.
const ADMIN = '40000000-0000-0000-0000-000000000099'
const OWNER = '40000000-0000-0000-0000-000000000006'
const ANA = '40000000-0000-0000-0000-000000000090'     // reviews the venue, books the listing
const RUI = '40000000-0000-0000-0000-000000000091'     // João: reviews the venue
const REPORTER = RUI
const TAG = 'it58c'

let venue: string        // stays public; its review and photos get hidden
let listing: string      // the whole listing gets hidden
let venueSlug: string
let listingSlug: string
let category: string
let bookingAna: string   // Ana's completed booking at the venue (her review)
let bookingListing: string
let reviewAna: string
let reviewRui: string
let photoA: string       // the cover
let photoB: string

async function report(targetType: string, targetId: string, reason: string, by = REPORTER): Promise<string> {
  return asSystem(async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `insert into reports (reporter_id, reporter_verified, target_type, target_id, reason, detail)
       values ($1, true, $2, $3, $4, 'Escrito pelo denunciante') returning id`,
      [by, targetType, targetId, reason],
    )
    return rows[0]!.id
  })
}

async function outboxFor(recipient: string, kind: string) {
  return asSystem(async (c) => (await c.query<{ kind: string; context: Record<string, unknown> }>(
    `select kind, context from notification_outbox where recipient_id = $1 and kind = $2 order by id`,
    [recipient, kind],
  )).rows)
}

// booking_events is append-only (0006), so the bookings, and with them
// the two listings, are made once and kept; everything else is remade
// for each test (audit_log is append-only too: its rows stay). After the file the listings are unpublished, so no other
// test's search meets them.
async function clean() {
  await asSystem(async (c) => {
    const mine = `select id from providers where slug like 't-${TAG}%'`
    await c.query(`delete from content_hides where provider_id in (${mine})`)
    await c.query(`delete from notification_outbox where source_table = 'content_hides'`)
    await c.query(`delete from reports where target_id in (${mine})
                      or target_id in (select id from reviews where provider_id in (${mine}))
                      or target_id in (select id from media where provider_id in (${mine}))
                      or target_id in (select id from bookings where provider_id in (${mine}))`)
    await c.query(`delete from quote_requests where description like '${TAG}:%'`)
    await c.query(`delete from reviews where provider_id in (${mine})`)
    await c.query(`delete from media where provider_id in (${mine})`)
  })
}

beforeEach(async () => {
  await clean()
  await asSystem(async (c) => {
    const listingOf = async (tag: string) => {
      const found = await c.query<{ id: string }>(`select id from providers where slug = $1`, [`t-${tag}-venue`])
      const id = found.rows[0]?.id
        ?? (await c.query<{ id: string }>(`select tests_provider($1, 'venue', $2) as id`, [OWNER, tag])).rows[0]!.id
      await c.query(`update providers set is_published = true where id = $1 and not is_published`, [id])
      return id
    }
    venue = await listingOf(TAG)
    listing = await listingOf(`${TAG}l`)
    const p = await c.query<{ id: string; slug: string; category_id: string }>(
      `select id, slug, category_id from providers where id in ($1, $2)`, [venue, listing])
    venueSlug = p.rows.find((r) => r.id === venue)!.slug
    listingSlug = p.rows.find((r) => r.id === listing)!.slug
    category = p.rows.find((r) => r.id === venue)!.category_id

    const book = async (provider: string, client: string, daysAgo: number) => {
      const found = await c.query<{ id: string }>(
        `select id from bookings where provider_id = $1 and client_id = $2`, [provider, client])
      return found.rows[0]?.id ?? (await c.query<{ id: string }>(
        `insert into bookings (provider_id, client_id, resource_id, status, starts_at, ends_at)
         select $1, $2, r.id, 'completed', now() - make_interval(days => $3), now() - make_interval(days => $3 - 1)
           from resources r where r.provider_id = $1 returning id`, [provider, client, daysAgo])).rows[0]!.id
    }
    bookingAna = await book(venue, ANA, 20)
    const bookingRui = await book(venue, RUI, 10)
    bookingListing = await book(listing, ANA, 30)

    const review = async (provider: string, author: string, booking: string, rating: number, comment: string) =>
      (await c.query<{ id: string }>(
        `insert into reviews (provider_id, author_id, booking_id, rating_overall, comment)
         values ($1, $2, $3, $4, $5) returning id`, [provider, author, booking, rating, comment])).rows[0]!.id
    reviewAna = await review(venue, ANA, bookingAna, 1, 'Comentário denunciado')
    reviewRui = await review(venue, RUI, bookingRui, 5, 'Excelente')
    await review(listing, ANA, bookingListing, 4, 'Sobre a página que vai ser escondida')

    const photo = async (provider: string, key: string) => (await c.query<{ id: string }>(
      `insert into media (provider_id, kind, external_id) values ($1, 'image', $2) returning id`,
      [provider, provider + key])).rows[0]!.id
    photoA = await photo(venue, '/a')
    photoB = await photo(venue, '/b')
    await photo(listing, '/q')
  })
})

afterAll(async () => {
  await clean()
  await asSystem((c) => c.query(`update providers set is_published = false where slug like 't-${TAG}%'`))
})

const hitsFor = async () => (await search({ categoryId: category, limit: 50 })).hits

describe('deciding a report (slice 58c)', () => {
  it('needs hide or keep to uphold a listing, review or photo; a booking hides nothing', async () => {
    const r = await report('review', reviewAna, 'fake_review')
    expect(await decideReport(ADMIN, r, 'upheld')).toEqual({ ok: false, reason: 'choice_required' })
    // Refused: still open, nothing hidden.
    expect((await reportQueue(ADMIN)).some((q) => q.id === r)).toBe(true)

    const b = await report('booking', bookingAna, 'no_show', ANA)
    expect(await decideReport(ADMIN, b, 'upheld', { hide: true })).toEqual({ ok: false, reason: 'not_applicable' })
    expect(await decideReport(ADMIN, b, 'upheld')).toEqual({ ok: true, outcome: 'kept' })

    expect(await decideReport(ADMIN, r, 'dismissed', { hide: true })).toEqual({ ok: false, reason: 'not_applicable' })
    expect(await decideReport(ADMIN, r, 'upheld', { hide: false })).toEqual({ ok: true, outcome: 'kept' })
    expect((await providerReviews(venue)).map((x) => x.id)).toContain(reviewAna)
  })

  it('is an administrator\'s only', async () => {
    const r = await report('provider', venue, 'fake_listing')
    await expect(decideReport(OWNER, r, 'upheld', { hide: true })).rejects.toMatchObject({ code: '42501' })
    await expect(restoreContent(OWNER, '00000000-0000-0000-0000-000000000000')).rejects.toMatchObject({ code: '42501' })
  })

  it('two administrators deciding one report at once: one decides, the other is told', async () => {
    // Two connections; the seed has one administrator, and what matters is
    // two transactions, not two names. tests/concurrency-moderation.sh
    // runs the same race deterministically, with two administrators.
    const r = await report('review', reviewAna, 'fake_review')
    const results = await Promise.all([
      decideReport(ADMIN, r, 'upheld', { hide: true }),
      decideReport(ADMIN, r, 'dismissed'),
    ])
    const outcomes = results.map((x) => (x.ok ? x.outcome : x.reason)).sort()
    expect(outcomes.filter((o) => o === 'already_decided')).toHaveLength(1)
    expect(outcomes.some((o) => o === 'hidden' || o === 'dismissed')).toBe(true)
    const status = await asSystem(async (c) => (await c.query(`select status from reports where id = $1`, [r])).rows[0].status)
    expect(['upheld', 'dismissed']).toContain(status)
    // The winner's decision stands whole: hidden exactly when it was upheld.
    const hides = await asSystem(async (c) => Number((await c.query(
      `select count(*) from content_hides where target_id = $1 and restored_at is null`, [reviewAna])).rows[0].count))
    expect(hides).toBe(status === 'upheld' ? 1 : 0)
  })

  it('two reports of one photo upheld at once hide it once', async () => {
    const r1 = await report('media', photoB, 'offensive')
    const r2 = await report('media', photoB, 'misleading_photos', ANA)
    const results = await Promise.all([
      decideReport(ADMIN, r1, 'upheld', { hide: true }),
      decideReport(ADMIN, r2, 'upheld', { hide: true }),
    ])
    expect(results.map((x) => (x.ok ? x.outcome : x.reason)).sort()).toEqual(['already_hidden', 'hidden'])
    expect(await outboxFor(OWNER, 'content_hidden')).toHaveLength(1)
  })
})

describe('a hidden review', () => {
  it('leaves the public list, the score and the count everywhere; its author still reads it, marked', async () => {
    const before = await getProvider(venueSlug)
    expect(before!.reviewCount).toBe(2)
    expect(before!.ratingAverage).toBe(3)

    const r = await report('review', reviewAna, 'fake_review')
    expect(await decideReport(ADMIN, r, 'upheld', { hide: true, note: 'Nota interna da equipa' }))
      .toEqual({ ok: true, outcome: 'hidden' })

    // Visitors: the page's list and score, and search's card.
    expect((await providerReviews(venue)).map((x) => x.id)).toEqual([reviewRui])
    const after = await getProvider(venueSlug)
    expect(after!.reviewCount).toBe(1)
    expect(after!.ratingAverage).toBe(5)
    const hit = (await hitsFor()).find((h) => h.id === venue)!
    expect(hit.reviewCount).toBe(1)
    expect(hit.ratingAverage).toBe(5)

    // The supplier's own dashboard counts what the public counts.
    const overview = await supplierOverview(OWNER, venue)
    expect(overview.ratingCount).toBe(1)
    expect(overview.ratingAverage).toBe(5)

    // Its author: still there, with the reason and nothing else.
    expect(await myReviewForBooking(ANA, bookingAna)).toMatchObject({ id: reviewAna, hiddenReason: 'fake_review' })
    expect(await myReviewForBooking(RUI, bookingAna)).toBeNull()

    // Told by email and in the inbox, without the reporter or the note.
    const [mail] = await outboxFor(ANA, 'content_hidden')
    expect(mail).toBeDefined()
    const { subject, text } = render(mail!.kind, mail!.context)
    expect(subject).toContain('avaliação')
    expect(text).toContain('Avaliação falsa')
    expect(`${subject}\n${text}\n${JSON.stringify(mail!.context)}`).not.toMatch(/denunciante|Nota interna/i)
    expect(text).toContain(`/reservas/${bookingAna}#avaliacao`)

    // Restored: back in the list and the score, and the author is told.
    const page = await hiddenContentPage(ADMIN)
    const hide = page.items.find((h) => h.targetId === reviewAna)!
    expect(hide).toMatchObject({ targetType: 'review', reason: 'fake_review', excerpt: 'Comentário denunciado', exists: true })
    expect(await restoreContent(ADMIN, hide.id, 'Revisto')).toBe('restored')
    expect(await restoreContent(ADMIN, hide.id)).toBe('not_hidden')
    expect((await getProvider(venueSlug))!.reviewCount).toBe(2)
    expect(await myReviewForBooking(ANA, bookingAna)).toMatchObject({ hiddenReason: null })
    expect(await outboxFor(ANA, 'content_restored')).toHaveLength(1)
  })
})

describe('a hidden photograph', () => {
  it('leaves the page and search; the next photo is the cover; the owner sees it, marked, and cannot make it the cover', async () => {
    expect((await hitsFor()).find((h) => h.id === venue)!.coverImageId).toBe(`${venue}/a`)
    const r = await report('media', photoA, 'misleading_photos')
    expect(await decideReport(ADMIN, r, 'upheld', { hide: true })).toEqual({ ok: true, outcome: 'hidden' })

    const page = await getProvider(venueSlug)
    expect(page!.photos.map((p) => p.externalId)).toEqual([`${venue}/b`])
    expect((await hitsFor()).find((h) => h.id === venue)!.coverImageId).toBe(`${venue}/b`)

    const owned = await ownedPhotos(OWNER, venue)
    expect(owned.map((p) => [p.externalId, p.isCover, p.hiddenReason])).toEqual([
      [`${venue}/b`, true, null],
      [`${venue}/a`, false, 'misleading_photos'],
    ])
    expect(await setCover(OWNER, venue, photoA)).toBe(false)
    expect((await ownedPhotos(OWNER, venue))[0]!.id).toBe(photoB)

    const [mail] = await outboxFor(OWNER, 'content_hidden')
    const { text } = render(mail!.kind, mail!.context)
    expect(text).toContain('Fotografias enganosas')
    expect(text).toContain(`/painel/${venue}/fotos`)
  })
})

describe('a hidden listing', () => {
  it('leaves search, its page, its reviews and the sitemap; its owner and its clients keep what is theirs', async () => {
    expect((await hitsFor()).some((h) => h.id === listing)).toBe(false) // another category tag
    const listingCategory = await asSystem(async (c) =>
      (await c.query(`select category_id from providers where id = $1`, [listing])).rows[0].category_id)
    const inSearch = async () => (await search({ categoryId: listingCategory, limit: 50 })).hits.some((h) => h.id === listing)
    const inSitemap = async () => (await sitemap()).some((e) => e.url.endsWith(`/fornecedor/${listingSlug}`))
    expect(await inSearch()).toBe(true)
    expect(await inSitemap()).toBe(true)

    const r = await report('provider', listing, 'wrong_info')
    const other = await report('provider', listing, 'fake_listing', ANA)
    expect(await decideReport(ADMIN, r, 'upheld', { hide: true })).toEqual({ ok: true, outcome: 'hidden' })

    expect(await getProvider(listingSlug)).toBeNull()
    expect(await inSearch()).toBe(false)
    expect(await inSitemap()).toBe(false)
    expect(await providerReviews(listing)).toEqual([])
    // Hiding the listing hid nothing of the owner's other business.
    expect(await getProvider(venueSlug)).not.toBeNull()

    // The owner: told why, on the painel.
    expect(await hiddenForProvider(OWNER, listing)).toMatchObject([{ targetType: 'provider', reason: 'wrong_info' }])
    expect(await hiddenForProvider(OWNER, venue)).toEqual([])
    expect(await hiddenForProvider(ANA, listing)).toEqual([])

    // The client with a booking there keeps it, with the supplier's name.
    expect((await clientBookings(ANA)).some((b) => b.id === bookingListing)).toBe(true)
    expect((await bookingDetail(ANA, bookingListing))?.providerName).toBe('Fornecedor it58cl')

    // A second report of it, filed before the hide: the queue says it is
    // already hidden, and upholding it does not hide it twice.
    expect((await reportQueue(ADMIN)).find((q) => q.id === other)!.alreadyHidden).toBe(true)
    expect(await decideReport(ADMIN, other, 'upheld', { hide: true })).toEqual({ ok: true, outcome: 'already_hidden' })
    // The queue sends keep for such a report: the answer is still "it is
    // hidden", never «O conteúdo continua visível».
    const third = await report('provider', listing, 'offensive', OWNER)
    expect(await decideReport(ADMIN, third, 'upheld', { hide: false })).toEqual({ ok: true, outcome: 'already_hidden' })

    const hide = (await hiddenContentPage(ADMIN)).items.find((h) => h.targetId === listing)!
    expect(await restoreContent(ADMIN, hide.id)).toBe('restored')
    expect(await getProvider(listingSlug)).not.toBeNull()
    expect(await inSearch()).toBe(true)
    expect(await inSitemap()).toBe(true)
  })

  it('an offer it made stays on the client\'s request but cannot be accepted until it is back', async () => {
    const { request, fromListing, fromVenue } = await asSystem(async (c) => {
      const qr = (await c.query<{ id: string }>(
        `insert into quote_requests (client_id, category_id, location_id, description)
         select $1, p.category_id, p.location_id, '${TAG}: espaço para 80 pessoas' from providers p where p.id = $2
         returning id`, [ANA, listing])).rows[0]!.id
      const offer = async (provider: string, price: number) => (await c.query<{ id: string }>(
        `insert into quote_offers (quote_request_id, provider_id, price_minor) values ($1, $2, $3) returning id`,
        [qr, provider, price])).rows[0]!.id
      return { request: qr, fromListing: await offer(listing, 100000), fromVenue: await offer(venue, 120000) }
    })
    expect(await decideReport(ADMIN, await report('provider', listing, 'wrong_info'), 'upheld', { hide: true }))
      .toEqual({ ok: true, outcome: 'hidden' })

    // Shown on «Os meus pedidos», marked; the page has no link or button for it.
    // Both offers were inserted in one transaction, so they share created_at
    // and their order is the ids' (random): compare as a set.
    const offers = await offersOnRequest(ANA, request)
    const byId = (a: [string, boolean], b: [string, boolean]) => a[0].localeCompare(b[0])
    expect(offers.map((o): [string, boolean] => [o.id, o.providerPublic]).sort(byId))
      .toEqual(([[fromListing, false], [fromVenue, true]] as [string, boolean][]).sort(byId))

    // Accepting it is refused before anything changes: the request stays
    // open and the other offer live (the bug: it closed the request,
    // declined the rest, and sent the client to a page that 404s).
    expect(await acceptOffer(ANA, fromListing)).toEqual({ ok: false, reason: 'unavailable' })
    expect((await offersOnRequest(ANA, request)).map((o) => o.status)).toEqual(['submitted', 'submitted'])
    expect(await asSystem(async (c) =>
      (await c.query(`select status from quote_requests where id = $1`, [request])).rows[0].status)).toBe('open')

    const hide = (await hiddenContentPage(ADMIN)).items.find((h) => h.targetId === listing)!
    expect(await restoreContent(ADMIN, hide.id)).toBe('restored')
    expect(await acceptOffer(ANA, fromListing)).toEqual({ ok: true, providerSlug: listingSlug })
  })

  it('the hidden list pages by keyset, newest first', async () => {
    await decideReport(ADMIN, await report('media', photoA, 'offensive'), 'upheld', { hide: true })
    await decideReport(ADMIN, await report('media', photoB, 'offensive'), 'upheld', { hide: true })
    const first = await hiddenContentPage(ADMIN, { limit: 1 })
    expect(first.items).toHaveLength(1)
    expect(first.next).not.toBeNull()
    const second = await hiddenContentPage(ADMIN, { limit: 1, after: first.next })
    expect(second.items).toHaveLength(1)
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id)
    expect([first.items[0]!.targetId, second.items[0]!.targetId].sort()).toEqual([photoA, photoB].sort())
  })
})
