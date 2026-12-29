import type { CSSProperties } from 'react'

/**
 * A photograph's dominant colour (slice 79, plan §3.5, migration 0076).
 *
 * Pure and browser-safe, on CI's `pure=` list: PhotoUpload (a client
 * component, the painel photo route only) calls dominantColour() on the
 * canvas it already draws every upload through; the server validates
 * with photoColour() before it stores the value and again before a page
 * paints it. No pixel ever reaches the application server.
 */

/** The only shape media.dominant_colour accepts (0076's check). */
export const HEX_COLOUR = /^#[0-9a-f]{6}$/

/** A stored or submitted colour, or null for anything else. The value
 *  lands in a `style` attribute, so this is the gate, not a nicety. */
export function photoColour(value: unknown): string | null {
  return typeof value === 'string' && HEX_COLOUR.test(value) ? value : null
}

/**
 * The most common colour of an RGBA pixel buffer (a canvas's
 * ImageData.data), as #rrggbb: pixels are counted in 512 bins (3 bits a
 * channel) and the fullest bin's average is returned. An average of the
 * whole photo would be the muddy brown of every photo; the fullest bin is
 * the wall, the sky, the tablecloth, what the eye sees first. Pixels
 * under half opacity are skipped. Ties go to the bin filled first, so the
 * answer is deterministic. Null for an empty or fully transparent buffer.
 */
export function dominantColour(px: ArrayLike<number>): string | null {
  // Per bin: red, green and blue sums, then the pixel count.
  const bins = new Uint32Array(512 * 4)
  let best = -1
  let most = 0
  for (let i = 0; i + 3 < px.length; i += 4) {
    if (px[i + 3]! < 128) continue
    const rgb = [px[i]!, px[i + 1]!, px[i + 2]!]
    const k = (((rgb[0]! >> 5) << 6) | ((rgb[1]! >> 5) << 3) | (rgb[2]! >> 5)) * 4
    for (let c = 0; c < 3; c++) bins[k + c] = bins[k + c]! + rgb[c]!
    const n = (bins[k + 3] = bins[k + 3]! + 1)
    if (n > most) [best, most] = [k, n]
  }
  if (best < 0) return null
  let hex = '#'
  for (let c = 0; c < 3; c++) hex += Math.round(bins[best + c]! / most).toString(16).padStart(2, '0')
  return hex
}

/**
 * The style a photograph's frame carries: its colour as --foto-cor, which
 * the CSS modules paint behind the image (`var(--foto-cor,
 * var(--cor-fundo-suave))`). Undefined, so no attribute at all, without a
 * valid colour: the module's fallback ground shows, as before 0076. The
 * one inline style a visitor page may carry (scripts/check-design-tokens.mjs).
 */
export function photoGround(colour: string | null | undefined): CSSProperties | undefined {
  const c = photoColour(colour)
  return c ? ({ '--foto-cor': c } as CSSProperties) : undefined
}
