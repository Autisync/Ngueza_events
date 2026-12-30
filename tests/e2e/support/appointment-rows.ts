import pg, { type Client } from 'pg'
import { assertLocalDatabase, assertLocalHost } from './guard'
import { PERSONAS } from './personas'
import { as, lockKey, one, RUN_LOCK, SYSTEM, TALATONA, tx } from './queue-rows'

/**
 * Parceiros that book by time (slice 81), for the screens slice 59 added.
 * The demo seed has venues only: no opening hours, no offering with a
 * duration, no home service.
 *
 * Made by global-setup on its guarded connection, one set per viewport
 * width, so the 390 and 1440 projects (which run at once) never edit or
 * book each other's rows. Listings and offerings are written as
 * service_role, as queue-rows.ts writes its own (Salão Central's owner has
 * a listing already, and an offering at the client's home may be made only
 * by the server while home visits are closed). Opening hours and time off
 * are written as their owner, and the booked time as Ana and the owner
 * would, so the database's policies and triggers apply.
 *
 * Every row belongs to one run: its id is in the slugs, the category and
 * the newcomers' emails. When the run ends they are all deleted, and a
 * later run deletes what a dead run left (its advisory lock is free), as
 * queue-rows.ts does. Bookings are undeletable by design (booking_events
 * is append-only), so the deletion switches that one trigger off for its
 * own transaction, as the integration tests do; it can, because it runs
 * as the local database's superuser and only ever on this machine.
 */

/** The widths playwright.config.ts runs these screens at. */
export const WIDTHS = [390, 1440] as const

const SLUG = 'e2e-marcacao'
const CATEGORY_SLUG = 'e2e-categoria'
const VIANA = '10000000-0000-0000-0000-000000000011'
const OWNER = PERSONAS.seller.id
const ANA = PERSONAS.ana.id
/** Advisory lock: one holder at a time may flip home_visits_open. */
const HOME_LOCK = 7303

export interface Offering { id: string; name: string }
export interface Listing { id: string; slug: string; name: string }

/** Somebody with an account and no business yet. */
export interface Newcomer { id: string; email: string; sessionId: string; token: string }

export interface AppointmentSet {
  /** No hours, one offering of 60 min: the painel tests edit this one. */
  schedule: Listing
  /** Open every day 08:00–18:00, two offerings, one client at a time. */
  booking: Listing & { short: Offering; long: Offering }
  /** Open every day 08:00–18:00: two offerings by time and one asked for. */
  mixed: Listing & { first: Offering; second: Offering; asked: Offering }
  /** At the client's home, 2 h, every hour; Talatona, also serves Viana. */
  home: Listing & { offering: Offering }
  /** An open category with no defaults, for /admin/categorias. */
  category: { id: string; name: string }
  newcomer: Newcomer
}

export interface AppointmentRows {
  /** A Luanda day inside the 60 days free times are shown for. On it the
   *  booking parceiro has 10:00 taken and 14:00–15:00 off. */
  day: string
  /** The day after it: the same parceiro is off all day. */
  dayOff: string
  sets: Record<number, AppointmentSet>
  /** home_visits_open as the run found it, restored when it ends. */
  homeVisitsWereOpen: boolean
}

/** A connection of a test's own, refused unless the database is on this
 *  machine (guard.ts), like every connection global-setup opens. */
export async function connectLocal(): Promise<Client> {
  assertLocalDatabase(process.env.DATABASE_URL)
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
  assertLocalHost(client.host)
  await client.connect()
  return client
}

