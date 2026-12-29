import { expect, test, type Page } from '@playwright/test'
import { open, overflowFindings } from './support/checks'

/**
 * Slice 43c's hand check, asserted on every PR (slice 73, decision 7):
 * signed out on a phone, «Entrar» is one tap away (in the bar itself, not
 * behind the menu), and the header stays on one line at 390, 360 and
 * 320 px: no item of the bar is taller than 44 px, and every item sits in
 * the same 44 px band.
 */
async function barFacts(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector('header')
    if (!bar) return null
    const menu = bar.querySelector('details')
    const items = Array.from(bar.querySelectorAll('a, summary, button'))
      // The menu's own sheet is closed; only what is on the bar counts.
      .filter((el) => !(menu && menu.contains(el) && el.tagName !== 'SUMMARY'))
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.height > 0)
    const entrar = items.find(({ el }) => el.getAttribute('href') === '/entrar')
    return {
      tallest: Math.max(...items.map(({ r }) => r.height)),
      tallestWhat: items.reduce((a, b) => (b.r.height > a.r.height ? b : a)).el.textContent?.trim() ?? '',
      topSpread: Math.max(...items.map(({ r }) => r.top)) - Math.min(...items.map(({ r }) => r.top)),
      entrarVisible: Boolean(entrar && entrar.r.right <= window.innerWidth && entrar.r.left >= 0),
      count: items.length,
    }
  })
}

for (const width of [390, 360, 320]) {
  test(`signed out at ${width}px: «Entrar» in one tap, header on one line`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page, '/')
    const facts = await barFacts(page)
    expect(facts, 'the page has a header').not.toBeNull()
    expect(facts!.entrarVisible, '«Entrar» is on the bar, not behind the menu').toBe(true)
    expect(facts!.tallest, `tallest bar item («${facts!.tallestWhat}»)`).toBeLessThanOrEqual(44.5)
    expect(facts!.topSpread, 'every bar item on one line').toBeLessThan(44)
    expect(await overflowFindings(page)).toEqual([])
  })
}
