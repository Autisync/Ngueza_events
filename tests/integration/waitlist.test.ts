import { readFile, rm } from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { asSystem, asVisitor } from '@/lib/db'
import { CONFIRM_TOKEN_DAYS, confirm, subscribe, tokenDigest, unsubscribe } from '@/lib/newsletter'

/**
 * Slice 00.5 acceptance criteria, asserted against a real database and a
 * real outbox. These are the statements in spec/slices/00.5-waitlist.md.
 */

const OUTBOX = '.outbox/test-mail.jsonl'

async function outbox(): Promise<Array<{ to: string; text: string; kind: string; from: string }>> {
  try {
    const raw = await readFile(OUTBOX, 'utf8')
    return raw.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}

function linkFrom(text: string, path: string): string {
  const match = text.match(new RegExp(`/${path}/([a-f0-9]{48})`))
  if (!match?.[1]) throw new Error(`no ${path} link in: ${text}`)
  return match[1]
}

const row = (email: string) =>
  asSystem(async (c) => {
    const { rows } = await c.query(
      `select id, status, interests, source, confirm_token, unsubscribe_token,
              confirmed_at, unsubscribed_at, last_sent_at
         from newsletter_subscribers where email = $1`,
      [email],
    )
    return rows[0] ?? null
  })

const backdateLastSent = (email: string, minutesAgo: number) =>
  asSystem((c) =>
    c.query(
      `update newsletter_subscribers set last_sent_at = now() - ($2 || ' minutes')::interval
         where email = $1`,
      [email, String(minutesAgo)],
    ),
  )

const consentEvents = (subscriberId: string) =>
  asSystem(async (c) => {
    const { rows } = await c.query(
      `select action, consent_text, source_url from newsletter_consent_events
        where subscriber_id = $1 order by created_at, id`,
      [subscriberId],
    )
    return rows
  })

const base = {
  audience: 'client' as const,
  categories: [],
  locations: [],
  source: 'waitlist' as const,
  consent: true as const,
}

beforeAll(() => {
  process.env.MAIL_OUTBOX = OUTBOX
})

beforeEach(async () => {
  await rm(OUTBOX, { force: true })
  await asSystem((c) => c.query(`delete from newsletter_subscribers where email like '%@teste.ao'`))
})

afterAll(async () => {
  await rm(OUTBOX, { force: true })
  await asSystem((c) => c.query(`delete from newsletter_subscribers where email like '%@teste.ao'`))
})

describe('waitlist', () => {
  it('1. creates a pending row and a consent event carrying the exact wording', async () => {
    await subscribe({ ...base, email: 'a@teste.ao' }, { ip: '41.223.0.1', url: '/' })

    const r = await row('a@teste.ao')
    expect(r.status).toBe('pending')
    expect(r.source).toBe('waitlist')

    const events = await consentEvents(r.id)
    expect(events).toHaveLength(1)
    expect(events[0]!.action).toBe('subscribed')
    expect(events[0]!.consent_text).toContain('Aceito receber novidades da NGUEZA')
    expect(events[0]!.source_url).toBe('/')
  })

  it('1b. records free-text "other" category and zone alongside the real interests', async () => {
    await subscribe(
      {
        ...base,
        email: 'other@teste.ao',
        otherCategory: 'Aluguer de tendas',
        otherLocation: 'Bengo (fora de Luanda)',
      },
      {},
    )

    const r = await row('other@teste.ao')
    expect(r.interests.other_category).toBe('Aluguer de tendas')
    expect(r.interests.other_location).toBe('Bengo (fora de Luanda)')
  })

  it('1c. omits other_category/other_location entirely when left blank — no empty-string noise', async () => {
    await subscribe({ ...base, email: 'noother@teste.ao' }, {})

    const r = await row('noother@teste.ao')
    expect(r.interests.other_category).toBeUndefined()
    expect(r.interests.other_location).toBeUndefined()
  })

  it('2. sends nothing but the confirmation until the link is followed', async () => {
    await subscribe({ ...base, email: 'b@teste.ao' }, {})
    const sent = await outbox()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.to).toBe('b@teste.ao')
    expect(sent[0]!.text).toContain('/confirmar/')
    // Marketing identity, separate from booking mail.
    expect(sent[0]!.kind).toBe('marketing')
  })

  it('3. confirming stamps the row and writes a confirmed event', async () => {
    await subscribe({ ...base, email: 'c@teste.ao' }, {})
    const token = linkFrom((await outbox())[0]!.text, 'confirmar')

    expect(await confirm(token)).toBe('confirmed')

    const r = await row('c@teste.ao')
    expect(r.status).toBe('confirmed')
    expect(r.confirmed_at).not.toBeNull()
    expect((await consentEvents(r.id)).map((e) => e.action)).toEqual(['subscribed', 'confirmed'])
  })

  it('4. confirming twice is idempotent — no duplicate event, no error', async () => {
    await subscribe({ ...base, email: 'd@teste.ao' }, {})
    const token = linkFrom((await outbox())[0]!.text, 'confirmar')

    expect(await confirm(token)).toBe('confirmed')
    expect(await confirm(token)).toBe('confirmed')

    const r = await row('d@teste.ao')
    expect((await consentEvents(r.id)).filter((e) => e.action === 'confirmed')).toHaveLength(1)
  })

  it('5. a duplicate address creates no second row and reveals nothing', async () => {
    await subscribe({ ...base, email: 'e@teste.ao' }, {})
    const token = linkFrom((await outbox())[0]!.text, 'confirmar')
    await confirm(token)

    // Resolves identically to a fresh signup — the caller cannot tell.
    await expect(subscribe({ ...base, email: 'e@teste.ao' }, {})).resolves.toBeUndefined()

    const count = await asSystem(async (c) => {
      const { rows } = await c.query(
        `select count(*)::int as n from newsletter_subscribers where email = $1`,
        ['e@teste.ao'],
      )
      return rows[0]!.n
    })
    expect(count).toBe(1)

    // And a confirmed address is not mailed again.
    expect(await outbox()).toHaveLength(1)
  })

  it('5b. resubmitting a pending address within the cooldown does not resend — the anonymous, unauthenticated form has no other rate limit, so this is what stops it being an email bomb', async () => {
    await subscribe({ ...base, email: 'f@teste.ao' }, {})
    await subscribe({ ...base, email: 'f@teste.ao' }, {})
    await subscribe({ ...base, email: 'f@teste.ao' }, {})

    expect(await outbox()).toHaveLength(1)
  })

  it('5c. a pending address gets its confirmation resent once the cooldown has passed', async () => {
    await subscribe({ ...base, email: 'g2@teste.ao' }, {})
    await backdateLastSent('g2@teste.ao', 10)

    await subscribe({ ...base, email: 'g2@teste.ao' }, {})

    const sent = await outbox()
    expect(sent).toHaveLength(2)

    // The newest link is the one that works.
    const token = linkFrom(sent[1]!.text, 'confirmar')
    expect(await confirm(token)).toBe('confirmed')
  })

  it('5d. more than 10 new signups from one IP in an hour are silently rejected — the smaller table-bloat problem the resend cooldown does not cover', async () => {
    const ip = '41.223.0.99'
    for (let i = 0; i < 10; i++) {
      await subscribe({ ...base, email: `ip${i}@teste.ao` }, { ip })
    }

    // 11th from the same IP: rejected, no row, no email.
    await subscribe({ ...base, email: 'ip10@teste.ao' }, { ip })
    expect(await row('ip10@teste.ao')).toBeNull()

    // A different IP is unaffected.
    await subscribe({ ...base, email: 'ip-other@teste.ao' }, { ip: '41.223.0.100' })
    expect(await row('ip-other@teste.ao')).not.toBeNull()
  })

  it('6. unsubscribe works from the token alone, with no sign-in', async () => {
    await subscribe({ ...base, email: 'g@teste.ao' }, {})
    await confirm(linkFrom((await outbox())[0]!.text, 'confirmar'))

    const r = await row('g@teste.ao')
    expect(await unsubscribe(r.unsubscribe_token)).toBe('unsubscribed')

    const after = await row('g@teste.ao')
    expect(after.status).toBe('unsubscribed')
    expect(after.unsubscribed_at).not.toBeNull()
    expect((await consentEvents(r.id)).map((e) => e.action))
      .toEqual(['subscribed', 'confirmed', 'unsubscribed'])
  })

  it('7. interests are stored as ids, so the digest can join on them', async () => {
    const { categoryId, locationId } = await asSystem(async (c) => {
      const cat = await c.query(`select id from categories where slug = 'saloes-de-festas'`)
      const loc = await c.query(`select id from locations where slug = 'talatona'`)
      return { categoryId: cat.rows[0]!.id, locationId: loc.rows[0]!.id }
    })

    await subscribe(
      { ...base, email: 'h@teste.ao', categories: [categoryId], locations: [locationId], eventMonth: '2026-12' },
      {},
    )

    const r = await row('h@teste.ao')
    expect(r.interests.categories).toEqual([categoryId])
    expect(r.interests.locations).toEqual([locationId])
    expect(r.interests.event_month).toBe('2026-12')

    // The join the monthly "New in Talatona" digest will actually run.
    const digestAudience = () =>
      asSystem(async (c) => {
        const { rows } = await c.query<{ email: string }>(
          `select s.email from newsletter_sendable s
             where s.interests -> 'locations' ? $1`,
          [locationId],
        )
        return rows.map((r) => r.email)
      })

    // Interests match, but consent is not confirmed — so no mail.
    expect(await digestAudience()).not.toContain('h@teste.ao')

    await confirm(linkFrom((await outbox())[0]!.text, 'confirmar'))

    expect(await digestAudience()).toContain('h@teste.ao')
  })

  it('8. an unconfirmed address is never in the sendable audience', async () => {
    await subscribe({ ...base, email: 'i@teste.ao' }, {})
    const before = await asSystem(async (c) => {
      const { rows } = await c.query(`select 1 from newsletter_sendable where email = $1`, ['i@teste.ao'])
      return rows.length
    })
    expect(before).toBe(0)

    await confirm(linkFrom((await outbox())[0]!.text, 'confirmar'))

    const after = await asSystem(async (c) => {
      const { rows } = await c.query(`select 1 from newsletter_sendable where email = $1`, ['i@teste.ao'])
      return rows.length
    })
    expect(after).toBe(1)
  })

  it('8b. visitors cannot read the sendable audience (0048)', async () => {
    await subscribe({ ...base, email: 'j@teste.ao' }, {})
    await confirm(linkFrom((await outbox())[0]!.text, 'confirmar'))
    // The sender (service role) sees the confirmed address...
    const forSender = await asSystem(async (c) => {
      const { rows } = await c.query(`select 1 from newsletter_sendable where email = $1`, ['j@teste.ao'])
      return rows.length
    })
    expect(forSender).toBe(1)
    // ...and a visitor holding the public key is refused outright. Before
    // 0048 the view ran with its owner's rights and returned every row.
    await expect(
      asVisitor((c) => c.query(`select email from newsletter_sendable`)),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('9. an unknown token fails safely rather than throwing', async () => {
    expect(await confirm('0'.repeat(48))).toBe('unknown')
    expect(await unsubscribe('0'.repeat(48))).toBe('unknown')
  })
})

// Slice e11 (0081): a visitor could insert a stranger's address with a
// confirmation token of their own choosing and confirm it unseen, attached
// to someone else's profile; tokens were stored in plain text, reused on
// every resend and never expired.
describe('waitlist tokens (slice e11)', () => {
  const ANA = '40000000-0000-0000-0000-000000000090'

  it('10. a visitor writing the table chooses neither the token nor the profile', async () => {
    await expect(asVisitor((c) => c.query(
      `insert into newsletter_subscribers (email, status, source, confirm_token)
       values ('vitima@teste.ao', 'pending', 'footer', $1)`, ['ab'.repeat(24)],
    ))).rejects.toMatchObject({ code: '42501' })
    await expect(asVisitor((c) => c.query(
      `insert into newsletter_subscribers (email, status, source, unsubscribe_token)
       values ('vitima@teste.ao', 'pending', 'footer', $1)`, ['cd'.repeat(24)],
    ))).rejects.toMatchObject({ code: '42501' })
    await expect(asVisitor((c) => c.query(
      `insert into newsletter_subscribers (email, status, source, profile_id)
       values ('vitima@teste.ao', 'pending', 'footer', $1)`, [ANA],
    ))).rejects.toMatchObject({ code: '42501' })
    expect(await row('vitima@teste.ao')).toBeNull()
    expect(await confirm('ab'.repeat(24))).toBe('unknown')
  })

  it('11. the table holds the digest of the token the mail carries, never the token', async () => {
    await subscribe({ ...base, email: 'k@teste.ao' }, {})
    const token = linkFrom((await outbox())[0]!.text, 'confirmar')
    const r = await row('k@teste.ao')
    expect(r.confirm_token).toBe(tokenDigest(token))
    expect(r.confirm_token).not.toContain(token)
    // The digest itself does not confirm anything.
    expect(await confirm(r.confirm_token)).toBe('unknown')
    expect(await confirm(token)).toBe('confirmed')
  })

  it('12. a resend sends a new token, and the earlier link stops working', async () => {
    await subscribe({ ...base, email: 'l@teste.ao' }, {})
    await backdateLastSent('l@teste.ao', 10)
    await subscribe({ ...base, email: 'l@teste.ao' }, {})
    const sent = await outbox()
    const first = linkFrom(sent[0]!.text, 'confirmar')
    const second = linkFrom(sent[1]!.text, 'confirmar')
    expect(second).not.toBe(first)
    expect(await confirm(first)).toBe('unknown')
    expect(await confirm(second)).toBe('confirmed')
  })

  it(`13. a link older than ${CONFIRM_TOKEN_DAYS} days no longer confirms`, async () => {
    await subscribe({ ...base, email: 'm@teste.ao' }, {})
    const token = linkFrom((await outbox())[0]!.text, 'confirmar')
    await backdateLastSent('m@teste.ao', (CONFIRM_TOKEN_DAYS * 24 + 1) * 60)
    expect(await confirm(token)).toBe('unknown')
    expect((await row('m@teste.ao')).status).toBe('pending')
  })

  it('14. a row whose token was written before the digest (plain text) still confirms', async () => {
    await subscribe({ ...base, email: 'n@teste.ao' }, {})
    const legacy = 'ef'.repeat(24)
    await asSystem((c) => c.query(
      `update newsletter_subscribers set confirm_token = $2 where email = $1`, ['n@teste.ao', legacy]))
    expect(await confirm(legacy)).toBe('confirmed')
  })
})