export async function makeAppointmentRows(
  db: Client, runId: string, newcomers: Record<number, Newcomer>,
): Promise<AppointmentRows> {
  const deadRuns = await removeLeftovers(db, runId)
  // The database's clock, read in Luanda. Ten days on: past any notice
  // period, and inside the horizon however long the run takes.
  const { day, day_off: dayOff } = await one<{ day: string; day_off: string }>(db,
    `select to_char(d + 10, 'YYYY-MM-DD') as day, to_char(d + 11, 'YYYY-MM-DD') as day_off
       from (select (now() at time zone 'Africa/Luanda')::date as d) t`)
  const homeVisitsWereOpen = await underHomeLock(db, async () => {
    // A run killed while it had the switch open could not close it, and
    // every later run would take «open» for how it found it.
    if (deadRuns > 0) await setHomeVisits(db, false)
    return (await one<{ is_on: boolean }>(db,
      `select is_on from platform_switches where key = 'home_visits_open'`)).is_on
  })

  const sets: Record<number, AppointmentSet> = {}
  for (const width of WIDTHS) {
    const listing = async (part: string, name: string, category: string): Promise<Listing> => {
      const slug = `${SLUG}-${runId}-${part}-${width}`
      const { id } = await tx(db, SYSTEM, () => one<{ id: string }>(db,
        `insert into providers (owner_id, supplier_type, slug, name, category_id, location_id, address_line,
                                address_visibility, verification_status, verified_at, is_published, concurrency_limit)
         select $1, 'service', $2, $3, c.id, $4, 'Rua do Teste, 1', 'after_booking', 'verified', now(), true, 1
           from categories c where c.slug = $5 returning id`, [OWNER, slug, name, TALATONA, category]))
      return { id, slug, name }
    }
    const offering = async (provider: Listing, name: string, minutes: number | null, step: number, place: string): Promise<Offering> => {
      const { id } = await tx(db, SYSTEM, () => one<{ id: string }>(db,
        `insert into services (provider_id, category_id, name, price_mode, price_minor,
                               duration_minutes, slot_step_minutes, service_place)
         select p.id, p.category_id, $2, 'exact', 1500000, $3, $4, $5 from providers p where p.id = $1 returning id`,
        [provider.id, name, minutes, step, place]))
      return { id, name }
    }
    const openEveryDay = (provider: Listing) => tx(db, as(OWNER), () => db.query(
      `insert into provider_working_hours (provider_id, weekday, opens, closes)
       select $1, d, '08:00', '18:00' from generate_series(1, 7) d`, [provider.id]))

    // Names that sort last: the category page shows its first parceiros by
    // name, and the visitors' tests look for the seeded ones there.
    const schedule = await listing('horario', 'Zuleica Horas Marcadas', 'maquilhagem')
    await offering(schedule, 'Prova de maquilhagem', 60, 30, 'at_provider')

    const booking = await listing('hora', 'Zuleica Hora Certa', 'maquilhagem')
    const short = await offering(booking, 'Maquilhagem de dia', 30, 30, 'at_provider')
    const long = await offering(booking, 'Maquilhagem de noiva', 60, 60, 'at_provider')
    await openEveryDay(booking)

    const mixed = await listing('mista', 'Zuleica Duas Maneiras', 'maquilhagem')
    const first = await offering(mixed, 'Prova de penteado', 45, 15, 'at_provider')
    const second = await offering(mixed, 'Aula de automaquilhagem', 60, 60, 'remote')
    const asked = await offering(mixed, 'Maquilhagem para grupos', null, 30, 'at_provider')
    await openEveryDay(mixed)

    const home = await listing('casa', 'Zuleica à Porta', 'decoracao')
    const atHome = await offering(home, 'Decoração em casa', 120, 60, 'at_client')
    await openEveryDay(home)
    await tx(db, as(OWNER), () => db.query(
      `insert into provider_service_areas (provider_id, location_id) values ($1, $2)`, [home.id, VIANA]))

    // 10:00 on the day is taken: Ana asks, the owner accepts and confirms.
    const { id: held } = await tx(db, as(ANA), () => one<{ id: string }>(db,
      `insert into bookings (provider_id, client_id, service_id, status, starts_at, ends_at, policy_snapshot)
       select $1, $2, $3, 'requested', t, t + interval '30 minutes',
              (select to_jsonb(cp) from cancellation_policies cp where cp.is_active and cp.provider_id is null limit 1)
         from (select ($4 || ' 10:00')::timestamp at time zone 'Africa/Luanda' as t) x returning id`,
      [booking.id, ANA, short.id, day]))
    for (const status of ['accepted', 'confirmed']) {
      await tx(db, as(OWNER), () => db.query(`update bookings set status = $2 where id = $1`, [held, status]))
    }
    // …and the owner is away 14:00–15:00, and all of the next day.
    await tx(db, as(OWNER), () => db.query(
      `insert into provider_time_off (provider_id, starts_at, ends_at, note)
       select $1, f::timestamp at time zone 'Africa/Luanda', u::timestamp at time zone 'Africa/Luanda', $6
         from (values ($2, $3), ($4, $5)) v(f, u)`,
      [booking.id, `${day} 14:00`, `${day} 15:00`, `${dayOff} 00:00`, `${dayOff} 24:00`, TIME_OFF_NOTE]))

    // The run in the name too: a newcomer picks the category by it, and two
    // runs on one database would pick each other's.
    const categoryName = `Categoria de teste ${runId} ${width}`
    const category = await tx(db, SYSTEM, () => one<{ id: string }>(db,
      `insert into categories (parent_id, slug, name, default_supplier_type, sort_order)
       select r.id, $1, $2, 'service', 999 from categories r where r.slug = 'eventos' returning id`,
      [`${CATEGORY_SLUG}-${runId}-${width}`, categoryName]))

    const newcomer = newcomers[width]!
    await makeNewcomer(db, newcomer)

    sets[width] = {
      schedule, booking: { ...booking, short, long }, mixed: { ...mixed, first, second, asked },
      home: { ...home, offering: atHome },
      category: { id: category.id, name: categoryName }, newcomer,
    }
  }
  return { day, dayOff, sets, homeVisitsWereOpen }
}

