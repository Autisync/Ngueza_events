import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import {
  makeAppointmentRows, removeAppointmentRows, restoreHomeVisits, WIDTHS, type AppointmentRows, type Newcomer,
} from './support/appointment-rows'
import { assertLocalAuth, assertLocalDatabase, assertLocalHost, liveServiceIn, serverEnv, variablesReadBy } from './support/guard'
import { PERSONAS, type PersonaName } from './support/personas'
import { holdRun, makeQueueRows, removeQueueRows, type QueueRows } from './support/queue-rows'
import { runKeys, type RunKeys } from './support/tokens'
import { AUTH_PORT_ENV, PORT_ENV, requestedPort, STATE_ENV, type RunState } from './support/run'

/**
 * Before any test (slice 73, decisions 2 and 8):
 *   1. refuse anything but a local database (as pg resolves it, PGHOST
 *      included), and a build that carries a live Supabase URL or Sentry DSN;
 *   2. generate this run's key pair and serve its JWKS on 127.0.0.1, on a
 *      free port unless E2E_AUTH_PORT names one;
 *   3. open one auth session per seeded persona, as Supabase Auth would on
 *      sign-in, and mint a token for each; and put a row in each of the
 *      administrator's queues (support/queue-rows.ts), under this run's
 *      id and a lock held until teardown, so another run on the same
 *      database leaves them alone; and, under the same id, the parceiros
 *      that book by time (support/appointment-rows.ts);
 *   4. start `next start` (the production build, never `next dev`) with an
 *      environment built from scratch: no service role key, no live URL,
 *      no Google, no mail, ADMIN_REQUIRE_MFA=1 as on live;
 *   5. prove the server accepts the suite's tokens before a test runs.
 * Returns the teardown.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const root = process.cwd()
  const databaseUrl = process.env.DATABASE_URL
  assertLocalDatabase(databaseUrl)
  // Every connection this file opens goes through here: the host pg itself
  // resolved (URL, then PGHOST) is checked again before connecting.
  const localClient = () => {
    const client = new pg.Client({ connectionString: databaseUrl })
    assertLocalHost(client.host)
    return client
  }

  if (!existsSync(join(root, '.next', 'BUILD_ID'))) {
    throw new Error('no production build: run `npm run build` first (the suite never uses next dev)')
  }
  const live = scanForLiveUrl(join(root, '.next', 'server')) ?? scanForLiveUrl(join(root, '.next', 'static'))
  if (live) {
    throw new Error(`the build in .next carries ${live} inlined; build where no .env.local exists (a worktree, as CI does) before running the suite`)
  }

  // ---- this run's signing key, served as a JWKS on 127.0.0.1 ----------
  let keys: RunKeys | null = null
  const jwksServer = await listen(createServer((req, res) => {
    if (keys && req.url === '/auth/v1/.well-known/jwks.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(keys.jwks))
    } else {
      // Nothing else of Supabase Auth exists here: a sign-in, sign-up or
      // MFA call reaching this server is a test that went somewhere it
      // should not, and fails loudly.
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not served by the e2e auth stand-in"}')
    }
  }), requestedPort(AUTH_PORT_ENV))
  const authUrl = `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}`
  assertLocalAuth(authUrl)
  keys = await runKeys(authUrl)

  // ---- one session per persona, as GoTrue opens on sign-in ------------
  // This run's id, locked on a connection of its own until teardown.
  const run = await holdRun(localClient()).catch(async (error: unknown) => {
    await new Promise<void>((r) => jwksServer.close(() => r()))
    throw error
  })
  const db = localClient()
  await db.connect()
  const names = Object.keys(PERSONAS) as PersonaName[]
  const sessions = Object.fromEntries(names.map((n) => [n, randomUUID()])) as Record<PersonaName, string>
  const tokens = {} as Record<PersonaName, string>
  let queues: QueueRows
  let appointments: AppointmentRows
  try {
    for (const name of names) {
      const p = PERSONAS[name]
      await db.query(
        `insert into auth.sessions (id, user_id, created_at, updated_at, aal, user_agent)
         values ($1, $2, now(), now(), $3, 'ngueza-e2e')`,
        [sessions[name], p.id, p.aal],
      )
      tokens[name] = await keys.mint({ sub: p.id, email: p.email, sessionId: sessions[name], aal: p.aal })
    }
    // ---- a row in each of the administrator's queues -------------------
    queues = await makeQueueRows(db, run.runId)
    // ---- the parceiros that book by time, and people about to register --
    const newcomers = {} as Record<number, Newcomer>
    for (const width of WIDTHS) {
      const id = randomUUID()
      const sessionId = randomUUID()
      const email = `e2e-novo-${run.runId}-${width}@exemplo.ao`
      newcomers[width] = { id, email, sessionId, token: await keys.mint({ sub: id, email, sessionId, aal: 'aal1' }) }
    }
    appointments = await makeAppointmentRows(db, run.runId, newcomers)
  } catch (error) {
    // Nothing of a run that never started stays behind.
    await removeAppointmentRows(db, run.runId).catch(() => {})
    await removeQueueRows(db, run.runId).catch(() => {})
    await db.query(`delete from auth.sessions where id = any($1::uuid[])`, [Object.values(sessions)]).catch(() => {})
    await run.release().catch(() => {})
    await new Promise<void>((r) => jwksServer.close(() => r()))
    throw error
  } finally {
    await db.end()
  }

  // ---- the server under test ------------------------------------------
  const stateDir = mkdtempSync(join(tmpdir(), 'ngueza-e2e-'))
  const port = requestedPort(PORT_ENV) || await freePort()
  const baseURL = `http://127.0.0.1:${port}`
  const appVariables = new Set<string>([...envExampleNames(root), ...appSourceVariables(root)])
  const env = serverEnv({
    appVariables,
    base: process.env,
    overrides: {
      NODE_ENV: 'production',
      DATABASE_URL: databaseUrl!,
      NEXT_PUBLIC_SUPABASE_URL: authUrl,
      // Not a secret: the anon key is public by design, and nothing here
      // calls Supabase with it.
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'e2e-anon-key',
      NEXT_PUBLIC_SITE_URL: baseURL,
      ADMIN_REQUIRE_MFA: '1',
      NEXT_TELEMETRY_DISABLED: '1',
    },
  })
  const logFile = join(stateDir, 'server.log')
  const log = createWriteStream(logFile)
  const server = spawn(process.execPath,
    [join(root, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-p', String(port), '-H', '127.0.0.1'],
    { cwd: root, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  server.stdout?.pipe(log)
  server.stderr?.pipe(log)

  const teardown = async () => {
    await stop(server)
    await new Promise<void>((r) => jwksServer.close(() => r()))
    const end = localClient()
    await end.connect()
    try {
      await end.query(`delete from auth.sessions where id = any($1::uuid[])`, [Object.values(sessions)])
      await removeQueueRows(end, run.runId)
      // An interrupted home-visits test cannot restore the switch itself.
      await restoreHomeVisits(end, appointments.homeVisitsWereOpen)
      await removeAppointmentRows(end, run.runId)
    } finally {
      await end.end()
      await run.release()
    }
    const out = join(root, 'test-results')
    mkdirSync(out, { recursive: true })
    if (existsSync(logFile)) copyFileSync(logFile, join(out, 'server.log'))
  }

  try {
    await waitForServer(`${baseURL}/robots.txt`, server, logFile)
    // The tokens must work before a test relies on them: a build that
    // verifies against another JWKS would otherwise show up as every
    // signed-in test landing on /entrar.
    const res = await fetch(`${baseURL}/conta`, { redirect: 'manual', headers: { cookie: `ngz_at=${tokens.client}` } })
    if (res.status !== 200) {
      throw new Error(`the server did not accept the suite's token (GET /conta → ${res.status} ${res.headers.get('location') ?? ''}); see ${logFile}`)
    }
  } catch (error) {
    await teardown()
    throw error
  }

  const state: RunState = { baseURL, tokens, stateDir, queues, appointments }
  writeFileSync(join(stateDir, 'state.json'), JSON.stringify(state))
  process.env[STATE_ENV] = join(stateDir, 'state.json')
  // Workers start after this and inherit both (playwright.config.ts reads
  // E2E_PORT for baseURL).
  process.env[PORT_ENV] = String(port)
  process.env[AUTH_PORT_ENV] = new URL(authUrl).port
  return teardown
}

/** Port 0 asks the OS for a free one. */
function listen(server: Server, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

/** A port free right now, for `next start` (which cannot report the one it
 *  took). Another process could take it before next does; next then exits
 *  and waitForServer says so. */
async function freePort(): Promise<number> {
  const probe = await listen(createServer(), 0)
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((r) => probe.close(() => r()))
  return port
}

async function waitForServer(url: string, child: ChildProcess, logFile: string): Promise<void> {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`next start exited with ${child.exitCode}:\n${readFileSync(logFile, 'utf8').slice(-2000)}`)
    }
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`next start never answered ${url}:\n${readFileSync(logFile, 'utf8').slice(-2000)}`)
}

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    child.once('exit', () => resolve())
    child.kill('SIGTERM')
    setTimeout(() => child.kill('SIGKILL'), 5000).unref()
  })
}

