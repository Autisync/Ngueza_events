import type { Metadata } from 'next'
import { asVisitor } from '@/lib/db'
import { recordSearch, search, takenThatDay, type Cursor, type SearchSort } from '@/lib/search'
import { formatYmd } from '@/lib/project-math'
import { majorInput, parseMajor } from '@/lib/money'
import { amenitiesInUse } from '@/lib/amenities'
import { isCrawler, sessionId } from '@/lib/session'
import { categoriesWithSupply, openCategories, searchPicker, type CategoryOption } from '@/lib/categories'
import { CategoryOptions } from '@/app/CategoryOptions'
import { EmptyState } from '@/app/EmptyState'
import { SupplierCard } from '@/app/SupplierCard'
import styles from './search.module.css'
import { calendarDate, firstParam, intInRange, isUuid, todayInLuanda } from '@/lib/safe'

export const metadata: Metadata = {
  title: 'Procurar serviços em Luanda',
  description:
    'Do salão de festas ao canalizador: parceiros verificados em Luanda. ' +
    'Filtre por categoria, zona e data e veja apenas quem está livre.',
}

export const dynamic = 'force-dynamic'

// Every value may arrive repeated (an array) or hand-typed; nothing here
// reaches a Postgres cast unvalidated. An invalid value is treated as
// absent, so a mistyped or WhatsApp-mangled link still shows results
// instead of a 500.
type Params = Record<'categoria' | 'zona' | 'pessoas' | 'data' | 'depois' | 'orcamento' | 'ordem' | 'comodidade', string | string[] | undefined>

const SORTS: Record<SearchSort, string> = {
  relevancia: 'Relevância',
  preco: 'Preço mais baixo',
  avaliacao: 'Mais bem avaliados',
}

/** "450.000" → cêntimos; anything unparsable, zero or absurd is no budget. */
function budget(raw: string | undefined): bigint | undefined {
  if (!raw || raw.length > 20) return undefined
  try {
    const v = parseMajor(raw)
    return v > 0n ? v : undefined
  } catch {
    return undefined
  }
}

type Municipality = { id: string; slug: string; name: string; path: string }

async function filters(): Promise<{
  categories: CategoryOption[]
  open: CategoryOption[]
  municipalities: Municipality[]
}> {
  return asVisitor(async (c) => {
    // The picker offers only categories somebody can actually be found
    // under (slice 42, review R002): a filter that can only ever return
    // "nada encontrado" is a dead end. Supply now counts across the
    // category's scope (slice 52), so a vertical, or a category that only
    // has suppliers cross-listed into it, is offered too. Visitors see
    // only public suppliers (RLS).
    const categories = await categoriesWithSupply(c)
    // A link may name any open category, with supply or not: the
    // planner's "procurar" links, booking emails, the rail. Resolving
    // only against the picker used to drop the filter silently and show
    // everything (and record the search without its category, losing
    // the recruitment signal for an empty one).
    const open = await openCategories(c)
    // `path` ("luanda/talatona") names a município unambiguously: location
    // slugs are unique only under one parent, so a second province can
    // bring a second "centro" (slice 55).
    const locs = await c.query<Municipality>(
      `select l.id, l.slug, l.name, coalesce(p.slug || '/', '') || l.slug as path
         from locations l left join locations p on p.id = l.parent_id
        where l.is_active and l.level = 'municipality' order by l.name`,
    )
    return { categories, open, municipalities: locs.rows }
  })
}

/** An id, or a slug resolved against the known list ("?zona=talatona"). */
function resolve<T extends { id: string; slug: string }>(raw: string | string[] | undefined, list: T[]): T | undefined {
  const v = firstParam(raw)?.trim().toLowerCase()
  if (!v) return undefined
  return list.find((x) => (isUuid(v) ? x.id === v : x.slug === v))
}

/**
 * "?zona=" as an id, a path ("luanda/talatona") or, while it names only one
 * município, a bare slug ("talatona"). An ambiguous bare slug resolves to
 * nothing rather than to whichever row came first.
 */
function resolveZone(raw: string | string[] | undefined, list: Municipality[]): Municipality | undefined {
  const v = firstParam(raw)?.trim().toLowerCase()
  if (!v) return undefined
  const byId = list.find((m) => m.id === v)
  if (byId) return byId
  if (v.includes('/')) return list.find((m) => m.path === v)
  const bySlug = list.filter((m) => m.slug === v)
  return bySlug.length === 1 ? bySlug[0] : undefined
}

function decodeCursor(raw?: string): Cursor | undefined {
  if (!raw || raw.length > 1000) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (isUuid(parsed?.id) && typeof parsed?.name === 'string' && parsed.name.length <= 200) {
      const sortNum = typeof parsed.sortNum === 'string' && /^-?\d+(\.\d+)?$/.test(parsed.sortNum) ? parsed.sortNum : undefined
      const sort = parsed.sort in SORTS ? (parsed.sort as SearchSort) : undefined
      return { isDemo: Boolean(parsed.isDemo), hasPrice: Boolean(parsed.hasPrice), name: parsed.name, id: parsed.id, sort, sortNum }
    }
  } catch {
    // A malformed cursor is a first page, not an error page.
  }
  return undefined
}

