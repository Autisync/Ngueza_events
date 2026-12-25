import { afterEach, describe, expect, it } from 'vitest'
import { bearerMatches, cronRefusal } from '@/lib/cron-auth'

/**
 * Slice e11: the /api/cron routes compared the Authorization header with
 * `!==`; now in constant time, through one helper all three call.
 */
const before = process.env.CRON_SECRET
afterEach(() => {
  if (before === undefined) delete process.env.CRON_SECRET
  else process.env.CRON_SECRET = before
})

const req = (authorization?: string) =>
  new Request('https://ngueza.co.ao/api/cron/expire', { headers: authorization ? { authorization } : {} })

describe('the cron guard', () => {
  it('matches only the exact bearer value', () => {
    expect(bearerMatches('Bearer s3cret', 's3cret')).toBe(true)
    expect(bearerMatches('Bearer s3cre', 's3cret')).toBe(false)
    expect(bearerMatches('Bearer s3cret ', 's3cret')).toBe(false)
    expect(bearerMatches('bearer s3cret', 's3cret')).toBe(false)
    expect(bearerMatches(null, 's3cret')).toBe(false)
    expect(bearerMatches('', 's3cret')).toBe(false)
  })

  it('refuses with 503 when no secret is configured, 401 for a wrong one, and lets the right one through', () => {
    delete process.env.CRON_SECRET
    expect(cronRefusal(req('Bearer anything'))?.status).toBe(503)
    process.env.CRON_SECRET = 's3cret'
    expect(cronRefusal(req())?.status).toBe(401)
    expect(cronRefusal(req('Bearer nope'))?.status).toBe(401)
    expect(cronRefusal(req('Bearer s3cret'))).toBeNull()
  })

  it('is what every cron route runs', async () => {
    const { readFile } = await import('node:fs/promises')
    for (const job of ['expire', 'daily', 'notify']) {
      const source = await readFile(`app/api/cron/${job}/route.ts`, 'utf8')
      expect(source, job).toContain('cronRefusal(request)')
      expect(source, job).not.toMatch(/!==\s*`Bearer/)
    }
  })
})
