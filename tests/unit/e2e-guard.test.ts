import pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertLocalAuth, assertLocalDatabase, assertLocalHost, databaseHost, GuardError, isForbiddenName,
  liveServiceIn, serverEnv, variablesReadBy,
} from '@/tests/e2e/support/guard'
import { exceptionsFor, EXCEPTIONS } from '@/tests/e2e/exceptions'
import { isHostingOnly } from '@/tests/e2e/support/checks'

// The browser suite's safety catch (slice 73, decision 8): it mints its own
// tokens and opens auth sessions directly, so it must refuse anything that
// is not this machine.
describe('e2e guard: database', () => {
  it('accepts a database on this machine', () => {
    for (const url of [
      'postgresql://localhost/ngz_v0_e2e',
      'postgresql://postgres:postgres@localhost:5432/ngueza_test',
      'postgresql://127.0.0.1:5432/x',
      'postgres://[::1]/x',
      'postgresql:///x?host=/tmp',
      'postgresql:///x',
      'postgresql://localhost/x?host=',
    ]) expect(() => assertLocalDatabase(url, {}), url).not.toThrow()
  })

  it('refuses a remote, pooled or missing database', () => {
    for (const url of [
      'postgresql://postgres.abc:pw@aws-0-eu-west-2.pooler.supabase.com:6543/postgres',
      'postgresql://db.abcdefgh.supabase.co:5432/postgres',
      'postgresql://localhost.example.com/x',
      'postgresql://x@10.0.0.5/x',
      'postgresql:///x?host=db.example.com',
    ]) expect(() => assertLocalDatabase(url, {}), url).toThrow(GuardError)
    expect(() => assertLocalDatabase(undefined)).toThrow(/not set/)
    expect(() => assertLocalDatabase('')).toThrow(/not set/)
    expect(() => assertLocalDatabase('mysql://localhost/x')).toThrow(/postgresql/)
    expect(() => assertLocalDatabase('not a url')).toThrow(GuardError)
  })

  it('reads the host a URL connects to', () => {
    expect(databaseHost('postgresql://u:p@localhost:5432/d', {})).toBe('localhost')
    expect(databaseHost('postgresql:///d?host=/var/run/postgresql', {})).toBe('')
  })

  // Review of 17e6b10: a URL with no host connects wherever PGHOST points,
  // and global-setup runs with the developer's whole environment.
  it('refuses a URL with no host when PGHOST names a remote server', () => {
    const remote = { PGHOST: 'db.example.com' }
    for (const url of ['postgresql:///ngueza_test', 'postgresql:///x?host=']) {
      expect(() => assertLocalDatabase(url, remote), url).toThrow(/PGHOST .*db\.example\.com/)
    }
    // A host in the URL wins over PGHOST, as in pg.
    expect(() => assertLocalDatabase('postgresql://localhost/x', remote)).not.toThrow()
    expect(() => assertLocalDatabase('postgresql:///x', { PGHOST: '/tmp' })).not.toThrow()
    expect(() => assertLocalDatabase('postgresql:///x', { PGHOST: 'localhost' })).not.toThrow()
    // pg reads «@/x» as no host; the guard cannot parse it and refuses.
    expect(() => assertLocalDatabase('postgresql://@/x', remote)).toThrow(GuardError)
  })

  it('reads by default the environment global-setup connects with', () => {
    const saved = process.env.PGHOST
    process.env.PGHOST = 'db.example.com'
    try {
      expect(() => assertLocalDatabase('postgresql:///ngueza_test')).toThrow(GuardError)
    } finally {
      if (saved === undefined) delete process.env.PGHOST
      else process.env.PGHOST = saved
    }
  })

  describe('agrees with the host node-pg actually connects to', () => {
    const saved = process.env.PGHOST
    afterEach(() => {
      if (saved === undefined) delete process.env.PGHOST
      else process.env.PGHOST = saved
    })
    const urls = [
      'postgresql:///x', 'postgresql:///x?host=', 'postgresql://localhost/x?host=',
      'postgresql:///x?host=/tmp', 'postgresql://localhost/x', 'postgresql://u:p@127.0.0.1:5432/x',
      'postgresql://localhost/x?host=db.example.com', 'postgresql://db.example.com/x',
    ]
    for (const pghost of [undefined, 'db.example.com', '/tmp', 'localhost']) {
      it(`PGHOST=${pghost ?? '(unset)'}`, () => {
        if (pghost === undefined) delete process.env.PGHOST
        else process.env.PGHOST = pghost
        for (const url of urls) {
          const pgHost = new pg.Client({ connectionString: url }).host
          expect(databaseHost(url, { PGHOST: pghost }), url).toBe(pgHost.startsWith('/') ? '' : pgHost)
        }
      })
    }
  })

  it('refuses a resolved host that is not this machine', () => {
    for (const host of ['', '/tmp', 'localhost', '127.0.0.1', '::1']) expect(() => assertLocalHost(host), host).not.toThrow()
    for (const host of ['db.example.com', '10.0.0.5', 'localhost.example.com']) {
      expect(() => assertLocalHost(host), host).toThrow(GuardError)
    }
  })
})

