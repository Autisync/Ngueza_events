import { coverImageUrl } from '@/lib/media'
import { photoGround } from '@/lib/photo-colour'
import type { SearchHit } from '@/lib/search'
import { Badge } from './SupplierCard'
import { DateState } from './ui/DateState'
import { Price } from './ui/Price'
import styles from './lineup.module.css'

/** One parceiro drawn large and at most this many in the list beside it. */
export const LINEUP_ROWS = 4

/**
 * The home page's parceiros (slice 89): the first with its photo large,
 * the rest as a line-up, name first, each with its price and, when the
 * page asked for a day, the database's answer for that day. The same facts
 * as SupplierCard, and the same parts (Price, DateState, Badge); only the
 * arrangement differs, so a visitor compares five at a glance.
 *
 * `day` is set only when `hits` came from freeVenuesOn(day): every one of
 * them is free then, per resource_is_free. Never pass it otherwise.
 */
export function HomeLineup({ title, seeAllHref, hits, day = null }: {
  title: string; seeAllHref: string; hits: SearchHit[]; day?: string | null
}) {
  const [lead, ...rest] = hits
  if (!lead) return null
  const href = (hit: SearchHit) =>
    day ? `/fornecedor/${hit.slug}?mes=${day.slice(0, 7)}&data=${day}` : `/fornecedor/${hit.slug}`
  return (
    <section className={styles.lineup}>
      <div className={styles.head}>
        <h2 className={styles.title}>{title}</h2>
        <a className={styles.all} href={seeAllHref}>Ver todos</a>
      </div>
      <ul className={styles.list}>
        {[lead, ...rest.slice(0, LINEUP_ROWS)].map((hit, i) => (
          <li className={i === 0 ? styles.lead : styles.item} key={hit.id}>
            <a className={styles.row} href={href(hit)}>
              <span className={styles.photo} style={photoGround(hit.coverColour)}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a signed media URL */}
                <img src={coverImageUrl(hit.coverImageId, 'card') ?? undefined} alt="" width={640} height={427} loading="lazy" decoding="async" />
              </span>
              <div className={styles.facts}>
                <div className={styles.nameLine}>
                  <h3 className={styles.name}>{hit.name}</h3>
                  <Badge hit={hit} />
                </div>
                <p className={styles.what}>
                  {hit.categoryName} em {hit.locationName}{hit.capacity ? `, até ${hit.capacity} pessoas` : ''}
                </p>
                <p className={styles.end}>
                  <Price price={hit.price} unit={hit.priceUnitLabel} compact />
                  {day ? <DateState state="free" date={day} compact={i > 0} /> : null}
                </p>
              </div>
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}
