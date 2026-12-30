import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Client, type Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/saude/route'
import { POST as expire } from '@/app/api/cron/expire/route'
import { CHECK_LIMIT_MS, clearSiteHealth, HEALTH_TTL_MS, siteHealth } from '@/lib/health'
import { jobHealth, recordRun } from '@/lib/jobs'

/**
 * Slice 83 — /api/saude notices when visitors cannot use the site.
 *
 * These tests drop columns and functions, so they run on a scratch copy of
 * the seeded database and never on the one the other tests share. Repairs
 * apply the real migration files, as the live database was repaired.
 */

const original = process.env.DATABASE_URL!
const at = (name: string) => {
  const url = new URL(original)
  url.pathname = `/${name}`
  return url.toString()
}
const seeded = decodeURIComponent(new URL(original).pathname.slice(1))
const scratch = `${seeded}_health_${process.pid}`

async function direct(database: string, sql: string): Promise<void> {
  const c = new Client({ connectionString: at(database) })
  await c.connect()
  try {
    await c.query(sql)
  } finally {
    await c.end()
  }
}

const migration = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${file}`, import.meta.url)), 'utf8')

const globals = globalThis as { __nguezaPool?: Pool }
async function closePool(): Promise<void> {
  await globals.__nguezaPool?.end()
  globals.__nguezaPool = undefined
}

async function saude() {
  const response = await GET()
  return { status: response.status, body: await response.json() as { ok: boolean; checks: { check: string; healthy: boolean; detail: string }[] } }
}
/** As a monitor calling after the shared result has expired. */
async function later() {
  clearSiteHealth()
  return saude()
}
const failing = (r: Awaited<ReturnType<typeof saude>>) => r.body.checks.filter((c) => !c.healthy).map((c) => c.check)

const ALL = ['daily', 'expire', 'home', 'nearest_days', 'notify', 'outbox', 'profile', 'search', 'search_date']
const logged = vi.spyOn(console, 'error')

beforeAll(async () => {
  await closePool()
  await direct('postgres', `create database "${scratch}" template "${seeded}"`)
  process.env.DATABASE_URL = at(scratch)
  // What other tests left in the outbox is not this test's subject.
  await direct(scratch, 'delete from notification_outbox')
  for (const job of ['expire', 'notify', 'daily'] as const) await recordRun(job, async () => ({}))
})

afterAll(async () => {
  logged.mockRestore()
  await closePool()
  process.env.DATABASE_URL = original
  await direct('postgres', `drop database if exists "${scratch}" with (force)`)
})

beforeEach(() => {
  clearSiteHealth()
  logged.mockReset().mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers() })

describe('/api/saude', () => {
  it('is healthy on the seeded database, in the shape monitors already read', async () => {
    const r = await saude()
    expect(r.status).toBe(200)
    expect(r.body.ok).toBe(true)
    expect(r.body.checks.map((c) => c.check).sort()).toEqual(ALL)
    for (const c of r.body.checks) expect(Object.keys(c).sort()).toEqual(['check', 'detail', 'healthy'])
    expect(logged).not.toHaveBeenCalled()
  })

  it('names the pages a missing media.dominant_colour (0076) breaks, while the jobs stay healthy, then recovers', async () => {
    await direct(scratch, 'alter table media drop column dominant_colour')
    try {
      const r = await later()
      expect(r.status).toBe(503)
      expect(r.body.ok).toBe(false)
      expect(failing(r).sort()).toEqual(['home', 'nearest_days', 'profile', 'search', 'search_date'])
      expect(r.body.checks.find((c) => c.check === 'home')!.detail).toBe('a página inicial não funciona')

      // The public answer says nothing of the cause; the server's log does.
      expect(JSON.stringify(r.body)).not.toMatch(/dominant|colour|column|media|select|42703|[0-9a-f]{8}-/i)
      expect(logged).toHaveBeenCalledWith('health check home failed', expect.objectContaining({ code: '42703' }))

      // Before slice 83 this list was the whole answer: 200 in an outage.
      expect((await jobHealth()).every((c) => c.healthy)).toBe(true)

      // And the scheduled jobs carry on.
      vi.stubEnv('CRON_SECRET', 'a-test-secret')
      const run = await expire(new Request('http://localhost/api/cron/expire', {
        method: 'POST', headers: { authorization: 'Bearer a-test-secret' },
      }))
      expect(run.status).toBe(200)
    } finally {
      vi.unstubAllEnvs()
      await direct(scratch, `begin; ${migration('0076_media_dominant_colour.sql')}; commit`)
    }
    expect((await later()).status).toBe(200)
  })

  it('names only the nearest free days when nearest_free_days (0083) is missing, then recovers', async () => {
    await direct(scratch, 'drop function nearest_free_days(uuid[], date)')
    try {
      const r = await later()
      expect(r.status).toBe(503)
      expect(failing(r)).toEqual(['nearest_days'])
      expect((await jobHealth()).every((c) => c.healthy)).toBe(true)
    } finally {
      await direct(scratch, migration('0083_nearest_free_days.sql'))
    }
    expect((await later()).status).toBe(200)
  })

  it('shares one run among concurrent callers, and keeps its answer for the time to live only', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const connects = vi.spyOn(globals.__nguezaPool!, 'connect')
    const [first] = await Promise.all(Array.from({ length: 20 }, saude))
    const once = connects.mock.calls.length
    // Six checks; the profile's first picks a listing.
    expect(once).toBe(7)

    await direct(scratch, 'drop function nearest_free_days(uuid[], date)')
    try {
      vi.advanceTimersByTime(HEALTH_TTL_MS - 1)
      expect((await saude()).body).toEqual(first!.body)
      expect(connects.mock.calls.length).toBe(once)

      // Expired: the failure shows without anything clearing the result,
      // and is shared in its turn.
      vi.advanceTimersByTime(1)
      expect((await saude()).status).toBe(503)
      const twice = connects.mock.calls.length
      expect((await saude()).status).toBe(503)
      expect(connects.mock.calls.length).toBe(twice)
    } finally {
      connects.mockRestore()
      await direct(scratch, migration('0083_nearest_free_days.sql'))
    }
  })

  it('answers when the database does not, and leaves no query running', async () => {
    const blocker = new Client({ connectionString: at(scratch) })
    await blocker.connect()
    try {
      await blocker.query('begin; lock table media in access exclusive mode')
      const started = Date.now()
      const r = await saude()
      expect(Date.now() - started).toBeLessThan(CHECK_LIMIT_MS + 1_500)
      expect(r.status).toBe(503)
      expect(r.body.checks.find((c) => c.check === 'home'))
        .toEqual({ check: 'home', healthy: false, detail: 'a página inicial demora demasiado a responder' })
      // A slow page hides nothing else: the jobs still answer for themselves.
      expect(r.body.checks.filter((c) => ['daily', 'expire', 'notify', 'outbox'].includes(c.check)).every((c) => c.healthy)).toBe(true)

      await vi.waitFor(async () => {
        const { rows } = await blocker.query(
          `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)
        expect(rows).toHaveLength(0)
      }, { timeout: 2_000 })
    } finally {
      await blocker.end()
    }
    expect((await later()).status).toBe(200)
  }, CHECK_LIMIT_MS * 3)

  it('says the database does not answer when it cannot be reached', async () => {
    await closePool()
    process.env.DATABASE_URL = at(`${scratch}_missing`)
    try {
      const r = await later()
      expect(r.status).toBe(503)
      expect(r.body.checks[0]).toEqual({ check: 'database', healthy: false, detail: 'sem resposta' })
    } finally {
      await closePool()
      process.env.DATABASE_URL = at(scratch)
    }
  })

  // Last: it empties the scratch copy.
  it('is healthy with nothing listed, and still sees an outage then', async () => {
    await direct(scratch, 'truncate providers cascade')
    clearSiteHealth()
    expect((await siteHealth()).filter((c) => !c.healthy)).toEqual([])

    await direct(scratch, 'alter table media drop column dominant_colour')
    expect(failing(await later())).toEqual(expect.arrayContaining(['search']))
  })
})
