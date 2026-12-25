import { coverImageUrl } from '@/lib/media'
import type { DateStateKind } from '@/lib/date-state'
import type { SearchHit } from '@/lib/search'
import type { CardSpace } from '@/lib/search-copy'
import styles from './supplier-card.module.css'
import { formatRating } from '@/lib/booking-labels'
import { CategoryIcon } from './icons'
import { DateState } from './ui/DateState'
import { Price } from './ui/Price'

/**
 * The answer for one date on a card: what the database said
 * (resource_is_free, next_free_days), never something the page worked out.
 * As anon, RLS hides every booking, so a state computed in application
 * code would read «Livre» for every date.
 */
export interface CardDateState {
  state: DateStateKind
  /** YYYY-MM-DD, Africa/Luanda. */
  date: string
}

export interface SupplierCardProps {
  hit: SearchHit
  /** The first cards of a results page: one of them is its LCP. */
  priority?: boolean
  /** Optional slot (slice 76): «Livre a sáb., 2 jan» under the price, and
   *  the link then opens the profile on that day. The home page's Saturday
   *  rail fills it; V3 fills it on every dated result. */
  dateState?: CardDateState | null
  /** h2 in a results list (the default, as before v2); h3 inside a section
   *  that has its own h2, such as a rail. */
  headingLevel?: 2 | 3
  /** Optional (slice 78): a dated venue's spaces, each «Livre» or
   *  «Ocupado» as the database answered (lib/search-copy.ts cardSpaces),
   *  listed under the date state; `moreSpaces` counts the ones left out. */
  spaces?: CardSpace[]
  moreSpaces?: number
}

/**
 * SupplierCard v2 (slice 76, plan spec/ux/visitors.md §3.8, §4.2): used by
 * /procurar's results and the home page's rails, one definition of what a
 * parceiro card looks like. A 3:2 photo, the name, where and how many, the
 * categories it matched through, the price with its unit, and an optional
 * date state. Server component: no client JavaScript.
 *
 * Props stay backward compatible: `<SupplierCard hit priority />` renders
 * as before. A compact no-photo variant (V7) will be a new prop beside
 * these, not a change to them. Home rails never pass a card without a
 * photo (lib/home.ts asks search() for `withPhoto`).
 */
/** Category tags drawn on a card; the rest are counted («+3»). A
 *  parceiro listed in many categories would otherwise make its card, and
 *  every card in its rail (they share the tallest height), taller. */
export const CARD_TAGS = 2

export function SupplierCard({
  hit, priority = false, dateState = null, headingLevel = 2, spaces = [], moreSpaces = 0,
}: SupplierCardProps) {
  const photoUrl = coverImageUrl(hit.coverImageId, 'card')
  const Heading = headingLevel === 3 ? 'h3' : 'h2'
  const where = hit.capacity ? `${hit.locationName} · até ${hit.capacity} pessoas` : hit.locationName
  // A card that answers for a date opens the profile on that day: its
  // calendar on that month with the day picked, and the booking card
  // naming it (?mes=, ?data=), so the visitor never looks for it again
  // (plan §2.6). The profile asks the database again; this only carries
  // the choice.
  const tags = hit.categoryNames.slice(0, CARD_TAGS)
  const moreTags = hit.categoryNames.length - tags.length
  const href = dateState
    ? `/fornecedor/${hit.slug}?${new URLSearchParams({ mes: dateState.date.slice(0, 7), data: dateState.date })}`
    : `/fornecedor/${hit.slug}`

  return (
    <a className={styles.card} href={href}>
      <div className={styles.thumb}>
        {photoUrl ? (
          // The first cards are above the fold and one of them is the page's
          // LCP: lazy-loading them held the request back until layout.
          // eslint-disable-next-line @next/next/no-img-element -- a signed imgproxy URL, not a static local asset next/image can optimise
          <img className={styles.thumbImg} src={photoUrl} alt=""
               width={640} height={427}
               loading={priority ? 'eager' : 'lazy'}
               fetchPriority={priority ? 'high' : undefined}
               decoding="async" />
        ) : (
          // No photo yet: the category's own drawing, not a stock photo that
          // would pretend to be this venue (slice 43). V7 replaces this tile
          // with a compact card.
          <span className={styles.thumbArt} aria-hidden="true">
            <CategoryIcon slug={hit.categorySlug} icon={hit.categoryIcon} size={46} />
            <span className={styles.thumbArtLabel}>{hit.categoryName}</span>
          </span>
        )}
        {/* Every search result is verification_status = 'verified'; the
            badge also needs every required paper accepted (0068), so a
            listed parceiro whose papers lapsed shows none. */}
        {hit.isDemo
          ? <span className={`${styles.pillTopLeft} ${styles.pillDemo}`}>Exemplo</span>
          : hit.verifiedBadge ? <span className={styles.pillTopLeft}>✓ Verificado</span> : null}
        {hit.reviewCount > 0 ? (
          <span className={styles.pillBottomRight}>★ {formatRating(hit.ratingAverage ?? 0)} ({hit.reviewCount})</span>
        ) : null}
      </div>
      <div className={styles.body}>
        <Heading className={styles.name}>{hit.name}</Heading>
        <p className={styles.meta}>{where}</p>
        <ul className={styles.tags} aria-label="Categorias">
          {tags.map((name) => (
            <li className={styles.tag} key={name} title={name}>{name}</li>
          ))}
          {moreTags > 0 ? (
            <li className={`${styles.tag} ${styles.tagMore}`} aria-label={moreTags === 1 ? 'e mais 1 categoria' : `e mais ${moreTags} categorias`}>
              +{moreTags}
            </li>
          ) : null}
        </ul>
        {/* What a card's price is per (slice 42): "180 000 Kz" alone hid
            whether that was the whole event or each guest. One format for
            every price since slice 74: app/ui/Price.tsx. */}
        <p className={styles.price}>
          <Price price={hit.price} unit={hit.priceUnitLabel} />
        </p>
        {dateState ? (
          <p className={styles.date}>
            <DateState state={dateState.state} date={dateState.date} compact />
          </p>
        ) : null}
        {/* Two salões are two calendars (plan §4.3): each space with its
            capacity and the database's answer for the same day. */}
        {dateState && spaces.length > 0 ? (
          <ul className={styles.spaces} aria-label="Espaços">
            {spaces.map((sp) => (
              <li className={styles.space} key={sp.id}>
                <span className={styles.spaceName}>
                  {sp.name}{sp.capacity ? <span className={styles.spaceCap}> · até {sp.capacity}</span> : null}
                </span>
                <DateState state={sp.state} date={dateState.date} compact bare />
              </li>
            ))}
            {moreSpaces > 0 ? (
              <li className={styles.spaceMore}>{moreSpaces === 1 ? 'e mais 1 espaço' : `e mais ${moreSpaces} espaços`}</li>
            ) : null}
          </ul>
        ) : null}
      </div>
    </a>
  )
}