const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url')

export default async function Procurar({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams
  const [{ categories, open, municipalities }, amenities] = await Promise.all([filters(), amenitiesInUse()])
  // Repeated ?comodidade=gerador&comodidade=estacionamento; only known
  // slugs survive, so nothing hand-typed reaches the query.
  const askedAmenities = [params.comodidade ?? []].flat()
  const chosen = amenities.filter((a) => askedAmenities.includes(a.slug))
  const category = resolve(params.categoria, open)
  const zone = resolveZone(params.zona, municipalities)
  const date = calendarDate(params.data)
  const pastDate = date !== undefined && date < todayInLuanda()

  const query = {
    categoryId: category?.id,
    locationId: zone?.id,
    capacity: intInRange(params.pessoas, 1, 100000),
    // A past date is not "livre" — it is simply not a question we answer.
    date: pastDate ? undefined : date,
    maxPriceMinor: budget(firstParam(params.orcamento)),
    amenities: chosen.map((a) => a.slug),
    sort: (firstParam(params.ordem) ?? '') in SORTS ? (firstParam(params.ordem) as SearchSort) : 'relevancia' as SearchSort,
    cursor: decodeCursor(firstParam(params.depois)),
  }

  const results = await search(query)
  // Nothing on that date: is it because everyone matching is taken that
  // day (slice 43c, V1)? Then say so, and offer the nearest free days.
  const taken = results.hits.length === 0 && !query.cursor ? await takenThatDay(query) : null
  const noun = category && category.defaultSupplierType === 'venue' ? ['espaço', 'espaços'] : ['parceiro', 'parceiros']
  // A vertical is offered as "Tudo em Eventos" once there is a second one
  // to tell it from, or when the link that brought the visitor named it:
  // the select must show what the page is filtering by.
  const { options: pickable, wholeVertical } = searchPicker(categories, category?.id)

  // Zero-result searches are the supplier recruitment list, written by
  // clients (§48). Nothing here can be backfilled later. A "Ver mais"
  // page is the same search, not a new one.
  if (!query.cursor && !(await isCrawler())) {
    await recordSearch({
      sessionId: await sessionId(),
      query,
      resultCount: results.hits.length,
    })
  }

  // Rebuilt from the validated values, never echoed back raw.
  const next = new URLSearchParams()
  if (category) next.set('categoria', category.id)
  if (zone) next.set('zona', zone.id)
  if (query.capacity) next.set('pessoas', String(query.capacity))
  if (query.date) next.set('data', query.date)
  if (query.maxPriceMinor) next.set('orcamento', majorInput(query.maxPriceMinor))
  if (query.sort !== 'relevancia') next.set('ordem', query.sort)
  for (const a of chosen) next.append('comodidade', a.slug)
  if (results.nextCursor) next.set('depois', encodeCursor(results.nextCursor))
  // The request starts from what was searched (slice 43c, V1).
  const quoteParams = new URLSearchParams()
  if (category) quoteParams.set('categoria', category.id)
  if (zone) quoteParams.set('zona', zone.id)
  if (query.date) quoteParams.set('data', query.date)
  if (query.capacity) quoteParams.set('pessoas', String(query.capacity))
  const quoteHref = `/pedir-orcamento${quoteParams.size ? `?${quoteParams.toString()}` : ''}`
  // The same search on another day, or across all of Luanda.
  const withParams = (change: Record<string, string | null>) => {
    const p = new URLSearchParams(next)
    p.delete('depois')
    for (const [k, v] of Object.entries(change)) {
      if (v === null) p.delete(k)
      else p.set(k, v)
    }
    return `/procurar?${p.toString()}`
  }
  const dayLabel = (ymd: string) => formatYmd(ymd, { year: ymd.slice(0, 4) !== todayInLuanda().slice(0, 4) }) ?? ymd

  return (
    <main>
      <section className={styles.bar}>
        <div className={styles.wrap}>
          <form className={styles.form} method="get" action="/procurar">
            <label className={styles.f}>
              <span className={styles.lab}>O que procura</span>
              <select className={styles.ctl} name="categoria" defaultValue={category?.id ?? ''}>
                <option value="">Todas as categorias</option>
                <CategoryOptions options={pickable} wholeVertical={wholeVertical}
                                 current={category} currentLabel="Sem parceiros ainda" />
              </select>
            </label>
            <label className={styles.f}>
              <span className={styles.lab}>Zona</span>
              <select className={styles.ctl} name="zona" defaultValue={zone?.id ?? ''}>
                <option value="">Toda a Luanda</option>
                {municipalities.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.f}>
              <span className={styles.lab}>Data</span>
              <input className={styles.ctl} type="date" name="data" min={todayInLuanda()} defaultValue={query.date ?? ''} />
            </label>
            <label className={styles.f}>
              <span className={styles.lab}>Pessoas</span>
              <input className={styles.ctl} type="number" name="pessoas" min={1} max={100000}
                     inputMode="numeric" placeholder="200" defaultValue={query.capacity ?? ''} />
            </label>
            {/* Kept out of the way on a phone, where six stacked fields
                pushed every result below the first screen; open whenever
                one of them is in use. */}
            <details className={styles.moreFilters} open={Boolean(query.maxPriceMinor) || query.sort !== 'relevancia' || chosen.length > 0}>
              <summary>Mais filtros</summary>
            <label className={styles.f}>
              <span className={styles.lab}>Orçamento até (Kz)</span>
              <input className={styles.ctl} name="orcamento" inputMode="decimal" placeholder="500.000"
                     defaultValue={query.maxPriceMinor ? majorInput(query.maxPriceMinor) : ''} />
            </label>
            <label className={styles.f}>
              <span className={styles.lab}>Ordenar</span>
              <select className={styles.ctl} name="ordem" defaultValue={query.sort}>
                {Object.entries(SORTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {/* Amenities (slice 45): only those some listed space has. */}
            {amenities.length > 0 ? (
              <fieldset className={styles.amen}>
                <legend className={styles.lab}>O espaço tem</legend>
                {amenities.map((a) => (
                  <label key={a.id} className={styles.amenChip}>
                    <input type="checkbox" name="comodidade" value={a.slug}
                           defaultChecked={chosen.some((c) => c.id === a.id)} />
                    <span>{a.name}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}
            </details>
            <button className={styles.go} type="submit">
              Procurar
            </button>
          </form>
        </div>
      </section>

      <div className={styles.wrap}>
        <div className={styles.head}>
          <p className={styles.count}>
            {/* The page size, not a total: say so when there are more. */}
            <strong>{results.hits.length}{results.nextCursor ? '+' : ''}</strong>
            {results.hits.length === 1 && !results.nextCursor ? ` ${noun[0]}` : ` ${noun[1]}`}
            {query.date ? ` ${results.hits.length === 1 && !results.nextCursor ? 'livre' : 'livres'} a ${query.date.split('-').reverse().join('/')}` : ''}
            {query.capacity ? ` · ${query.capacity} pessoas` : ''}
            {query.maxPriceMinor ? ` · até ${majorInput(query.maxPriceMinor)} Kz` : ''}
            {chosen.length > 0 ? ` · com ${chosen.map((a) => a.name.toLowerCase()).join(', ')}` : ''}
          </p>
          {pastDate ? <p className={styles.count}>Essa data já passou — a mostrar sem filtro de data.</p> : null}
        </div>

        {taken ? (
          <div className={styles.empty}>
            <EmptyState title={`Ocupado a ${dayLabel(query.date!)}`}>
              <p>
                {/* No agreement with the names: «Quinta das Palmeiras» and
                    «Salão Horizonte» read the same sentence. */}
                Sem disponibilidade nesse dia: <strong>{taken.names.join(', ')}</strong>
                {taken.more ? ' e outros' : ''}.
              </p>
              {taken.freeDays.length > 0 ? (
                <>
                  <p>Dias livres mais próximos:</p>
                  <div className={styles.actions}>
                    {taken.freeDays.map((d) => (
                      <a key={d} className={styles.action} href={withParams({ data: d })}>{dayLabel(d)}</a>
                    ))}
                  </div>
                </>
              ) : null}
              <div className={styles.actions}>
                {zone ? <a className={styles.actionQuiet} href={withParams({ zona: null })}>Alargar a toda a Luanda</a> : null}
                <a className={styles.actionQuiet} href={quoteHref}>Pedir orçamento</a>
              </div>
            </EmptyState>
          </div>
        ) : results.hits.length === 0 ? (
          <div className={styles.empty}>
            <EmptyState title="Ainda não temos parceiros aqui">
              <p>Não encontrámos {noun[1]} com estes critérios.</p>
              <p>
                Descreva o que precisa uma vez e os parceiros que correspondem respondem-lhe
                com um preço.
              </p>
              <div className={styles.actions}>
                <a className={styles.action} href={quoteHref}>Pedir orçamento</a>
                {zone ? <a className={styles.actionQuiet} href={withParams({ zona: null })}>Alargar a toda a Luanda</a> : null}
                <a className={styles.actionQuiet} href="/lista-de-espera">Lista de espera</a>
              </div>
            </EmptyState>
          </div>
        ) : (
          <div className={styles.grid}>
            {results.hits.map((hit, i) => (
              <SupplierCard hit={hit} key={hit.id} priority={i < 2} />
            ))}
          </div>
        )}

        {results.nextCursor ? (
          <a className={styles.more} href={`/procurar?${next.toString()}`}>
            Ver mais {noun[1]}
          </a>
        ) : null}
      </div>
    </main>
  )
}