describe('e2e guard: auth URL', () => {
  it("accepts only the suite's JWKS server on 127.0.0.1", () => {
    expect(() => assertLocalAuth('http://127.0.0.1:54398')).not.toThrow()
    for (const url of [
      'https://abcdefgh.supabase.co', 'http://localhost:54398', 'http://127.0.0.1',
      'https://127.0.0.1:54398', 'http://127.0.0.2:54398', '',
    ]) expect(() => assertLocalAuth(url), url).toThrow(GuardError)
  })
})

describe('e2e guard: the server environment', () => {
  const ok = {
    DATABASE_URL: 'postgresql://localhost/ngz_v0_e2e',
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54398',
  }

  it('blanks every variable the app reads, keeps process basics, then applies the overrides', () => {
    const env = serverEnv({
      appVariables: ['SUPABASE_SERVICE_ROLE_KEY', 'SMTP_PASS', 'GOOGLE_CLIENT_SECRET', 'DATABASE_URL'],
      base: { PATH: '/bin', HOME: '/h', USER: 'rex', SUPABASE_SERVICE_ROLE_KEY: 'live-secret', SMTP_PASS: 'x' },
      overrides: ok,
    })
    expect(env.PATH).toBe('/bin')
    expect(env.USER).toBe('rex')
    // Set to '', so Next's .env loader cannot fill them from a .env.local.
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe('')
    expect(env.SMTP_PASS).toBe('')
    expect(env.GOOGLE_CLIENT_SECRET).toBe('')
    expect(env.DATABASE_URL).toBe(ok.DATABASE_URL)
    // Nothing else of the caller's environment leaks through.
    expect(Object.keys(env).sort()).toEqual(
      ['DATABASE_URL', 'GOOGLE_CLIENT_SECRET', 'HOME', 'NEXT_PUBLIC_SUPABASE_URL', 'PATH', 'SMTP_PASS', 'SUPABASE_SERVICE_ROLE_KEY', 'USER'],
    )
  })

  it('refuses to hand the server a secret or a non-local target', () => {
    expect(() => serverEnv({ appVariables: [], overrides: { ...ok, SUPABASE_SERVICE_ROLE_KEY: 'k' } })).toThrow(/SUPABASE_SERVICE_ROLE_KEY/)
    expect(() => serverEnv({ appVariables: [], overrides: { ...ok, SMTP_HOST: 'smtp.example.com' } })).toThrow(/SMTP_HOST/)
    expect(() => serverEnv({ appVariables: [], overrides: { ...ok, DATABASE_URL: 'postgresql://db.example.com/x' } })).toThrow(GuardError)
    expect(() => serverEnv({ appVariables: [], overrides: { ...ok, NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co' } })).toThrow(GuardError)
  })

  it('names the forbidden families by pattern', () => {
    for (const n of ['SUPABASE_SERVICE_ROLE_KEY', 'SMTP_USER_MARKETING', 'GOOGLE_CLIENT_ID', 'RESEND_API_KEY',
      'NEXT_PUBLIC_SENTRY_DSN', 'CRON_SECRET', 'NEWSLETTER_TOKEN_SECRET', 'MEDIA_SECRET_ACCESS_KEY', 'IMGPROXY_SALT',
      'MIGRATION_DATABASE_URL']) expect(isForbiddenName(n), n).toBe(true)
    for (const n of ['DATABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'ADMIN_REQUIRE_MFA', 'NEXT_PUBLIC_SITE_URL']) {
      expect(isForbiddenName(n), n).toBe(false)
    }
  })

  it('finds every variable a source file reads', () => {
    const src = `const a = process.env.DATABASE_URL; const b = process.env['SMTP_HOST'];
      env('SUPPORT_EMAIL', 'x'); optionalEnv("NEXT_PUBLIC_SENTRY_DSN"); process.env.NODE_ENV`
    expect([...variablesReadBy(src)].sort()).toEqual(['DATABASE_URL', 'NEXT_PUBLIC_SENTRY_DSN', 'NODE_ENV', 'SMTP_HOST', 'SUPPORT_EMAIL'])
  })

  it('spots a live Supabase URL or Sentry DSN inlined in a build', () => {
    expect(liveServiceIn('return{url:"https://abcdefghij.supabase.co",anonKey:"x"}')).toBe('https://abcdefghij.supabase.co')
    expect(liveServiceIn('dsn:"https://0123abcd@o12345.ingest.de.sentry.io/678"')).toBe('https://0123abcd@o12345.ingest.de.sentry.io')
    expect(liveServiceIn('return{url:"http://127.0.0.1:54398"}')).toBeNull()
    expect(liveServiceIn('see https://docs.sentry.io/platforms/')).toBeNull()
  })
})

describe('e2e exceptions and filters', () => {
  it('every exception names a reason and the stage that removes it', () => {
    for (const e of EXCEPTIONS) {
      expect(e.reason.length, e.selector).toBeGreaterThan(20)
      expect(e.fixedBy, e.selector).toMatch(/^(V[2-7]|S1|P[2-4]|C[2-5]|A[1-3]|#\d+)\b/)
      if (e.check === 'axe') expect(e.rule, e.selector).toBeTruthy()
    }
  })

  it('applies an exception only to its routes', () => {
    // The list is empty since slice 82, so this test lends it an entry.
    EXCEPTIONS.push({
      check: 'target-size', route: /^\/fornecedor\/[^/]+$/, selector: 'a.x', reason: 'a test entry, removed below', fixedBy: '#0',
    })
    try {
      expect(exceptionsFor('target-size', '/fornecedor/salao-horizonte-talatona')).toHaveLength(1)
      expect(exceptionsFor('target-size', '/fornecedor/x/y')).toHaveLength(0)
      expect(exceptionsFor('target-size', '/')).toHaveLength(0)
      expect(exceptionsFor('axe', '/fornecedor/salao-horizonte-talatona')).toHaveLength(0)
    } finally {
      EXCEPTIONS.pop()
    }
  })

  it('ignores only the Vercel-hosted scripts', () => {
    expect(isHostingOnly('Failed to load resource: 404 (http://127.0.0.1:3173/_vercel/insights/script.js)')).toBe(true)
    expect(isHostingOnly('Failed to load resource: 404 (http://127.0.0.1:3173/_vercel/speed-insights/script.js)')).toBe(true)
    expect(isHostingOnly('Failed to load resource: 404 (http://127.0.0.1:3173/_next/static/chunks/a.js)')).toBe(false)
  })
})
