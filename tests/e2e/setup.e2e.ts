import { expect, test } from '@playwright/test'
import { HORIZONTE } from './support/personas'
import { saveSuiteData, signInAs } from './support/session'

/**
 * What the signed-in routes need and the demo seed does not hold (slice 73,
 * decision 9), made through the app as João would: a request to Salão
 * Horizonte, still waiting for its answer, and a projecto. No seed file
 * gains a row for the suite; this only adds rows, like a person using the
 * site, and bookings are never deleted.
 *
 * The day asked for is far ahead and differs from run to run, so repeated
 * runs on one database do not queue up on the same day, and it stays clear
 * of the 2037 days the integration tests read. A day already taken sends
 * the form back with «data_indisponivel», and the next day is tried.
 */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

function candidateDays(): string[] {
  const start = Date.UTC(2041, 0, 1) + Math.floor(Math.random() * 3000) * 86_400_000
  return Array.from({ length: 10 }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10))
}

test('João has a pending request to Salão Horizonte and a projecto', async ({ page, context }) => {
  await signInAs(context, 'client')

  let pendingBookingId: string | null = null
  let pendingDate = ''
  for (const day of candidateDays()) {
    await page.goto(`/fornecedor/${HORIZONTE.slug}?data=${day}#reservar`)
    const form = page.locator('form', { has: page.getByRole('button', { name: 'Solicitar reserva' }) })
    await form.locator('input[name="date"]').fill(day)
    await form.locator('input[name="phone"]').fill('923 000 091')
    await form.locator('input[name="partySize"]').fill('120')
    await form.locator('input[name="aceito"]').check()
    await form.getByRole('button', { name: 'Solicitar reserva' }).click()
    await page.waitForURL(new RegExp(`/reservas/${UUID}|erro=`))
    const m = page.url().match(new RegExp(`/reservas/(${UUID})`))
    if (m) {
      pendingBookingId = m[1]!
      pendingDate = day
      break
    }
    expect(page.url(), 'only a taken day may send the form back').toContain('erro=data_indisponivel')
  }
  expect(pendingBookingId, 'no free day found for the request').not.toBeNull()

  // A projecto: João's first, or a new one made through «Novo projecto».
  await page.goto('/conta/projectos')
  const existing = page.locator(`a[href^="/conta/projectos/"]`).filter({ hasNot: page.locator('[href$="/novo"]') })
  const hrefs = await existing.evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''))
  let projectId = hrefs.map((h) => h.match(new RegExp(`^/conta/projectos/(${UUID})`))?.[1]).find(Boolean) ?? null
  if (!projectId) {
    await page.goto('/conta/projectos/novo')
    await page.locator('a[href^="/conta/projectos/novo?modelo="]').first().click()
    await page.getByRole('button', { name: 'Criar o projecto' }).click()
    await page.waitForURL(new RegExp(`/conta/projectos/${UUID}`))
    projectId = page.url().match(new RegExp(`/conta/projectos/(${UUID})`))![1]!
  }

  saveSuiteData({ pendingBookingId: pendingBookingId!, pendingDate, projectId })
})
