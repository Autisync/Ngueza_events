import type { Metadata } from 'next'
import { comingSaturday } from '@/lib/date-state'
import { footerLinks, freeVenuesOn, homeCatalogue, parceirosWithPhotos, verifiedCount, type FooterLinks } from '@/lib/home'
import { heroSubtitle } from '@/lib/home-copy'
import { pickHomeRail } from '@/lib/home-rail'
import { categoryHref } from '@/lib/landing'
import { coverImageUrl } from '@/lib/media'
import { MAX_TTL_MS, memo } from '@/lib/memo'
import { todayInLuanda } from '@/lib/safe'
import type { SearchHit } from '@/lib/search'
import { CategoryIcon, Icon, ICON_INLINE, largeCategoryPhoto, phonePhotos } from './icons'
import { CategoryOptions } from './CategoryOptions'
import { EmptyState } from './EmptyState'
import { HomeCrowd, NOTHING } from './HomeCrowd'
import { SupplierCard } from './SupplierCard'
import { Button } from './ui/Button'
import { Rail } from './ui/Rail'
import { photoGround } from '@/lib/photo-colour'
import styles from './page.module.css'

/**
 * The home page (slice 24; reshaped by slice 76, plan
 * spec/ux/visitors.md §4.2): a short shop window for every kind of
 * service, at most 3,500 px tall on a 390 px phone.
 *
 *   1. The open sky (slice 85): the H1, still the mobile LCP element, and
 *      the crowd (app/HomeCrowd.tsx), six people who each open a category.
 *   2. The search card in the first screen: the same «O quê» as /procurar
 *      (categories with supply), and the vertical pills above it.
 *   3. The categories: the picker's own rows, the first six with a picture
 *      as a mosaic, the rest as chips.
 *   4. One parceiro rail: «Com datas livres neste sábado» when the
 *      database finds at least four real venues with a photo free that
 *      day; otherwise parceiros with a photo. Never a card without one.
 *   5. How it works and why to trust it, in one band, ending with the
 *      parceiro pitch (slice 80: the footer is the only dark block).
 *
 * Every list is read from rows as the visitor role and memoised for at
 * most five minutes (lib/memo.ts); the profile asks the database again,
 * so a stale «Livre» can never book anything. No client JavaScript.
 */

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'NGUEZA — encontre e reserve serviços em Angola',
  description:
    'Do salão de festas ao canalizador: parceiros verificados em Luanda. ' +
    'Veja preços, fotografias e disponibilidade e reserve sem se deslocar.',
}

/** Whether a card's photo can actually be drawn: a rail never shows one without. */
const drawable = (hit: SearchHit) => coverImageUrl(hit.coverImageId, 'card') !== null

/** How many categories the mosaic draws large. */
const MOSAIC_TILES = 6

const NO_ROWS: FooterLinks = { categories: [], zones: [] }

