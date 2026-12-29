/**
 * Every exception the browser suite allows (slice 73, decision 11).
 *
 * Nothing is skipped silently: an axe violation or an under-44 px control
 * the suite tolerates is listed here with the route it applies to, why it
 * is not fixed yet, and the stage of the UX plan (or the issue) that fixes
 * it. The PR that adds an entry lists it for review; the slice that fixes
 * the cause deletes the entry, and the suite then holds the line.
 *
 * `route` matches the path the test visits (a string is an exact path, a
 * RegExp anything it matches). `selector` is a CSS selector; a finding
 * counts as allowed when its element matches it or sits inside it.
 */
export interface SuiteException {
  check: 'axe' | 'target-size'
  route: string | RegExp
  /** axe only: the rule id, e.g. 'color-contrast'. */
  rule?: string
  selector: string
  reason: string
  /** The UX-plan stage (ux-visitors.md §5, ux-signed-in.md) or issue that removes it. */
  fixedBy: string
}

export const EXCEPTIONS: SuiteException[] = [
  {
    check: 'target-size',
    route: /^\/fornecedor\/[^/]+$/,
    selector: 'a[class*="seal"]',
    reason: 'The «Parceiro verificado ⓘ» pill is a 33 px link to its explanation. Growing one pill to 44 px '
      + 'makes it read as a button beside the other seals; the trust block is redrawn as a whole.',
    fixedBy: 'V4 (ux-visitors.md §4.5, trust block)',
  },
]

const routeMatches = (route: string | RegExp, path: string) =>
  typeof route === 'string' ? route === path : route.test(path)

export function exceptionsFor(check: SuiteException['check'], path: string, rule?: string): SuiteException[] {
  return EXCEPTIONS.filter((e) => e.check === check && routeMatches(e.route, path) && (rule === undefined || e.rule === rule))
}
