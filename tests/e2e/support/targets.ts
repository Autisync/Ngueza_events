/**
 * The 44 × 44 px check (slice 73, decision 6; ux-visitors.md principle 7).
 *
 * `smallTargets` runs inside the page (page.evaluate serialises it), so it
 * must not close over anything outside its own body.
 *
 * What counts:
 *   - every visible link, button, input, select, textarea and summary, and
 *     anything given a button, link, tab, checkbox or radio role;
 *   - the target is what a finger can hit: a control inside a <label>, or
 *     named by one, is measured together with its label, because tapping
 *     the label works the control;
 *   - links in running text are exempt, as WCAG 2.5.8 allows: an inline
 *     link inside a block of text (a paragraph, list item, definition,
 *     table cell, quote, or the sentence a checkbox accepts in its
 *     <label>) that has words of its own. Found by the
 *     containing block, never by a list of selectors: a footer list item
 *     holding only its link is not running text and is measured.
 *   - invisible things are not targets: display none, visibility hidden,
 *     zero size, a closed <details>, inert or aria-hidden subtrees, and
 *     visually hidden skip links (1 px until focused).
 *
 * Elements matching an `allowed` selector (tests/e2e/exceptions.ts) are
 * reported separately, so an exception is visible in the output and never
 * silent.
 */
export interface SmallTarget {
  what: string
  width: number
  height: number
  allowedBy?: string
}

export function smallTargets(args: { min: number; allowed: string[] }): SmallTarget[] {
  const { min, allowed } = args
  const SELECTOR = [
    'a[href]', 'button', 'input:not([type="hidden"])', 'select', 'textarea', 'summary',
    '[role="button"]', '[role="link"]', '[role="tab"]', '[role="checkbox"]', '[role="radio"]',
  ].join(',')

  const describe = (el: Element): string => {
    const tag = el.tagName.toLowerCase()
    const id = el.id ? `#${el.id}` : ''
    const cls = typeof el.className === 'string' && el.className.trim()
      ? `.${el.className.trim().split(/\s+/)[0]}` : ''
    const label = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('name')
      || el.getAttribute('href') || '').trim().replace(/\s+/g, ' ').slice(0, 40)
    return `${tag}${id}${cls}${label ? ` «${label}»` : ''}`
  }

  const inRunningText = (el: Element): boolean => {
    if (el.tagName !== 'A') return false
    if (getComputedStyle(el).display !== 'inline') return false
    const p = el.closest('p, li, dd, td, blockquote, figcaption, label')
    if (!p) return false
    const own = (el.textContent || '').trim().length
    const all = (p.textContent || '').replace(/\s+/g, ' ').trim().length
    return all - own >= 3
  }

  const labelOf = (el: Element): HTMLLabelElement | null => {
    const wrapping = el.closest('label')
    if (wrapping) return wrapping
    if (el.id) return document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
    return null
  }

  const out: SmallTarget[] = []
  for (const el of Array.from(document.querySelectorAll(SELECTOR))) {
    if (el.closest('[inert], [aria-hidden="true"]')) continue
    // Inside a closed <details> Chromium keeps a layout box but skips
    // painting (content-visibility: hidden on ::details-content).
    if (!el.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })) continue
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    if (r.width <= 1 && r.height <= 1) continue
    if (r.bottom <= 0 || r.right <= 0) continue
    if (inRunningText(el)) continue

    let left = r.left, top = r.top, right = r.right, bottom = r.bottom
    const label = el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' ? labelOf(el) : null
    if (label) {
      const lr = label.getBoundingClientRect()
      if (lr.width > 0 && lr.height > 0) {
        left = Math.min(left, lr.left); top = Math.min(top, lr.top)
        right = Math.max(right, lr.right); bottom = Math.max(bottom, lr.bottom)
      }
    }
    const width = Math.round((right - left) * 10) / 10
    const height = Math.round((bottom - top) * 10) / 10
    // Half a pixel of slack for sub-pixel layout (43.8 px is 44 on screen).
    if (width >= min - 0.5 && height >= min - 0.5) continue
    const allowedBy = allowed.find((s) => el.matches(s) || el.closest(s) !== null)
    out.push({ what: describe(el), width, height, ...(allowedBy ? { allowedBy } : {}) })
  }
  return out
}
