import type { Metadata } from 'next'
import { comingSaturday } from '@/lib/date-state'
import { footerLinks, freeVenuesOn, homeCatalogue, parceirosWithPhotos, verifiedCount, type FooterLinks } from '@/lib/home'
import { heroSubtitle, inSentence } from '@/lib/home-copy'
import { homeDays } from '@/lib/home-days'
import { pickHomeRail } from '@/lib/home-rail'
import { categoryHref } from '@/lib/landing'
import { coverImageUrl } from '@/lib/media'
import { MAX_TTL_MS, memo } from '@/lib/memo'
import { todayInLuanda } from '@/lib/safe'
import type { SearchHit } from '@/lib/search'
import { inlineCategoryPhoto, phonePhotos } from './icons'
import { CategoryOptions } from './CategoryOptions'
import { EmptyState } from './EmptyState'
import { HomeCrowd } from './HomeCrowd'
import { HomeLineup } from './HomeLineup'
import { Button } from './ui/Button'
import { photoGround } from '@/lib/photo-colour'
import styles from './page.module.css'

/**
 * The home page (slice 24; reshaped by slices 76, 85 and 89): a short shop
 * window for every kind of service, at most 3,500 px tall on a 390 px phone.
 *
 *   1. The day. NGUEZA's one question is «who is free on my date», so the
 *      date is the picture: a numeral as tall as the people standing in
 *      front of it (app/HomeCrowd.tsx), changed by a strip of fourteen days.
 *   2. The search, as the sentence a person would say: «Procuro … em … para
 *      … pessoas». The same fields /procurar reads.
 *   3. The categories, one running list with their pictures set in the line.
 *   4. The parceiros (app/HomeLineup.tsx): «Com datas livres neste sábado»
 *      when the database finds at least four real venues with a photo free
 *      that day; otherwise parceiros with a photo. Never one without.
 *   5. How it works, along a time axis.
 *   6. The parceiro pitch.
 *
 * Every list is read from rows as the visitor role and memoised for at
 * most five minutes (lib/memo.ts); the profile asks the database again,
 * so a stale «Livre» can never book anything. No client JavaScript: the
 * strip is radio buttons, and the stylesheet shows the chosen numeral.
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
  const pictured = rail.map((c) => ({ ...c, photo: inlineCategoryPhoto(c.slug, c.coverImageId) }))
  const days = homeDays(today)
  // The same rows the search offers, written as the middle of a sentence.
  const spoken = picker.options.map((o) => ({ ...o, name: inSentence(o.name) }))
  // Which rail, and which cards in it: lib/home-rail.ts, under test.
  const parceiroRail = pickHomeRail(free, parceiros, drawable)

  return (
    <main>
      <form className={styles.ask} method="get" action="/procurar" role="search" aria-label="Procurar parceiros">
        <div className={styles.hero}>
          <div className={styles.stage}>
            <div className={styles.say}>
              <h1 className={styles.question}><span>De que precisa,</span> <span>e para que dia?</span></h1>
              <p className={styles.sub}>{subtitle}</p>
            </div>
            <div className={styles.scene}>
              {/* The numerals are a picture of the radio chosen below: the
                  radio's own label says the day to a screen reader. */}
              <div className={styles.day} aria-hidden="true">
                {days.map((d) => (
                  <div className={styles.numeral} key={d.ymd}>
                    <b>{d.day}</b><span>{d.weekday}<br />{d.month}</span>
                  </div>
                ))}
                <div className={styles.numeral}><b>?</b><span>escolha<br />a data</span></div>
              </div>
              <div className={styles.people}><HomeCrowd categories={crowd} supplied={supplied} /></div>
            </div>
          </div>

          <fieldset className={styles.strip}>
            <legend className={styles.hidden}>Para que dia?</legend>
            {days.map((d) => (
              <label className={styles.leaf} key={d.ymd}>
                <input type="radio" name="data" value={d.ymd} defaultChecked={d.ymd === saturday}
                       aria-label={`${d.weekday}, ${d.day} de ${d.month}`} />
                <span>{d.short}</span><b>{d.day}</b>
              </label>
            ))}
            {/* Empty, so /procurar reads the date field below instead
                (calendarDate takes the first one filled in). */}
            <label className={`${styles.leaf} ${styles.other}`}>
              <input type="radio" name="data" value="" aria-label="Outra data" />
              <span>outra</span><b>data</b>
            </label>
          </fieldset>
        </div>

        <div className={styles.sentence}>
          <p className={styles.words}>
            Procuro{' '}
            <span className={styles.pick}>
            <select className={styles.blank} name="categoria" defaultValue="" aria-label="O que procura">
              <option value="">qualquer serviço</option>
              <CategoryOptions options={spoken} wholeVertical={picker.wholeVertical} />
            </select>
            </span>{' '}
            <span className={styles.together}>
            em{' '}
            <span className={styles.pick}>
            <select className={styles.blank} name="zona" defaultValue="" aria-label="Zona">
              <option value="">toda a Luanda</option>
              {municipalities.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            </span>
            </span>{' '}
            <span className={styles.together}>
              para{' '}
              <input className={`${styles.blank} ${styles.count}`} type="number" name="pessoas" min={1} max={100000}
                     inputMode="numeric" autoComplete="off" placeholder="quantas" aria-label="Número de pessoas (opcional)" />{' '}
              pessoas
            </span>
            <span className={styles.otherDate}>
              {' '}no dia{' '}
              <input className={styles.blank} type="date" name="data" min={today} aria-label="Outra data" />
            </span>
          </p>
          <div className={styles.send}>
            <button className={styles.go} type="submit">Procurar para este dia</button>
            {/* True since 0034: a parceiro sees the client's email and phone
                only after accepting. Re-check this line if that rule moves. */}
            <p className={styles.assure}>O seu contacto só é partilhado quando o parceiro aceitar o pedido.</p>
          </div>
        </div>
      </form>

      {pictured.length ? (
        <section className={styles.kinds} aria-labelledby="categorias">
          <div className={styles.wrap}>
            <div className={styles.kindsHead}>
              <h2 className={styles.kindsTitle} id="categorias">Explore por categoria</h2>
              <a className={styles.kindsAll} href="/procurar">Ver todos</a>
            </div>
            <ul className={styles.running}>
              {pictured.map((c) => (
                <li key={c.id}>
                  <a href={categoryHref(c, supplied)}>
                    {c.photo ? (
                      <picture>
                        {phonePhotos(c.photo).map((p) => <source key={p.type} type={p.type} srcSet={p.src} />)}
                        <img src={c.photo} alt="" width={90} height={52} loading="lazy" decoding="async" style={photoGround(c.coverColour)} />
                      </picture>
                    ) : null}
                    <span>{c.name}</span>
                  </a>
                </li>
              ))}
            </ul>
            {/* The verticals with supply, from the category rows. */}
            {verticals.length ? (
              <nav className={styles.areas} aria-label="Áreas de serviço">
                {verticals.map((v) => (
                  <a key={v.id} href={`/procurar?categoria=${encodeURIComponent(v.slug)}`}>Tudo em {v.name}</a>
                ))}
              </nav>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className={`${styles.wrap} ${styles.section}`}>
        {parceiroRail.kind === 'saturday' ? (
          // Free on that day per resource_is_free (0014), read in
          // search(); hidden under four cards (plan §4.2 item 4).
          <HomeLineup title="Com datas livres neste sábado" seeAllHref={`/procurar?data=${saturday}`} hits={parceiroRail.cards} day={saturday} />
        ) : parceiroRail.kind === 'parceiros' ? (
          <HomeLineup title="Descubra parceiros" seeAllHref="/procurar" hits={parceiroRail.cards} />
        ) : (
          <EmptyState actions={[[{ href: '/procurar', label: 'Ver parceiros', primary: true }]]}>
            <p>
              Os primeiros parceiros estão a chegar. Veja quem já está na NGUEZA, ou deixe o seu
              email no fim da página para saber das novidades.
            </p>
          </EmptyState>
        )}
      </div>

      {/* How it works, along the time it takes (slice 89). The middle
          stretch is the widest because it is the wait, and its length is
          booking_hold_window's, which the expiry uses (§4.6). */}
      <section className={`${styles.wrap} ${styles.how}`} aria-labelledby="como-funciona">
        <h2 className={styles.howTitle} id="como-funciona">Como funciona</h2>
        {verified ? <p className={styles.howLede}>{verified} parceiros verificados por pessoas da NGUEZA.</p> : null}
        <ol className={styles.axis}>
          <li>
            <b className={styles.when}>Hoje</b>
            <p><strong>Procure e peça a reserva.</strong> Escolha o que precisa, a zona e o dia.</p>
          </li>
          <li>
            <b className={styles.when}>{answerHours ? `Até ${answerHours} horas` : 'A seguir'}</b>
            <p><strong>O parceiro responde.</strong> Só quando aceitar é que recebe o seu contacto.</p>
          </li>
          <li>
            <b className={styles.when}>Depois</b>
            <p><strong>Pague directamente ao parceiro.</strong> Ele diz-lhe o total e como pagar.</p>
          </li>
        </ol>
      </section>

      <section className={styles.pitch} aria-labelledby="parceiros">
        <div className={`${styles.wrap} ${styles.pitchIn}`}>
          <div className={styles.pitchSay}>
            <h2 className={styles.pitchTitle} id="parceiros">Tem um negócio? Registe-o na NGUEZA.</h2>
            <p className={styles.pitchText}>
              Registe o negócio, envie os documentos e fique visível assim que verificado. Sem
              comissão sobre as reservas.
            </p>
            <Button variant="onBand" href="/registar-negocio">Registar o meu negócio</Button>
          </div>
          <picture>
            <source media="(max-width: 859px)" type="image/avif" srcSet="/pessoas/cozinheiro-s.avif" />
            <source media="(max-width: 859px)" srcSet="/pessoas/cozinheiro-s.webp" />
            <img className={styles.pitchPic} src="/pessoas/cozinheiro.webp" width={560} height={844} alt="" loading="lazy" decoding="async" fetchPriority="low" />
          </picture>
        </div>
      </section>
    </main>
  )
}