/** Private to the parceiro (0077): no visitor page may carry it. */
export const TIME_OFF_NOTE = 'Consulta que só a dona conhece'

/** An account as the sign-up form leaves it: confirmed, the Termos and
 *  Privacidade in force accepted, 18+ stated (seed/demo does the same). */
async function makeNewcomer(db: Client, n: Newcomer): Promise<void> {
  await db.query(
    `insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data, raw_app_meta_data)
     values ($1, $2, now(), '{"full_name":"Nova Parceira"}', '{"app_role":"client"}')`, [n.id, n.email])
  await db.query(
    `insert into legal_acceptances (profile_id, document_id, context)
     select $1, id, 'signup' from legal_current where kind in ('terms', 'privacy')`, [n.id])
  await db.query(`insert into age_confirmations (profile_id) values ($1)`, [n.id])
  await db.query(
    `insert into auth.sessions (id, user_id, created_at, updated_at, aal, user_agent)
     values ($1, $2, now(), now(), 'aal1', 'ngueza-e2e')`, [n.sessionId, n.id])
}

/** One run's parceiros, their bookings, its category and its newcomers. */
export async function removeAppointmentRows(db: Client, runId: string): Promise<void> {
  await db.query('begin')
  try {
    const { rows } = await db.query<{ id: string }>(
      `select id from providers where starts_with(slug, $1)
          or owner_id in (select id from auth.users where starts_with(email, $2))`,
      [`${SLUG}-${runId}-`, `e2e-novo-${runId}-`])
    await removeProviders(db, rows.map((r) => r.id))
    await db.query(`delete from categories where starts_with(slug, $1)`, [`${CATEGORY_SLUG}-${runId}-`])
    const { rows: people } = await db.query<{ id: string }>(
      `select id from auth.users where starts_with(email, $1)`, [`e2e-novo-${runId}-`])
    const ids = people.map((r) => r.id)
    await db.query(`delete from notification_outbox where recipient_id = any($1::uuid[])`, [ids])
    await db.query(`delete from profiles where id = any($1::uuid[])`, [ids])
    await db.query(`delete from auth.users where id = any($1::uuid[])`, [ids])
    await db.query('commit')
  } catch (error) {
    await db.query('rollback').catch(() => {})
    throw error
  }
}

