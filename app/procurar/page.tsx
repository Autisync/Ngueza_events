import type { Metadata } from 'next'
import { cache } from 'react'
import { asVisitor } from '@/lib/db'
import { decodeCursor, encodeCursor, recordSearch, search, takenThatDay, type SearchSort } from '@/lib/search'
import { formatMinor, majorInput, parseMajor } from '@/lib/money'
import { shortDay } from '@/lib/date-state'
import {
  SORT_CHIPS, cardDateState, cardSpaces, isSortKey, resultCount, searchHeading, searchSummary,
} from '@/lib/search-copy'
import { amenitiesInUse } from '@/lib/amenities'
import { isCrawler, sessionId } from '@/lib/session'
import { categoriesWithSupply, openCategories, searchPicker, type CategoryOption } from '@/lib/categories'
// First on purpose: anywhere later, the build ties the dashboards' styles to
// this file and every visitor to the home page downloads them (slice 91).
import frase from '@/app/ui/sentence.module.css'
import { CategoryOptions } from '@/app/CategoryOptions'
import { SupplierCard } from '@/app/SupplierCard'
import cards from '@/app/supplier-card.module.css'
import { Button } from '@/app/ui/Button'
import { Chip, ChipCheck, ChipRow } from '@/app/ui/Chip'
import { Sheet } from '@/app/ui/Sheet'
import { Icon, ICON_INLINE } from '@/app/icons'
import { KeysetPager } from '@/app/ui/Pager'
import styles from './search.module.css'
import { calendarDate, firstParam, intInRange, isUuid, todayInLuanda } from '@/lib/safe'
import { isNewsletterReturn } from '@/lib/newsletter-return'
import { homeDays, type HomeDay } from '@/lib/home-days'
import { inSentence } from '@/lib/home-copy'
import { CROWD } from '@/lib/home-crowd'
import { coverImageUrl } from '@/lib/media'

const DESCRIPTION =
  'Do salão de festas ao canalizador: parceiros verificados em Luanda. ' +
  'Filtre por categoria, zona e data e veja apenas quem está livre.'

/** The title follows the search (slice 78): «Salões de festas em
 *  Talatona», not «Procurar espaços», which was wrong for a DJ. */
export async function generateMetadata({ searchParams }: { searchParams: Promise<Params> }): Promise<Metadata> {
  const params = await searchParams
  const { open, municipalities } = await filters()
  const category = resolve(params.categoria, open)
  const zone = resolveZone(params.zona, municipalities)
  if (!category && !zone) return { title: 'Procurar serviços em Luanda', description: DESCRIPTION }
  return {
    title: searchHeading({ category: category?.name, zone: zone?.name, today: todayInLuanda() }, { withDate: false }),
    description: DESCRIPTION,
  }
}

export const dynamic = 'force-dynamic'

// Every value may arrive repeated (an array) or hand-typed; nothing here
// reaches a Postgres cast unvalidated. An invalid value is treated as
// absent, so a mistyped or WhatsApp-mangled link still shows results
// instead of a 500.
type Params = Record<'categoria' | 'zona' | 'pessoas' | 'data' | 'depois' | 'orcamento' | 'ordem' | 'comodidade' | 'verificados' | 'novidades', string | string[] | undefined>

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

/** «sábado, 2 de janeiro», with the year when it is not this one. */
function spokenDay(d: HomeDay, today: string): string {
  const year = d.ymd.slice(0, 4)
  return `${d.weekday}, ${d.day} de ${d.month}${year === today.slice(0, 4) ? '' : ` de ${year}`}`
}

type Municipality = { id: string; slug: string; name: string; path: string }

