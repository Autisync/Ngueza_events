/* ---------------------------------------------------------------------
   The NGUEZA logo (slice 90).

   The N is one shape used twice: the rounded leaf a chosen day wears on the
   home page, and the same leaf turned half a circle. One is whoever needs
   something, the other whoever does it. The letters after it are the title
   face (Sofia Sans Condensed, OFL), drawn as outlines so the logo never
   waits for a font.

   The whole name is a file in public/marca/, not inline: its outlines were
   in every page four times (header, footer, and the payload of each), which
   pushed the document past its first 14 KB and cost the first paint a round
   trip. Neither piece has a CSS file, because the dashboards draw the logo
   too and a shared one made every visitor load the dashboards' rules.
   --------------------------------------------------------------------- */

/** The two halves on a 640 square: the symbol alone, and the app icons. */
export const SYMBOL = {
  size: 640,
  first: 'M0 640V168C0 75 75 0 168 0H206L320 174V466L206 291V640Z',
  second: 'M640 0V472C640 565 565 640 472 640H434L320 466V174L434 349V0Z',
}

/** The files' own proportions (their viewBox). */
const RATIO = 3000 / 675

/** The whole name. In a link the link carries the accessible name, so `alt`
 *  stays empty; where the logo stands alone, name it. `onDark` for the footer and the dashboards. */
export function Logo({ height = 20, onDark = false, alt = '' }: { height?: number; onDark?: boolean; alt?: string }) {
  return (
    <img src={onDark ? '/marca/ngueza-logo-fundo-escuro.svg' : '/marca/ngueza-logo.svg'} alt={alt} loading={onDark ? 'lazy' : undefined}
         width={Math.round(height * RATIO)} height={height} />
  )
}

/** The symbol alone, where the name is written beside it or there is no room. */
export function LogoSymbol({ size = 20, onDark = false }: { size?: number; onDark?: boolean }) {
  return (
    <svg aria-hidden="true"
         viewBox={`0 0 ${SYMBOL.size} ${SYMBOL.size}`} width={size} height={size}>
      <path fill={onDark ? 'var(--cor-texto-inv)' : 'var(--cor-accao)'} d={SYMBOL.first} />
      <path fill={onDark ? 'var(--cor-selecao)' : 'var(--cor-dia)'} d={SYMBOL.second} />
    </svg>
  )
}
