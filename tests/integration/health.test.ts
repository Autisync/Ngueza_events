import { readFileSync } from 'node:fs'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { fileURLToPath } from 'node:url'
import { Client, type Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/saude/route'
import { POST as expire } from '@/app/api/cron/expire/route'
import { CHECK_LIMIT_MS, clearSiteHealth, FAILURE_TTL_MS, HEALTH_TTL_MS, siteHealth } from '@/lib/health'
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

const ALL = ['category', 'daily', 'expire', 'home', 'nearest_days', 'notify', 'outbox', 'profile', 'search', 'search_date']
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
      expect(failing(r).sort()).toEqual(['category', 'home', 'nearest_days', 'profile', 'search', 'search_date'])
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

  it('names the profile when only what the rest of that page reads is refused', async () => {
    // provider_trust_facts (0073) and provider_working_hours (0077) are read
    // after getProvider: the page answers 500 without either.
    await direct(scratch, 'revoke execute on function provider_trust_facts(uuid) from public, anon')
    try {
      expect(failing(await later())).toEqual(['profile'])
    } finally {
      await direct(scratch, 'grant execute on function provider_trust_facts(uuid) to anon')
    }
    await direct(scratch, 'alter table provider_working_hours rename to gone')
    try {
      expect(failing(await later())).toEqual(['profile'])
    } finally {
      await direct(scratch, 'alter table gone rename to provider_working_hours')
    }
    expect((await later()).status).toBe(200)
  })

  it('raises no alarm when an administrator retires the category of what is listed', async () => {
    await direct(scratch, `create table kept as select id from categories where is_active;
      update categories set is_active = false where id in (select category_id from providers)`)
    try {
      expect(failing(await later())).toEqual([])
    } finally {
      await direct(scratch, 'update categories set is_active = true where id in (select id from kept); drop table kept')
    }
  })

  it('raises no alarm for a pooled connection lost before the check used it', async () => {
    await later()
    const pool = globals.__nguezaPool!
    const real = pool.connect.bind(pool)
    let lost = 0
    // Every check's first connection dies under it.
    const connects = vi.spyOn(pool, 'connect').mockImplementation((async () => {
      const client = await real()
      if (lost < 7) {
        lost += 1
        const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid')
        client.on('error', () => {})
        await direct(scratch, `select pg_terminate_backend(${rows[0]!.pid})`)
      }
      return client
    }) as typeof pool.connect)
    try {
      expect(failing(await later())).toEqual([])
      expect(lost).toBe(7)
    } finally {
      connects.mockRestore()
    }

    // Idle ones closed by the server are dropped, and end nothing: an
    // 'error' nobody listened to would fail this run.
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await direct(scratch, `select pg_terminate_backend(pid) from pg_stat_activity
        where datname = current_database() and pid <> pg_backend_pid()`)
      await vi.waitFor(() => { expect(pool.totalCount).toBe(0) })
      expect(warned).toHaveBeenCalledWith('idle database connection lost', expect.any(String))
      expect(failing(await later())).toEqual([])
    } finally {
      warned.mockRestore()
    }
  })

  it('shares one run among concurrent callers, and keeps its answer for the time to live only', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const connects = vi.spyOn(globals.__nguezaPool!, 'connect')
    const [first] = await Promise.all(Array.from({ length: 20 }, saude))
    const once = connects.mock.calls.length
    // One run's reads, not twenty; each check holds one connection.
    expect(once).toBe(18)
    expect(globals.__nguezaPool!.totalCount).toBeLessThanOrEqual(7)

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
      vi.advanceTimersByTime(FAILURE_TTL_MS - 1)
      expect((await saude()).status).toBe(503)
      expect(connects.mock.calls.length).toBe(twice)

      // A monitor confirming a failure gets a new answer sooner.
      vi.advanceTimersByTime(1)
      await saude()
      expect(connects.mock.calls.length).toBeGreaterThan(twice)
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

  it('gives its connections back when the server goes silent', async () => {
    const target = new URL(at(scratch))
    const sockets: Socket[] = []
    let silent = false
    const proxy = createServer((socket) => {
      const upstream = connect(Number(target.port || 5432), target.hostname)
      sockets.push(socket, upstream)
      for (const s of [socket, upstream]) s.on('error', () => {})
      socket.on('data', (d) => { if (!silent) upstream.write(d) })
      upstream.on('data', (d) => { if (!silent) socket.write(d) })
    })
    await new Promise<void>((done) => { proxy.listen(0, '127.0.0.1', done) })
    await closePool()
    const through = new URL(target)
    through.hostname = '127.0.0.1'
    through.port = String((proxy.address() as AddressInfo).port)
    process.env.DATABASE_URL = through.toString()
    try {
      expect((await later()).status).toBe(200)
      silent = true
      const started = Date.now()
      const r = await later()
      expect(Date.now() - started).toBeLessThan(CHECK_LIMIT_MS + 1_500)
      expect(r.status).toBe(503)
      expect(failing(r)).toContain('home')
      // Closed, not kept: the pages need these ten places.
      const empty = (timeout: number) =>
        vi.waitFor(() => { expect(globals.__nguezaPool!.totalCount).toBe(0) }, { timeout })
      await empty(3_000)
      // Nor are the ones it can only start to open (CONNECT_LIMIT_MS).
      expect((await later()).status).toBe(503)
      expect(globals.__nguezaPool!.totalCount).toBeGreaterThan(0)
      await empty(8_000)
    } finally {
      for (const s of sockets) s.destroy()
      await closePool()
      await new Promise((done) => { proxy.close(done) })
      process.env.DATABASE_URL = at(scratch)
    }
    expect((await later()).status).toBe(200)
  }, CHECK_LIMIT_MS * 8)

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
