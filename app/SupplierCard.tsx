import { coverImageUrl } from '@/lib/media'
import { photoGround } from '@/lib/photo-colour'
import type { DateStateKind } from '@/lib/date-state'
import type { SearchHit } from '@/lib/search'
import type { CardSpace } from '@/lib/search-copy'
import styles from './supplier-card.module.css'
import { formatRating } from '@/lib/booking-labels'
import { CategoryIcon, Icon } from './icons'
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
  /** The number of people the search asked for, if any. */
  partySize?: number
  /** h2 in a results list (the default, as before v2); h3 inside a section
   *  that has its own h2, such as a rail. */
  headingLevel?: 2 | 3
  /** Optional (slice 78): a dated venue's spaces, each «Livre» or
   *  «Ocupado» as the database answered (lib/search-copy.ts cardSpaces),
   *  listed under the date state; `moreSpaces` counts the ones left out. */
  spaces?: CardSpace[]
  moreSpaces?: number
  /** What a card without a drawable photo looks like (slice 79, V7):
   *  'tile', the default and v2's output, keeps the category drawing in
   *  the 3:2 frame; 'compact' draws a short row instead (a 72 px square
   *  with the category icon, the name and the facts, at most 120 px tall
   *  at 390 px), so a parceiro with no photo does not take a photo's
   *  space to show a drawing. A card with a photo is the same either way. */
  noPhoto?: 'tile' | 'compact'
  /** The first result of /procurar (slice 91), drawn across two columns from
   *  980 px: it asks for the larger picture there and only there, so a phone
   *  still downloads the card's. */
  large?: boolean
}

/**
 * SupplierCard v2 (slice 76, plan spec/ux/visitors.md §3.8, §4.2): used by
 * /procurar's results and the home page's rails, one definition of what a
 * parceiro card looks like. A 3:2 photo, the name, where and how many, the
 * categories it matched through, the price with its unit, and an optional
 * date state. Server component: no client JavaScript.
 *
 * Props stay backward compatible: `<SupplierCard hit priority />` renders
 * as before. The compact no-photo variant (V7, slice 79) is the opt-in
 * `noPhoto="compact"`. Home rails never pass a card without a photo
 * (lib/home.ts asks search() for `withPhoto`).
 *
 * While the photo loads its frame shows the cover's own dominant colour
 * (0076, read in the parceiro's browser at upload), or the pale blue
 * ground for photos from before.
 */
/** Category tags drawn on a card; the rest are counted («+3»). A
 *  parceiro listed in many categories would otherwise make its card, and
 *  every card in its rail (they share the tallest height), taller. */
export const CARD_TAGS = 2

export function SupplierCard({
  hit, priority = false, dateState = null, headingLevel = 2, spaces = [], moreSpaces = 0,
  noPhoto = 'tile', partySize, large = false,
}: SupplierCardProps) {
  const photoUrl = coverImageUrl(hit.coverImageId, 'card')
  const Heading = headingLevel === 3 ? 'h3' : 'h2'
  const place = hit.capacity ? `${hit.locationName} · até ${hit.capacity} pessoas` : hit.locationName
  // The rating sits in the location line (slice 80), as the compact card
  // always had it: nothing is drawn over the photo.
  const where = hit.reviewCount > 0 ? `${place} · ★ ${formatRating(hit.ratingAverage ?? 0)} (${hit.reviewCount})` : place
  // A card that answers for a date opens the profile on that day: its
  // calendar on that month with the day picked, and the booking card
  // naming it (?mes=, ?data=), so the visitor never looks for it again
  // (plan §2.6). The profile asks the database again; this only carries
  // the choice.
  const tags = hit.categoryNames.slice(0, CARD_TAGS)
  const moreTags = hit.categoryNames.length - tags.length
  // …and the number of people searched for, which the request form then
  // starts with (slice 86).
  const carried = new URLSearchParams({
    ...(dateState ? { mes: dateState.date.slice(0, 7), data: dateState.date } : {}),
    ...(partySize ? { pessoas: String(partySize) } : {}),
  }).toString()
  const href = carried ? `/fornecedor/${hit.slug}?${carried}` : `/fornecedor/${hit.slug}`

  if (!photoUrl && noPhoto === 'compact') {
    return <CompactCard hit={hit} href={href} where={where} dateState={dateState} Heading={Heading}
                        spaces={spaces} moreSpaces={moreSpaces} />
  }

  const largeUrl = large ? coverImageUrl(hit.coverImageId, 'hero') : null
  // The first cards are above the fold and one of them is the page's
  // LCP: lazy-loading them held the request back until layout.
  // eslint-disable-next-line @next/next/no-img-element -- a signed imgproxy URL, not a static local asset next/image can optimise
  const photo = photoUrl ? <img className={styles.thumbImg} src={photoUrl} alt=""
                                width={640} height={427}
                                loading={priority ? 'eager' : 'lazy'}
                                fetchPriority={priority ? 'high' : undefined}
                                decoding="async" /> : null

  return (
    <a className={styles.card} href={href}>
      <div className={styles.thumb} style={photoGround(hit.coverColour)}>
        {photo ? (
          largeUrl ? <picture><source media="(min-width: 980px)" srcSet={largeUrl} />{photo}</picture> : photo
        ) : (
          // No photo yet: the category's own drawing, not a stock photo that
          // would pretend to be this venue (slice 43). noPhoto="compact"
          // draws a short row instead (slice 79).
          <span className={styles.thumbArt} aria-hidden="true">
            <CategoryIcon slug={hit.categorySlug} icon={hit.categoryIcon} size={46} />
            <span className={styles.thumbArtLabel}>{hit.categoryName}</span>
          </span>
        )}
      </div>
      <div className={styles.body}>
        <div className={styles.head}>
          <Heading className={styles.name}>{hit.name}</Heading>
          <Badge hit={hit} />
        </div>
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
        {dateState ? <SpaceList spaces={spaces} more={moreSpaces} date={dateState.date} /> : null}
      </div>
    </a>
  )
}

