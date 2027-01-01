import type { Client } from 'pg'
import { expect, test, type Page } from '@playwright/test'
import { openAndCheck, pickDay, rowsFor, sentBookingId } from './support/appointments'
import { connectLocal, holdHomeVisits, type HomeVisits } from './support/appointment-rows'
import { open, watchPage } from './support/checks'
import { runState } from './support/run'
import { signInAs } from './support/session'

/**
 * Services at the client's home (slice 59c, tested by slice 81), at both
 * widths. They are closed on live (platform_switches.home_visits_open is
 * off) until the Privacidade text covers the client's address, so what
 * matters first is that closed means closed; then that, open, the
 * parceiro reads the street only after accepting.
 *
 * The switch is one row for the whole database: this file holds a lock on
 * it from its first test to its last (holdHomeVisits), so the two widths,
 * and two runs on one database, take turns. It is put back as it was.
 */
test.describe.configure({ mode: 'serial' })

let db: Client
let homeVisits: HomeVisits | undefined

test.beforeAll(async ({}, info) => {
  // The other width may be using the switch.
  info.setTimeout(180_000)
  db = await connectLocal()
  homeVisits = await holdHomeVisits(db, runState().appointments.homeVisitsWereOpen)
})

test.afterAll(async () => {
  await homeVisits?.release()
  await db?.end()
})

test('closed is how the run finds them', () => {
  // Every other test sets the switch itself; this one says what it was.
  expect(runState().appointments.homeVisitsWereOpen,
    'platform_switches.home_visits_open is off by default (0077); if you opened it on this database, close it to run the suite').toBe(false)
})

const bookingsOf = async (providerId: string): Promise<number> =>
  Number((await db.query('select count(*) as n from bookings where provider_id = $1', [providerId])).rows[0].n)

const STREET = 'Rua das Acácias, 27, Bairro Azul'
const REFERENCE = 'Em frente à farmácia'
const ACCESS = 'Portão verde, 3.º andar'

/** The day, the first time and the form filled, ready to send. */
async function fillHomeRequest(page: Page): Promise<void> {
  const { day, mine: { home } } = rowsFor(page)
  await open(page, `/fornecedor/${home.slug}?servico=${home.offering.id}`)
  await pickDay(page, day)
  const section = page.locator('#reservar')
  await section.getByRole('radio', { name: '09:00 – 11:00' }).check()
  await section.getByRole('combobox', { name: 'Município' }).selectOption({ label: 'Viana' })
  await section.getByLabel('Rua, número e bairro').fill(STREET)
  await section.getByLabel(/^Ponto de referência/).fill(REFERENCE)
  await section.getByLabel(/^Indicações de acesso/).fill(ACCESS)
  await section.getByLabel(/^Telemóvel/).fill('923 000 090')
  await section.getByRole('checkbox', { name: /^Li e aceito/ }).check()
}
const send = (page: Page) => page.locator('#reservar').getByRole('button', { name: 'Pedir marcação' }).click()

test('closed: the painel does not offer «Em casa do cliente»', async ({ page, context }, info) => {
  await homeVisits!.set(false)
  const { mine: { home, schedule } } = rowsFor(page)
  await signInAs(context, 'seller')
  const watch = watchPage(page)
  await openAndCheck(page, `/painel/${schedule.id}/servicos`, info, watch)
  // In the new service and in every one it has.
  const places = await page.getByLabel('Local do serviço').all()
  expect(places.length, 'the new service and at least one it has').toBeGreaterThanOrEqual(2)
  for (const place of places) {
    await expect(place.locator('option')).toHaveText(['Não indicar', 'No espaço do parceiro', 'À distância'])
  }
  await expect(page.getByText('Os serviços em casa do cliente ainda não estão abertos na NGUEZA.').last()).toBeVisible()

  // One that already happens there keeps its place, marked closed.
  await open(page, `/painel/${home.id}/servicos`)
  const add = page.locator('form', { has: page.getByRole('button', { name: 'Adicionar serviço' }) })
  await expect(add.getByLabel('Local do serviço').locator('option')).toHaveText(['Não indicar', 'No espaço do parceiro', 'À distância'])
  await expect(page.locator(`#servico-${home.offering.id}`).getByLabel('Local do serviço').locator('option:checked'))
    .toHaveText('Em casa do cliente (fechado a novos serviços)')
})