export default async function Home() {
  const today = todayInLuanda()
  // A real day by construction (todayInLuanda), so never null here.
  const saturday = comingSaturday(today) ?? today
  const [{ picker, verticals, rail, crowd, municipalities, answerHours }, free, parceiros, verified, rows] = await Promise.all([
    memo('home:catalogue', MAX_TTL_MS, homeCatalogue),
    memo(`home:free:${saturday}`, MAX_TTL_MS, () => freeVenuesOn(saturday)),
    memo('home:parceiros', MAX_TTL_MS, parceirosWithPhotos),
    memo('home:verified', MAX_TTL_MS, verifiedCount),
    // The footer's own memo entry (SiteHeader.tsx), so no second query:
    // zones with supply, the most supplied first.
    memo('footer:links', MAX_TTL_MS, footerLinks).catch(() => NO_ROWS),
  ])
  // What the hero says is on offer, from rows (lib/home-copy.ts): the
  // rail's categories and the zones where a visitor can open a listing.
  const subtitle = heroSubtitle(rail.map((c) => c.name), rows.zones.map((z) => z.label))
  // A tile whose category has parceiros opens its category page (slice 77);
  // the picker holds exactly those, so every tile normally does.
  const supplied = new Set(picker.options.map((o) => o.id))
  const pictured = rail.map((c) => ({ ...c, photo: largeCategoryPhoto(c.slug, c.coverImageId) }))
  const mosaic = pictured.filter((c) => c.photo).slice(0, MOSAIC_TILES)
  const others = pictured.filter((c) => !mosaic.includes(c))
  // Which rail, and which cards in it: lib/home-rail.ts, under test.
  const parceiroRail = pickHomeRail(free, parceiros, drawable)

  return (
    <main>
      <section className={styles.hero}>
        <div className={styles.wrap}>
          <div className={styles.stage}>
          <div className={styles.say}>
          <h1 className={styles.wedge}>
            Encontre e reserve serviços em Luanda
          </h1>
          <p className={styles.sub}>{subtitle}</p>

          {/* The verticals with supply, from the category rows: links, not
              tabs, so they need no JavaScript (plan §4.2 item 2). */}
          {verticals.length ? (
            <nav className={styles.pills} aria-label="Áreas de serviço">
              {verticals.map((v) => (
                <a className={styles.pill} key={v.id} href={`/procurar?categoria=${encodeURIComponent(v.slug)}`}>
                  <CategoryIcon slug={v.slug} icon={v.icon} size={ICON_INLINE} />
                  {v.name}
                </a>
              ))}
            </nav>
          ) : null}
          </div>
          <HomeCrowd categories={crowd} supplied={supplied} />
          </div>

          <form className={styles.searchCard} method="get" action="/procurar" role="search" aria-label="Procurar parceiros">
            <label className={`${styles.f} ${styles.wide}`}>
              <span className={styles.lab}>O que procura</span>
              <select className={styles.ctl} name="categoria" defaultValue="">
                <option value="">Todas as categorias</option>
                <CategoryOptions options={picker.options} wholeVertical={picker.wholeVertical} />
              </select>
            </label>
            <label className={`${styles.f} ${styles.wide}`}>
              <span className={styles.lab}>Zona</span>
              <select className={styles.ctl} name="zona" defaultValue="">
                <option value="">Toda a Luanda</option>
                {municipalities.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            </label>
            <label className={styles.f}>
              <span className={styles.lab}>Data</span>
              <input className={styles.ctl} type="date" name="data" min={today} />
            </label>
            {/* Always shown without JavaScript, so marked optional: only some
                categories need a number of people (plan §4.2 item 2). */}
            <label className={styles.f}>
              <span className={styles.lab}>Pessoas <span className={styles.opt}>(opcional)</span></span>
              <input className={styles.ctl} type="number" name="pessoas" min={1} max={100000} inputMode="numeric" />
            </label>
            <button className={styles.go} type="submit">Procurar serviços</button>
            {/* True since 0034: a parceiro sees the client's email and phone
                only after accepting. Re-check this line if that rule moves. */}
            <p className={styles.assure}>
              <Icon name="shield" size={ICON_INLINE} />
              O seu contacto só é partilhado quando o parceiro aceitar o pedido.
            </p>
          </form>
        </div>
      </section>

      <div className={styles.wrap}>
        {rail.length ? (
          <div className={styles.section}>
            <div className={styles.kindsHead}>
              <h2 className={styles.kindsTitle}>Explore por categoria</h2>
              <a className={styles.kindsAll} href="/procurar">Ver todos</a>
            </div>
            {mosaic.length ? (
              <ul className={styles.mosaic}>
                {mosaic.map((c) => (
                  <li key={c.id}>
                    <a className={styles.tile} href={categoryHref(c, supplied)}>
                      <picture>
                      {phonePhotos(c.photo!).map((s) => <source key={s.type} media="(max-width: 719px)" type={s.type} srcSet={s.src} />)}
                      {/* eslint-disable-next-line @next/next/no-img-element -- a signed media URL or a static /public asset */}
                      <img src={c.photo!} alt="" loading="lazy" decoding="async" style={photoGround(c.coverColour)} />
                      </picture>
                      <span className={styles.tileName}>{c.name}</span>
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
            {others.length ? (
              <ul className={styles.kinds}>
                {others.map((c) => (
                  <li key={c.id}>
                    <a className={styles.kind} href={categoryHref(c, supplied)}>
                      <CategoryIcon slug={c.slug} icon={c.icon} size={ICON_INLINE} />{c.name}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {parceiroRail.kind === 'saturday' ? (
          <div className={styles.section}>
            {/* Free on that day per resource_is_free (0014), read in
                search(); hidden under four cards (plan §4.2 item 4). */}
            <Rail title="Com datas livres neste sábado" seeAllHref={`/procurar?data=${saturday}`}>
              {parceiroRail.cards.map((hit) => (
                <SupplierCard hit={hit} key={hit.id} headingLevel={3} dateState={{ state: 'free', date: saturday }} />
              ))}
            </Rail>
          </div>
        ) : parceiroRail.kind === 'parceiros' ? (
          <div className={styles.section}>
            <Rail title="Descubra parceiros" seeAllHref="/procurar">
              {parceiroRail.cards.map((hit) => (
                <SupplierCard hit={hit} key={hit.id} headingLevel={3} />
              ))}
            </Rail>
          </div>
        ) : (
          <section className={styles.section}>
            <EmptyState actions={[[{ href: '/procurar', label: 'Ver parceiros', primary: true }]]}>
              <p>
                Os primeiros parceiros estão a chegar. Veja quem já está na NGUEZA, ou deixe o seu
                email no fim da página para saber das novidades.
              </p>
            </EmptyState>
          </section>
        )}
      </div>

      {/* How it works and why to trust it, one band (plan §4.2 item 5):
          Procure · Peça · Pague directamente ao parceiro. The verified
          count is its lede (slice 80: the facts row repeated the steps),
          only above a floor; the hours to answer from booking_hold_window,
          which the expiry uses (§4.6). */}
      <section className={styles.how} aria-labelledby="como-funciona">
        <div className={styles.wrap}>
          <h2 className={styles.howTitle} id="como-funciona">Como funciona</h2>
          {verified ? <p className={styles.howLede}>{verified} parceiros verificados por pessoas da NGUEZA.</p> : null}
          <ol className={styles.steps}>
            <li className={styles.step}>
              <span className={styles.stepNum} aria-hidden="true">1</span>
              <p><strong>Procure pela sua data.</strong> Escolha o que precisa, a zona e o dia.</p>
            </li>
            <li className={styles.step}>
              <span className={styles.stepNum} aria-hidden="true">2</span>
              <p>
                <strong>Peça a reserva.</strong>{' '}
                {answerHours ? `O parceiro tem ${answerHours} horas para responder.` : 'O parceiro responde ao seu pedido.'}
              </p>
            </li>
            <li className={styles.step}>
              <span className={styles.stepNum} aria-hidden="true">3</span>
              <p><strong>Pague directamente ao parceiro.</strong> Depois de aceitar, ele diz-lhe o total e como pagar.</p>
            </li>
          </ol>
          {/* The parceiro pitch closes the band, a pane of deep sky with a
              white button (slice 85). */}
          <div className={styles.pitch}>
            <div className={styles.pitchSay}>
              <h2 className={styles.pitchTitle}>Tem um negócio? Registe-o na NGUEZA.</h2>
              <p className={styles.pitchText}>
                Registe o negócio, envie os documentos e fique visível assim que verificado. Sem
                comissão sobre as reservas.
              </p>
              <Button variant="onBand" href="/registar-negocio">Registar o meu negócio</Button>
            </div>
            <picture>
              {/* A phone has just shown him in the crowd: no second download there. */}
              <source media="(max-width: 719px)" srcSet={NOTHING} />
              <img className={styles.pitchPic} src="/pessoas/cozinheiro.webp" width={560} height={844} alt="" loading="lazy" decoding="async" fetchPriority="low" />
            </picture>
          </div>
        </div>
      </section>
    </main>
  )
}
