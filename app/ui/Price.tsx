import { priceParts, priceText, type Price as PriceValue } from '@/lib/money'
import styles from './price.module.css'

/**
 * A price, always with its unit (slice 74, plan spec/ux/visitors.md §3.8):
 * «a partir de 450 000 Kz / evento · mín. 50». One formatter for every
 * screen, from bigint cêntimos through lib/money.ts; the unit label is the
 * `price_units` row's, passed in by the query that read the service.
 * Tabular figures, so prices in a list line up. Server component.
 */
export function Price({
  price, unit, minimum, className,
}: { price: PriceValue | null | undefined; unit?: string | null; minimum?: number | null; className?: string }) {
  const parts = priceParts(price, { unit, minimum })
  if (parts.onRequest) return <span className={`${styles.price} ${styles.quiet} ${className ?? ''}`}>{parts.amount}</span>
  return (
    <span className={`${styles.price} ${className ?? ''}`} title={priceText(parts)}>
      {parts.prefix ? <span className={styles.meta}>{parts.prefix} </span> : null}
      <strong className={styles.amount}>{parts.amount}</strong>
      {parts.unit ? <span className={styles.meta}> {parts.unit}</span> : null}
      {parts.minimum ? <span className={styles.meta}> · {parts.minimum}</span> : null}
    </span>
  )
}
