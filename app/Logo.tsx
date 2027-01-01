import styles from './site.module.css'

/* ---------------------------------------------------------------------
   The NGUEZA logo (slice 90).

   The N is one shape used twice: the rounded leaf a chosen day wears on the
   home page, and the same leaf turned half a circle. One is whoever needs
   something, the other whoever does it. The letters after it are the title
   face (Sofia Sans Condensed, OFL), drawn as outlines so the logo never
   waits for a font. Files for print and for other apps: public/marca/.

   Inline SVG in server components: HTML bytes, no route JavaScript.
   --------------------------------------------------------------------- */

/** The two halves on a 640 square: the symbol alone, and the app icons. */
export const SYMBOL = {
  size: 640,
  first: 'M0 640V168C0 75 75 0 168 0H206L320 174V466L206 291V640Z',
  second: 'M640 0V472C640 565 565 640 472 640H434L320 466V174L434 349V0Z',
}

const WORDMARK = {
  width: 3000,
  height: 675,
  first: 'M0 655V118C0 53 53 0 118 0H158L235 178V477L158 298V655Z',
  second: 'M470 0V537C470 602 417 655 352 655H312L235 477V178L312 357V0Z',
  letters: 'M723 663Q633 663 580 605Q528 548 528 435V228Q528 112 586 52Q645 -8 753 -8Q828 -8 878 19Q929 46 953 95Q977 144 971 209Q970 221 960 221H851Q840 221 841 208Q844 161 823 135Q802 108 755 108Q706 108 682 137Q659 166 659 230V427Q659 490 681 519Q703 547 753 547Q799 547 822 519Q846 492 846 439V404H760Q749 404 749 392V322Q749 310 760 310H962Q973 310 973 322V500Q973 545 974 580Q976 615 980 642Q983 655 970 655H884Q875 655 873 644Q870 633 868 616Q867 599 866 580H865Q852 605 833 623Q814 642 787 653Q760 663 723 663ZM1306 663Q1197 663 1142 605Q1086 546 1086 427V12Q1086 0 1098 0H1206Q1217 0 1217 12V423Q1217 488 1238 517Q1260 547 1306 547Q1353 547 1374 518Q1396 489 1396 423V12Q1396 0 1406 0H1515Q1526 0 1526 12V427Q1526 545 1470 604Q1415 663 1306 663ZM1649 655Q1638 655 1638 643V12Q1638 0 1649 0H1979Q1990 0 1990 12V104Q1990 116 1979 116H1769V269H1960Q1971 269 1971 281V367Q1971 379 1960 379H1769V539H1979Q1990 539 1990 551V643Q1990 655 1979 655H1649ZM2063 655Q2052 655 2052 644V638Q2052 630 2056 623L2250 221Q2263 194 2276 167Q2290 140 2303 117V115Q2281 116 2257 116Q2233 116 2210 116H2086Q2075 116 2075 104V12Q2075 0 2086 0H2473Q2484 0 2484 11V17Q2484 20 2483 24Q2482 28 2480 32L2283 437Q2270 463 2256 489Q2242 515 2229 539V540Q2253 539 2276 539Q2300 539 2324 539H2454Q2464 539 2464 551V643Q2464 655 2454 655H2063ZM2508 655Q2495 655 2500 642L2665 9Q2667 0 2677 0H2818Q2828 0 2831 9L2997 642Q3000 655 2988 655H2868Q2859 655 2856 646L2774 256Q2766 222 2760 188Q2754 154 2748 121H2746Q2740 154 2734 188Q2727 222 2721 256L2637 645Q2636 655 2625 655H2508ZM2644 523 2664 417H2827L2849 523H2644Z',
}

/** The whole name. Decorative: the link around it carries the accessible
 *  name. `onDark` for the footer and the sign-in side. */
export function Logo({ height = 20, onDark = false }: { height?: number; onDark?: boolean }) {
  return (
    <svg className={onDark ? styles.logoOnDark : styles.logo} aria-hidden="true"
         viewBox={`0 -10 ${WORDMARK.width} ${WORDMARK.height}`}
         width={Math.round((height * WORDMARK.width) / WORDMARK.height)} height={height}>
      <path className={styles.logoFirst} d={WORDMARK.first} />
      <path className={styles.logoSecond} d={WORDMARK.second} />
      <path className={styles.logoLetters} d={WORDMARK.letters} />
    </svg>
  )
}

/** The symbol alone, where the name is written beside it or there is no room. */
export function LogoSymbol({ size = 20, onDark = false }: { size?: number; onDark?: boolean }) {
  return (
    <svg className={onDark ? styles.logoOnDark : styles.logo} aria-hidden="true"
         viewBox={`0 0 ${SYMBOL.size} ${SYMBOL.size}`} width={size} height={size}>
      <path className={styles.logoFirst} d={SYMBOL.first} />
      <path className={styles.logoSecond} d={SYMBOL.second} />
    </svg>
  )
}