// Read once per request: the title (generateMetadata) and the page both
// resolve the query against these rows.
const filters = cache(async (): Promise<{
  categories: CategoryOption[]
  open: CategoryOption[]
  municipalities: Municipality[]
}> => {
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
})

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
  const today = todayInLuanda()
  const pastDate = date !== undefined && date < today
  const askedSort = firstParam(params.ordem)

  const query = {
    categoryId: category?.id,
    locationId: zone?.id,
    capacity: intInRange(params.pessoas, 1, 100000),
    // A past date is not "livre" — it is simply not a question we answer.
    date: pastDate ? undefined : date,
    maxPriceMinor: budget(firstParam(params.orcamento)),
    amenities: chosen.map((a) => a.slug),
    sort: (isSortKey(askedSort) ? askedSort : 'relevancia') as SearchSort,
    verifiedOnly: firstParam(params.verificados) === '1',
    cursor: decodeCursor(firstParam(params.depois)),
  }

  const results = await search(query)
  // Nothing on that date: is it because everyone matching is taken that
  // day (slice 43c, V1)? Then say so, and offer the nearest free days
  // (slice 78: at most 3, within 60 days, one extra query).
  const taken = results.hits.length === 0 && !query.cursor ? await takenThatDay(query) : null
  const venues = category?.defaultSupplierType === 'venue'
  const noun = venues ? ['espaço', 'espaços'] : ['parceiro', 'parceiros']
  // A vertical is offered as "Tudo em Eventos" once there is a second one
  // to tell it from, or when the link that brought the visitor named it:
  // the select must show what the page is filtering by.
  const { options: pickable, wholeVertical } = searchPicker(categories, category?.id)

  // Zero-result searches are the supplier recruitment list, written by
  // clients (§48). Nothing here can be backfilled later. A "Ver mais"
  // page is the same search, not a new one; so is the page the footer's
  // newsletter form comes back to (slice 76).
  if (!query.cursor && !isNewsletterReturn(params) && !(await isCrawler())) {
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
  if (query.verifiedOnly) next.set('verificados', '1')
  for (const a of chosen) next.append('comodidade', a.slug)
  const firstPage = `/procurar${next.size ? `?${next.toString()}` : ''}`
  if (results.nextCursor) next.set('depois', encodeCursor(results.nextCursor))
  // The request starts from what was searched (slice 43c, V1).
  const quoteParams = new URLSearchParams()
  if (category) quoteParams.set('categoria', category.id)
  if (zone) quoteParams.set('zona', zone.id)
  if (query.date) quoteParams.set('data', query.date)
  if (query.capacity) quoteParams.set('pessoas', String(query.capacity))
  const quoteHref = `/pedir-orcamento${quoteParams.size ? `?${quoteParams.toString()}` : ''}`
  // The same search on another day, across all of Luanda, in another
  // order: always from the first page.
  const withParams = (change: Record<string, string | null>) => {
    const p = new URLSearchParams(next)
    p.delete('depois')
    for (const [k, v] of Object.entries(change)) {
      if (v === null) p.delete(k)
      else p.set(k, v)
    }
    const qs = p.toString()
    return qs ? `/procurar?${qs}` : '/procurar'
  }
  const dayLabel = (ymd: string) => shortDay(ymd, today) ?? ymd

  // The query read back (plan §4.3): the H1, and on a phone one line in
  // place of the filter panel, which opens as a sheet.
  const words = { category: category?.name, zone: zone?.name, date: query.date, today }
  const heading = searchHeading(words, { withDate: false })
  // The day asked, as the home page draws it; one further ahead than the
  // strip goes gets a leaf of its own at the end.
  const days = homeDays(today)
  const asked = query.date ? homeDays(query.date, 1)[0] : undefined
  const leaves = asked && !days.some((d) => d.ymd === asked.ymd) ? [...days, asked] : days
  // The person of the trade searched for, or all six (lib/home-crowd.ts).
  const person = CROWD.find((p) => p.slug === category?.slug)
  // Written as the middle of a sentence, like the home page's.
  const spoken = pickable.map((o) => ({ ...o, name: inSentence(o.name) }))
  const summary = searchSummary({
    ...words,
    capacity: query.capacity,
    budget: query.maxPriceMinor ? formatMinor(query.maxPriceMinor, { compact: true }) : undefined,
    amenities: chosen.length,
    verifiedOnly: query.verifiedOnly,
  })
  const moreOpen = Boolean(query.maxPriceMinor) || chosen.length > 0

  // How the results are laid out (supplier-card.module.css): the first one
  // large when its photo can carry it and the rest fill the rows beside it.
  const shown = results.hits.length
  const large = coverImageUrl(results.hits[0]?.coverImageId ?? null, 'card') !== null && (shown === 1 || (shown >= 3 && shown !== 4))
  const layout = large ? (shown === 1 ? cards.solo : cards.mosaic) : shown === 2 || shown === 4 ? cards.pairs : ''

  return (
    <main>
      <div className={styles.top}>
        {/* The home page's stage (slice 91): the day asked behind the people
            of the trade, and the strip of days they stand behind. */}
        <section className={styles.band} data-dia="meio">
          <div className={asked ? styles.stage : `${styles.stage} ${styles.noDay}`}>
            <h1 className={styles.h1}>
              {heading}
              {asked ? <span className={styles.when}> {spokenDay(asked, today)}</span> : null}
            </h1>
            <div className={styles.scene} aria-hidden="true">
              {asked ? <b className={styles.numeral}>{asked.day}</b> : null}
              {/* Desktop only: on a phone they would race the first
                  parceiro's photo, and the first screen is the results'. */}
              {person
                ? <img className={styles.person} src={`/pessoas/${person.person}.webp`} width={person.width} height={person.height} alt="" loading="lazy" decoding="async" />
                : <img className={styles.group} src="/pessoas/grupo.webp" width={760} height={411} alt="" loading="lazy" decoding="async" />}
            </div>
          </div>
          {/* Links, so a day is one tap and works without JavaScript.
              nofollow: fifteen more searches per page are not for crawlers. */}
          <nav className={styles.strip} aria-label="Escolher o dia">
            <a className={`${styles.leaf} ${styles.any}`} href={withParams({ data: null })} rel="nofollow" aria-current={asked ? undefined : 'true'}>
              <span>qualquer</span>{' '}<b>dia</b>
            </a>
            {leaves.map((d) => {
              // The name starts with the words on the leaf, so saying them
              // to a voice control finds it.
              const top = days.includes(d) ? d.short : d.month.slice(0, 3)
              return (
                <a className={styles.leaf} key={d.ymd} href={withParams({ data: d.ymd })} rel="nofollow"
                   aria-label={`${top} ${d.day}, ${d.weekday}, ${d.month}`} aria-current={d.ymd === query.date ? 'true' : undefined}>
                  <span>{top}</span>{' '}<b>{d.day}</b>
                </a>
              )
            })}
            {/* On a desktop the sentence below holds the date field. */}
            <button className={`${styles.leaf} ${styles.any} ${styles.otherDay}`} type="button" popoverTarget="filtros">
              <span>outra</span>{' '}<b>data</b>
            </button>
          </nav>
        </section>

        <div className={`${styles.wrap} ${styles.summaryRow}`}>
          <p className={styles.summary}>{summary.join(' · ')}</p>
          <Sheet id="filtros" label="Alterar a procura" inlineWide
                 trigger={<><Icon name="search" size={ICON_INLINE} />Alterar</>}>
            {/* A plain GET form: it submits with or without JavaScript,
                from the sheet on a phone or inline on a desktop. */}
            <form className={styles.form} method="get" action="/procurar">
              <p className={`${frase.words} ${styles.words}`}>
                Procuro{' '}
                <span className={frase.pick}>
                  <select className={frase.blank} name="categoria" defaultValue={category?.id ?? ''} aria-label="O que procura">
                    <option value="">qualquer serviço</option>
                    <CategoryOptions options={spoken} wholeVertical={wholeVertical}
                                     current={category ? { ...category, name: inSentence(category.name) } : undefined}
                                     currentLabel="Sem parceiros ainda" />
                  </select>
                </span>{' '}
                <span className={frase.together}>
                  em{' '}
                  <span className={frase.pick}>
                    <select className={frase.blank} name="zona" defaultValue={zone?.id ?? ''} aria-label="Zona">
                      <option value="">toda a Luanda</option>
                      {municipalities.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </select>
                  </span>
                </span>{' '}
                <span className={frase.together}>
                  para{' '}
                  <input className={`${frase.blank} ${frase.count}`} type="number" name="pessoas" min={1} max={100000}
                         inputMode="numeric" autoComplete="off" placeholder="quantas" defaultValue={query.capacity ?? ''}
                         aria-label="Número de pessoas (opcional)" />{' '}
                  pessoas
                </span>{' '}
                <span className={frase.together}>
                  no dia{' '}
                  <input className={frase.blank} type="date" name="data" min={today} defaultValue={query.date ?? ''} aria-label="Data (opcional)" />
                </span>
              </p>
              <button className={styles.go} type="submit">Ver resultados</button>
              {/* Budget and amenities, folded away; open whenever one of
                  them is in use. The order and the «Verificados» chip
                  are links above the results, carried here so a new
                  search keeps them. */}
              <details className={styles.moreFilters} open={moreOpen}>
                <summary>Mais filtros</summary>
                <label className={styles.f}>
                  <span className={styles.lab}>Orçamento até (Kz)</span>
                  <input className={styles.ctl} name="orcamento" inputMode="decimal" aria-describedby="orcamento-dica"
                         defaultValue={query.maxPriceMinor ? majorInput(query.maxPriceMinor) : ''} />
                  <span className={styles.hint} id="orcamento-dica">ex.: 500.000</span>
                </label>
                {/* Amenities (slice 45): only those some listed space has. */}
                {amenities.length > 0 ? (
                  <fieldset className={styles.amen}>
                    <legend className={styles.lab}>O espaço tem</legend>
                    <div className={styles.amenList}>
                      {amenities.map((a) => (
                        <ChipCheck key={a.id} name="comodidade" value={a.slug}
                                   defaultChecked={chosen.some((c) => c.id === a.id)}>
                          {a.name}
                        </ChipCheck>
                      ))}
                    </div>
                  </fieldset>
                ) : null}
              </details>
              {query.sort !== 'relevancia' ? <input type="hidden" name="ordem" value={query.sort} /> : null}
              {query.verifiedOnly ? <input type="hidden" name="verificados" value="1" /> : null}
            </form>
          </Sheet>
        </div>
      </div>

      <div className={styles.wrap}>
        {pastDate ? <p className={styles.past}>Essa data já passou — a mostrar sem filtro de data.</p> : null}
        <div className={styles.head}>
          {shown > 0 ? (
            <p className={styles.count}>
              {resultCount({
                kinds: results.hits.map((h) => h.supplierType), more: results.nextCursor !== null,
                venueCategory: venues, dated: Boolean(query.date),
              })}
            </p>
          ) : null}
          {/* One row of 44 px chips (plan §4.3): the order, then the one
              filter people reach for. Links, so they work without JS. */}
          <div className={styles.tools}>
            <ChipRow label="Ordenar" bleed>
              {SORT_CHIPS.map((c) => (
                <Chip key={c.key} selected={query.sort === c.key}
                      href={withParams({ ordem: c.key === 'relevancia' ? null : c.key })}>
                  {c.label}
                </Chip>
              ))}
              <Chip selected={query.verifiedOnly} href={withParams({ verificados: query.verifiedOnly ? null : '1' })}>
                {query.verifiedOnly ? <Icon name="check" size={ICON_INLINE} /> : null}
                Verificados
              </Chip>
            </ChipRow>
          </div>
        </div>

        {taken ? (
          <section className={styles.empty} aria-labelledby="sem-resultados">
            <h2 className={styles.emptyTitle} id="sem-resultados">Ocupado a {dayLabel(query.date!)}</h2>
            <p>
              {/* No agreement with the names: «Quinta das Palmeiras» and
                  «Salão Horizonte» read the same sentence. */}
              Sem disponibilidade nesse dia: <strong>{taken.names.join(', ')}</strong>
              {taken.more ? ' e outros' : ''}.
            </p>
            {/* The days are nearest_free_days' (0083): free in the
                database, after the day asked and within 60 days of it. */}
            {taken.freeDays.length > 0 ? (
              <>
                <p>Dias livres mais próximos:</p>
                <ul className={styles.freeDays}>
                  {taken.freeDays.flatMap((ymd) => homeDays(ymd, 1)).map((d) => (
                    <li key={d.ymd}>
                      <a href={withParams({ data: d.ymd })} rel="nofollow"><span>{d.weekday}</span> <b>{d.day}</b> <span>{d.month}</span></a>
                    </li>
                  ))}
                </ul>
              </>
            ) : <p>Nenhum dia livre nos 60 dias seguintes.</p>}
            <div className={styles.ways}>
              <Button href={quoteHref} variant={taken.freeDays.length === 0 ? 'primary' : 'secondary'}>Pedir orçamento</Button>
              {zone ? <Button href={withParams({ zona: null })} variant="secondary">Alargar a toda a Luanda</Button> : null}
            </div>
          </section>
        ) : shown === 0 ? (
          <section className={`${styles.empty} ${styles.none}`} aria-labelledby="sem-resultados">
            <h2 className={styles.emptyTitle} id="sem-resultados">Ainda não temos parceiros aqui</h2>
            <p>
              Não encontrámos {noun[1]} com estes critérios. Descreva o que precisa uma vez e os
              parceiros que correspondem respondem-lhe com um preço.
            </p>
            <div className={styles.ways}>
              <Button href={quoteHref}>Pedir orçamento</Button>
              {zone ? <Button href={withParams({ zona: null })} variant="secondary">Alargar a toda a Luanda</Button> : null}
              <Button href="/lista-de-espera" variant="secondary">Lista de espera</Button>
            </div>
            <img className={styles.emptyPic} src="/pessoas/decoradora.webp" width={560} height={693} alt="" loading="lazy" decoding="async" />
          </section>
        ) : (
          <div className={[cards.list, layout, category ? cards.oneKind : ''].filter(Boolean).join(' ')}>
            {results.hits.map((hit, i) => {
              // A parceiro with no photo is a short row, not a 3:2 drawing (slice 79).
              // The database's answers, passed through: «Livre» per
              // resource_is_free for a venue, «Por confirmar» for a service.
              const listed = cardSpaces(hit, query.date)
              return (
                <SupplierCard hit={hit} key={hit.id} priority={i < 2} noPhoto="compact"
                              large={large && i === 0}
                              dateState={cardDateState(hit, query.date)}
                              partySize={query.capacity}
                              spaces={listed.spaces} moreSpaces={listed.more} />
              )
            })}
          </div>
        )}

        {/* By cursor (slice 88): onwards, and back to the first results once past them. */}
        <div className={styles.more}>
          <KeysetPager first={query.cursor ? firstPage : undefined} firstLabel="Primeiros resultados"
                       next={results.nextCursor ? `/procurar?${next.toString()}` : undefined}
                       nextLabel={`Mais ${noun[1]}`} label="Páginas de resultados" />
        </div>
      </div>
    </main>
  )
}