/**
 * The no-photo card (slice 79, plan §3.5): a 72 px square on the pale
 * blue ground with the category's icon, then the name, where and how
 * many, the rating, the price with its unit and the date state. No
 * category tags: the square already says what kind of parceiro it is,
 * and dropping them keeps the row at most 120 px tall at 390 px. No
 * stock photo and no empty frame pretending one is on its way.
 */
function CompactCard({ hit, href, where, dateState, Heading, spaces, moreSpaces }: {
  hit: SearchHit
  href: string
  where: string
  dateState: CardDateState | null
  Heading: 'h2' | 'h3'
  spaces: CardSpace[]
  moreSpaces: number
}) {
  return (
    <a className={`${styles.card} ${styles.compact}`} href={href}>
      <span className={styles.compactArt} aria-hidden="true">
        <CategoryIcon slug={hit.categorySlug} icon={hit.categoryIcon} size={32} />
      </span>
      <div className={styles.compactBody}>
        <div className={styles.head}>
          {/* One line, so the row stays within 120 px; the whole name is the
              title (and what a screen reader reads), and the profile's h1. */}
          <Heading className={styles.compactName} title={hit.name}>{hit.name}</Heading>
          <Badge hit={hit} />
        </div>
        <p className={`${styles.meta} ${styles.compactLine}`}>{where}</p>
        <p className={styles.compactPrice}>
          <Price price={hit.price} unit={hit.priceUnitLabel} compact />
        </p>
        {dateState ? (
          <p className={styles.date}>
            <DateState state={dateState.state} date={dateState.date} compact />
          </p>
        ) : null}
        {/* A dated venue with two or more spaces answers for each even
            without a photo (slice 78): the truth before the 120 px row. */}
        {dateState ? <SpaceList spaces={spaces} more={moreSpaces} date={dateState.date} /> : null}
      </div>
    </a>
  )
}

/**
 * «Verificado» or «Exemplo» next to the name, in both card variants
 * (slice 80): off the photo, so the photo is only the photo. Every search
 * result is verification_status = 'verified'; the badge also needs every
 * required paper accepted (0068), so a listed parceiro whose papers lapsed
 * shows none.
 */
export function Badge({ hit }: { hit: SearchHit }) {
  if (hit.isDemo) return <span className={`${styles.mark} ${styles.pillDemo}`}>Exemplo</span>
  if (!hit.verifiedBadge) return null
  return <span className={styles.mark}><Icon name="check" size={14} />Verificado</span>
}

/** A dated venue's spaces, each «Livre» or «Ocupado» as the database
 *  answered for `date` (slice 78); nothing when there is none to list. */
function SpaceList({ spaces, more, date }: { spaces: CardSpace[]; more: number; date: string }) {
  if (spaces.length === 0) return null
  return (
    <ul className={styles.spaces} aria-label="Espaços">
      {spaces.map((sp) => (
        <li className={styles.space} key={sp.id}>
          <span className={styles.spaceName}>
            {sp.name}{sp.capacity ? <span className={styles.spaceCap}> · até {sp.capacity}</span> : null}
          </span>
          <DateState state={sp.state} date={date} compact bare />
        </li>
      ))}
      {more > 0 ? (
        <li className={styles.spaceMore}>{more === 1 ? 'e mais 1 espaço' : `e mais ${more} espaços`}</li>
      ) : null}
    </ul>
  )
}
