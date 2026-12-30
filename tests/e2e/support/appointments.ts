import { expect, type Page, type TestInfo } from '@playwright/test'
import type { AppointmentRows, AppointmentSet } from './appointment-rows'
import { checkRoute, greenFilledControls, open, type PageWatch } from './checks'
import { runState } from './run'

/** Steps the appointment and home-visit tests share (slice 81). */

/** This run's rows, and the set of the width the test runs at. */
export function rowsFor(page: Page): AppointmentRows & { mine: AppointmentSet } {
  const rows = runState().appointments
  const width = page.viewportSize()!.width
  const mine = rows.sets[width]
  if (!mine) throw new Error(`no appointment rows for a ${width}px viewport (WIDTHS in appointment-rows.ts)`)
  return { ...rows, mine }
}

/** Opens a route signed in and gives it every generic check. */
export async function openAndCheck(page: Page, path: string, info: TestInfo, watch: PageWatch): Promise<void> {
  // Without a fragment: going to the same address with one is a jump, not
  // a load, and gives no response to check.
  await open(page, path.split('#')[0]!)
  const pathname = new URL(page.url()).pathname
  expect(pathname, 'not bounced to sign-in').toBe(new URL(path, 'http://x').pathname)
  await checkRoute(page, pathname, info, watch)
  expect(await greenFilledControls(page), 'no green-filled primary action').toEqual([])
}

/** Picks a day in the month grid as a person does: month by month with
 *  «Mês seguinte» until the day's month shows, then the day. */
export async function pickDay(page: Page, ymd: string): Promise<void> {
  const [year, month, day] = ymd.split('-').map(Number) as [number, number, number]
  const label = `${new Intl.DateTimeFormat('pt-PT', { month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, month - 1, 1)))} de ${year}`
  const months = page.getByRole('navigation', { name: 'Mês' })
  // The day is at most eleven days ahead: this month or the next.
  await expect(months).toContainText(/ de \d{4}/)
  if (!(await months.textContent())!.toLowerCase().includes(label)) {
    await months.getByRole('link', { name: 'Mês seguinte' }).click()
    await expect(months).toContainText(new RegExp(label, 'i'))
  }
  await page.getByRole('link', { name: `${day} — com horas livres: ver as horas`, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`data=${ymd}`))
}

/** «15/01/2027»-style dates are the app's to format; this is the day it
 *  shows in words, «15 de janeiro de 2027». */
export const inWords = (ymd: string): string =>
  new Intl.DateTimeFormat('pt-PT', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
    .format(new Date(`${ymd}T00:00:00Z`))

export const addDays = (ymd: string, n: number): string => {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export const BOOKING_URL = /\/reservas\/([0-9a-f-]{36})\?novo=1/

/** The id in the page a sent request lands on. */
export async function sentBookingId(page: Page): Promise<string> {
  await page.waitForURL(BOOKING_URL)
  return page.url().match(BOOKING_URL)![1]!
}
