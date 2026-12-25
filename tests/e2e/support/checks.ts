import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'
import { exceptionsFor } from '../exceptions'
import { smallTargets } from './targets'

/**
 * The checks every route gets, at every viewport it is tested at (slice 73,
 * decision 6). Each returns findings instead of failing on the first, so
 * one run shows everything wrong with a page.
 */

export const MIN_TARGET = 44

/** WCAG 2.0/2.1/2.2 A and AA, as decision 6 lists them. */
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

export interface PageWatch {
  errors: string[]
}

/** Collects uncaught page errors and console errors from the moment it is
 *  attached; attach before the first navigation. */
export function watchPage(page: Page): PageWatch {
  const watch: PageWatch = { errors: [] }
  page.on('pageerror', (e) => watch.errors.push(`page error: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const text = `${m.text()} (${m.location().url})`
    if (isHostingOnly(text)) return
    watch.errors.push(`console error: ${text}`)
  })
  return watch
}

/**
 * Vercel Analytics and Speed Insights load their scripts from /_vercel/…,
 * which only Vercel's edge serves; under `next start` that path is a 404.
 * The one environment difference the suite ignores, by path, so any other
 * failed script or resource still fails the test.
 */
export const isHostingOnly = (text: string): boolean => /\/_vercel\/(insights|speed-insights)\//.test(text)

/** Opens a route, asserts it answered 200 (after redirects), and waits
 *  until every streamed Suspense boundary has been revealed: React swaps a
 *  loading skeleton for the content after the load event, and checking the
 *  skeleton would check nothing. */
export async function open(page: Page, path: string): Promise<void> {
  const response = await page.goto(path, { waitUntil: 'load' })
  expect(response, `${path}: no response`).not.toBeNull()
  expect(response!.status(), `${path}: HTTP status`).toBe(200)
  await page.waitForFunction(() => !document.querySelector('template[id^="B:"], div[hidden][id^="S:"]'))
}

export async function axeFindings(page: Page, path: string, info: TestInfo): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
  const findings: string[] = []
  for (const v of results.violations) {
    if (v.impact !== 'serious' && v.impact !== 'critical') continue
    const allowed = exceptionsFor('axe', path, v.id)
    for (const node of v.nodes) {
      const target = node.target.map(String).join(' ')
      const allowedBy = allowed.length
        ? await page.evaluate(({ target, selectors }) => {
            const el = document.querySelector(target)
            return el ? selectors.find((s) => el.matches(s) || el.closest(s) !== null) ?? null : null
          }, { target: String(node.target[node.target.length - 1]), selectors: allowed.map((e) => e.selector) })
        : null
      const line = `axe ${v.impact} ${v.id}: ${target} — ${node.failureSummary?.split('\n')[1]?.trim() ?? v.help}`
      if (allowedBy) {
        info.annotations.push({ type: 'exception', description: `${line} (allowed by ${allowedBy})` })
      } else {
        findings.push(line)
      }
    }
  }
  return findings
}

export async function targetFindings(page: Page, path: string, info: TestInfo): Promise<string[]> {
  const allowed = exceptionsFor('target-size', path).map((e) => e.selector)
  const small = await page.evaluate(smallTargets, { min: MIN_TARGET, allowed })
  const findings: string[] = []
  for (const s of small) {
    const line = `under ${MIN_TARGET}px: ${s.what} is ${s.width}×${s.height}`
    if (s.allowedBy) info.annotations.push({ type: 'exception', description: `${line} (allowed by ${s.allowedBy})` })
    else findings.push(line)
  }
  return findings
}

export async function overflowFindings(page: Page): Promise<string[]> {
  const { scrollWidth, innerWidth, culprits } = await page.evaluate(() => {
    const innerWidth = window.innerWidth
    // The innermost elements that stick out, so the failure names the cause.
    const out = Array.from(document.body.querySelectorAll('*'))
      .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
      .filter((el) => !Array.from(el.children).some((c) => c.getBoundingClientRect().right > innerWidth + 1))
      .slice(0, 3)
      .map((el) => {
        const cls = typeof el.className === 'string' && el.className ? `.${el.className.split(/\s+/)[0]}` : ''
        return `${el.tagName.toLowerCase()}${cls} (right ${Math.round(el.getBoundingClientRect().right)})`
      })
    return { scrollWidth: document.documentElement.scrollWidth, innerWidth, culprits: out }
  })
  return scrollWidth > innerWidth
    ? [`horizontal scroll: scrollWidth ${scrollWidth} > viewport ${innerWidth}; sticking out: ${culprits.join(', ')}`]
    : []
}

/** Status, errors, axe, 44 px and horizontal scroll, all reported at once. */
export async function checkRoute(page: Page, path: string, info: TestInfo, watch: PageWatch): Promise<void> {
  const findings = [
    ...watch.errors,
    ...(await axeFindings(page, path, info)),
    ...(await targetFindings(page, path, info)),
    ...(await overflowFindings(page)),
  ]
  expect(findings, `${path} at ${page.viewportSize()?.width}px`).toEqual([])
}

/** Filled controls whose background is the green state colour (--bom).
 *  Green carries state only, never a primary action (43c, ux plan §3.1). */
export async function greenFilledControls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.background = 'var(--bom)'
    document.body.appendChild(probe)
    const green = getComputedStyle(probe).backgroundColor
    probe.remove()
    return Array.from(document.querySelectorAll('button, a, input[type="submit"], summary'))
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0 && getComputedStyle(el).backgroundColor === green
      })
      .map((el) => `${el.tagName.toLowerCase()} «${(el.textContent ?? '').trim().slice(0, 40)}»`)
  })
}