test('closed: a client is told «em breve» and has nothing to send', async ({ page, context }, info) => {
  await homeVisits!.set(false)
  const { day, mine: { home } } = rowsFor(page)
  await signInAs(context, 'ana')
  const watch = watchPage(page)
  await openAndCheck(page, `/fornecedor/${home.slug}?servico=${home.offering.id}&mes=${day.slice(0, 7)}&data=${day}`, info, watch)
  const section = page.locator('#reservar')
  await expect(section.getByRole('status')).toContainText('Marcação em casa do cliente em breve')
  await expect(section.getByRole('button', { name: 'Pedir marcação' })).toHaveCount(0)
  await expect(section.getByRole('radio')).toHaveCount(0)
  await expect(section.getByLabel('Rua, número e bairro')).toHaveCount(0)
})

test('closed while the form was open: the request is refused, not stored', async ({ page, context }) => {
  await homeVisits!.set(true)
  const { mine: { home } } = rowsFor(page)
  await signInAs(context, 'ana')
  await fillHomeRequest(page)
  const before = await bookingsOf(home.id)
  await homeVisits!.set(false)
  await send(page)
  await expect(page).toHaveURL(/erro=morada/)
  await expect(page.locator('#reservar').getByRole('status')).toContainText('Marcação em casa do cliente em breve')
  expect(await bookingsOf(home.id), 'no booking was made').toBe(before)
})

test('open: the parceiro reads the street only after accepting, and no longer once the client cancels', async ({ page, context }, info) => {
  // Two people, turn by turn, most pages with every generic check.
  test.setTimeout(120_000)
  await homeVisits!.set(true)
  const { day, mine: { home, schedule } } = rowsFor(page)
  const watch = watchPage(page)

  // The painel offers the place now.
  await signInAs(context, 'seller')
  await open(page, `/painel/${schedule.id}/servicos`)
  const add = page.locator('form', { has: page.getByRole('button', { name: 'Adicionar serviço' }) })
  await expect(add.getByLabel('Local do serviço').locator('option'))
    .toHaveText(['Não indicar', 'No espaço do parceiro', 'Em casa do cliente', 'À distância'])

  // The client: the address form, with only the municípios it serves.
  await signInAs(context, 'ana')
  await openAndCheck(page, `/fornecedor/${home.slug}?servico=${home.offering.id}&mes=${day.slice(0, 7)}&data=${day}`, info, watch)
  const form = page.getByRole('group', { name: 'Morada do serviço' })
  await expect(form.getByRole('combobox', { name: 'Município' }).locator('option'))
    .toHaveText(['Escolha o município', 'Talatona', 'Viana'])
  await expect(form).toContainText('O parceiro vê o município quando recebe o pedido, e a morada só depois de o aceitar.')
  await fillHomeRequest(page)
  await send(page)
  const id = await sentBookingId(page)
  await openAndCheck(page, `/reservas/${id}`, info, watch)
  await expect(page.getByRole('main')).toContainText(`Em sua casa — ${STREET}, Viana`)

  // The parceiro, before: the município, and nothing else anywhere in the
  // page, its data included; nor on the pages that list the request.
  await signInAs(context, 'seller')
  const noAddress = async (when: string) => {
    const html = await page.content()
    for (const secret of [STREET, 'Acácias', REFERENCE, ACCESS]) expect(html, when).not.toContain(secret)
  }
  for (const list of [`/painel/${home.id}`, `/painel/${home.id}/reservas`]) {
    await open(page, list)
    await expect(page.locator(`a[href="/painel/${home.id}/reservas/${id}"]`).first()).toBeVisible()
    await noAddress(`before accepting, ${list}`)
  }
  const request = `/painel/${home.id}/reservas/${id}`
  await openAndCheck(page, request, info, watch)
  const main = page.getByRole('main')
  await expect(main).toContainText('Em casa do cliente — Viana')
  await noAddress('before accepting')

  // …and after accepting, the street, the reference and the way in.
  await page.getByRole('button', { name: 'Aceitar', exact: true }).click()
  await expect(main).toContainText(STREET)
  await openAndCheck(page, request, info, watch)
  await expect(main).toContainText(STREET)
  await expect(main).toContainText(REFERENCE)
  await expect(main).toContainText(ACCESS)

  // The client cancels: the município stays, the address goes.
  await signInAs(context, 'ana')
  await open(page, `/reservas/${id}`)
  // Two steps (slice 86): the consequences open first, then the confirmation.
  await page.getByText('Cancelar marcação…').click()
  await page.getByRole('button', { name: 'Sim, cancelar marcação' }).click()
  await expect(page.getByText('Cancelar marcação…')).toHaveCount(0)
  await signInAs(context, 'seller')
  await open(page, request)
  await expect(main).toContainText('Em casa do cliente — Viana')
  await expect(main).toContainText('A morada do cliente já não está disponível.')
  await noAddress('after the client cancels')
})