/** Inside the caller's transaction. */
async function removeProviders(db: Client, ids: string[]): Promise<void> {
  const { rows } = await db.query<{ id: string }>(`select id from bookings where provider_id = any($1::uuid[])`, [ids])
  const bookings = rows.map((r) => r.id)
  await db.query(
    `delete from notification_outbox where context->>'booking_id' = any($1::text[]) or source_id = any($1::text[])`, [bookings])
  // booking_events is append-only (0006): see the top of this file.
  await db.query(`set local session_replication_role = replica`)
  await db.query(`delete from booking_events where booking_id = any($1::uuid[])`, [bookings])
  // The Termos accepted with a request outlive it (on delete set null).
  await db.query(`delete from legal_acceptances where booking_id = any($1::uuid[])`, [bookings])
  await db.query(`set local session_replication_role = origin`)
  await db.query(`delete from bookings where id = any($1::uuid[])`, [bookings])
  await db.query(`delete from providers where id = any($1::uuid[])`, [ids])
}

/** What runs that are no longer going left. Returns how many there were. */
async function removeLeftovers(db: Client, ownRunId: string): Promise<number> {
  let removed = 0
  const { rows } = await db.query<{ run: string }>(
    `select substring(slug from '^${SLUG}-([0-9a-f]{8})-') as run from providers where starts_with(slug, '${SLUG}-')
     union select substring(slug from '^${CATEGORY_SLUG}-([0-9a-f]{8})-') from categories where starts_with(slug, '${CATEGORY_SLUG}-')
     union select substring(email from '^e2e-novo-([0-9a-f]{8})-') from auth.users where starts_with(email, 'e2e-novo-')`)
  for (const { run } of rows) {
    if (!run || run === ownRunId) continue
    const { free } = await one<{ free: boolean }>(db, 'select pg_try_advisory_lock($1, $2) as free', [RUN_LOCK, lockKey(run)])
    if (!free) continue // still going
    try {
      await removeAppointmentRows(db, run)
      removed += 1
    } finally {
      await db.query('select pg_advisory_unlock($1, $2)', [RUN_LOCK, lockKey(run)])
    }
  }
  return removed
}

/** So a retried registration starts from somebody with no business. */
export async function forgetBusinessesOf(db: Client, personId: string): Promise<void> {
  await db.query('begin')
  try {
    const { rows } = await db.query<{ id: string }>(`select id from providers where owner_id = $1`, [personId])
    await removeProviders(db, rows.map((r) => r.id))
    await db.query('commit')
  } catch (error) {
    await db.query('rollback').catch(() => {})
    throw error
  }
}

// ---- home_visits_open --------------------------------------------------

async function underHomeLock<T>(db: Client, fn: () => Promise<T>): Promise<T> {
  await db.query('select pg_advisory_lock($1, 0)', [HOME_LOCK])
  try {
    return await fn()
  } finally {
    await db.query('select pg_advisory_unlock($1, 0)', [HOME_LOCK])
  }
}

const setHomeVisits = (db: Client, open: boolean) => tx(db, SYSTEM, () => db.query(
  `update platform_switches set is_on = $1 where key = 'home_visits_open' and is_on <> $1`, [open]))

export const restoreHomeVisits = (db: Client, open: boolean) => underHomeLock(db, () => setHomeVisits(db, open))

export interface HomeVisits {
  set: (open: boolean) => Promise<unknown>
  /** Puts the switch back and lets the next holder in. */
  release: () => Promise<void>
}

/**
 * The switch is one row for the whole database, so whoever tests it holds
 * a lock on it until done: the 390 and 1440 projects, and two runs on one
 * database, take turns. If the holder dies its lock goes with its
 * connection, and the next holder sets the state it needs.
 */
export async function holdHomeVisits(db: Client, restoreTo: boolean): Promise<HomeVisits> {
  await db.query('select pg_advisory_lock($1, 0)', [HOME_LOCK])
  return {
    set: (open) => setHomeVisits(db, open),
    release: async () => {
      try {
        await setHomeVisits(db, restoreTo)
      } finally {
        await db.query('select pg_advisory_unlock($1, 0)', [HOME_LOCK])
      }
    },
  }
}
