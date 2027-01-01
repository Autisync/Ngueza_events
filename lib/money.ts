/**
 * Money in NGUEZA is always an integer number of cêntimos, never a float.
 *
 * 0.1 + 0.2 !== 0.3, and a marketplace that gets a Kwanza wrong on a
 * 2.000.000 Kz venue booking loses the supplier, not the cêntimo. Every
 * amount crossing the database boundary is a bigint of minor units.
 */

export const CURRENCY = 'AOA' as const
const MINOR_UNITS_PER_MAJOR = 100n

export type Minor = bigint

/** `parseMajor('2.000.000,50')` → 200000050n. Accepts pt-AO formatting. */
export function parseMajor(input: string): Minor {
  const cleaned = input.trim().replace(/\s| /g, '').replace(/\./g, '').replace(',', '.')
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new Error(`not a valid amount: ${input}`)
  }
  const negative = cleaned.startsWith('-')
  const [whole = '0', frac = ''] = cleaned.replace('-', '').split('.')
  const minor = BigInt(whole) * MINOR_UNITS_PER_MAJOR + BigInt(frac.padEnd(2, '0'))
  return negative ? -minor : minor
}

/** `majorInput(180000000n)` → '1.800.000'; `majorInput(18000050n)` →
 *  '180.000,50'. The pt-AO form people type into an amount field, and
 *  exactly what parseMajor reads back — for prefilling inputs. */
export function majorInput(minor: Minor): string {
  const whole = (minor / MINOR_UNITS_PER_MAJOR).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const frac = minor % MINOR_UNITS_PER_MAJOR
  return frac === 0n ? whole : `${whole},${frac.toString().padStart(2, '0')}`
}

/** `formatMinor(200000050n)` → '2 000 000,50 Kz' */
export function formatMinor(minor: Minor, opts: { compact?: boolean } = {}): string {
  const negative = minor < 0n
  const abs = negative ? -minor : minor
  const whole = abs / MINOR_UNITS_PER_MAJOR
  const frac = abs % MINOR_UNITS_PER_MAJOR

  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  const body = opts.compact && frac === 0n
    ? grouped
    : `${grouped},${frac.toString().padStart(2, '0')}`

  return `${negative ? '-' : ''}${body} Kz`
}

/**
 * A large amount short enough for a narrow place: «26,5 milhões Kz»,
 * «1 milhão Kz», «1,2 mil milhões Kz». Cut, never rounded up, so it is never
 * more than the truth; print the exact figure near it. Below a million, the
 * exact amount.
 */
export function formatMinorShort(minor: Minor): string {
  const million = 1_000_000n * MINOR_UNITS_PER_MAJOR
  if (minor < million) return formatMinor(minor, { compact: true })
  const big = minor >= 1000n * million
  const unit = big ? 1000n * million : million
  const tenths = (minor * 10n) / unit
  const figure = `${tenths / 10n}${tenths % 10n === 0n ? '' : `,${tenths % 10n}`}`
  return `${figure} ${big ? 'mil milhões' : tenths < 20n ? 'milhão' : 'milhões'} Kz`
}

/** `sumMinor([150000n, null, 2500n])` → 152500n. Nulls count as nothing:
 *  a line with no amount yet does not make the total unknown. */
export function sumMinor(amounts: Iterable<Minor | null | undefined>): Minor {
  let total = 0n
  for (const a of amounts) total += a ?? 0n
  return total
}

/** A unit price times a whole quantity: `multiplyMinor(450000n, 3)` →
 *  1350000n. Line totals and per-person prices are exactly where a
 *  `Number(price) * qty` slips in, so the quantity must be a safe,
 *  non-negative integer and the arithmetic stays in bigint. */
export function multiplyMinor(unit: Minor, quantity: number | bigint): Minor {
  if (typeof quantity === 'number' && !Number.isSafeInteger(quantity)) {
    throw new Error(`quantity must be a whole number, got ${quantity}`)
  }
  const q = BigInt(quantity)
  if (q < 0n) throw new Error(`quantity must not be negative, got ${quantity}`)
  return unit * q
}

/**
 * The price spectrum from `services.price_mode`. Many suppliers here price
 * by negotiation; forcing one public number produces either a refusal to
 * list or a defensive anchor, so all four shapes are first-class.
 */
export type Price =
  | { mode: 'exact'; minor: Minor }
  | { mode: 'from'; minor: Minor }
  | { mode: 'range'; minor: Minor; maxMinor: Minor }
  | { mode: 'on_request' }

export function formatPrice(price: Price): string {
  switch (price.mode) {
    case 'exact':
      return formatMinor(price.minor, { compact: true })
    case 'from':
      return `desde ${formatMinor(price.minor, { compact: true })}`
    case 'range':
      return `${formatMinor(price.minor, { compact: true })} – ${formatMinor(price.maxMinor, { compact: true })}`
    case 'on_request':
      return 'Sob consulta'
  }
}

/** Suppliers who publish concrete prices rank above those who do not. */
export function priceTransparencyScore(price: Price): number {
  switch (price.mode) {
    case 'exact': return 3
    case 'range': return 2
    case 'from': return 1
    case 'on_request': return 0
  }
}

/** A price in the pieces `Price` (app/ui/Price.tsx) sets apart: «a partir
 *  de» · «450 000 Kz» · «/ evento» · «mín. 50». */
export interface PriceParts {
  prefix: string | null
  amount: string
  unit: string | null
  minimum: string | null
  onRequest: boolean
}

/**
 * The one price format for every visitor screen (slice 74, plan §3.8):
 * whole Kwanzas without «,00», always with the unit label from the
 * `price_units` row, and the minimum when there is one. A price asked on
 * request says so and carries no unit: «Sob consulta / evento» means
 * nothing.
 */
export function priceParts(
  price: Price | null | undefined,
  opts: { unit?: string | null; minimum?: number | null } = {},
): PriceParts {
  if (!price || price.mode === 'on_request') {
    return { prefix: null, amount: 'Sob consulta', unit: null, minimum: null, onRequest: true }
  }
  const amount = price.mode === 'range'
    ? `${formatMinor(price.minor, { compact: true })} – ${formatMinor(price.maxMinor, { compact: true })}`
    : formatMinor(price.minor, { compact: true })
  return {
    prefix: price.mode === 'from' ? 'a partir de' : null,
    amount,
    unit: opts.unit ? `/ ${opts.unit}` : null,
    minimum: opts.minimum && opts.minimum > 1 ? `mín. ${opts.minimum}` : null,
    onRequest: false,
  }
}

/** The same price as one line of text, for a title or an aria-label. */
export function priceText(parts: PriceParts): string {
  return [
    [parts.prefix, parts.amount, parts.unit].filter(Boolean).join(' '),
    parts.minimum,
  ].filter(Boolean).join(' · ')
}