function envExampleNames(root: string): string[] {
  const file = join(root, '.env.example')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n')
    .map((line) => line.match(/^([A-Z][A-Z0-9_]*)=/)?.[1])
    .filter((n): n is string => Boolean(n))
}

/** Every variable app/, lib/ and the root modules read (guard.variablesReadBy). */
function appSourceVariables(root: string): Set<string> {
  const names = new Set<string>()
  const visit = (path: string) => {
    for (const entry of readdirSync(path)) {
      const full = join(path, entry)
      if (statSync(full).isDirectory()) visit(full)
      else if (/\.(ts|tsx|mjs|js)$/.test(entry)) for (const n of variablesReadBy(readFileSync(full, 'utf8'))) names.add(n)
    }
  }
  for (const dir of ['app', 'lib']) visit(join(root, dir))
  for (const file of ['proxy.ts', 'instrumentation.ts', 'instrumentation-client.ts', 'next.config.ts']) {
    const full = join(root, file)
    if (existsSync(full)) for (const n of variablesReadBy(readFileSync(full, 'utf8'))) names.add(n)
  }
  return names
}

function scanForLiveUrl(dir: string): string | null {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      const found = scanForLiveUrl(full)
      if (found) return found
    } else if (entry.endsWith('.js')) {
      const found = liveServiceIn(readFileSync(full, 'utf8'))
      if (found) return found
    }
  }
  return null
}
