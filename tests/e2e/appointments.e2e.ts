import { expect, test, type Locator, type Page } from '@playwright/test'
import { addDays, inWords, openAndCheck, pickDay, rowsFor, sentBookingId } from './support/appointments'
import { connectLocal, forgetBusinessesOf, TIME_OFF_NOTE } from './support/appointment-rows'
import { open, watchPage } from './support/checks'
import { signInAs, signInWith } from './support/session'

/**
 * Booking by time (slice 59, screens tested by slice 81), at 390 × 844 and
 * 1440 × 900: the parceiro's hours, time off and offerings; a client
 * choosing a service, a day and a free time; and what a category's
 * defaults give a new parceiro. Home services are in home-visits.e2e.ts.
 *
 * The parceiros are this run's own, a set per width
 * (support/appointment-rows.ts), and each test puts back or ignores what
 * an earlier attempt of itself wrote, so order and retries do not matter.
 */

/** The half hours 08:00–18:00 as «08:00 – 08:30», without the ones named. */
function halfHours(except: string[]): string[] {
  const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  return Array.from({ length: 20 }, (_, i) => 480 + i * 30)
    .filter((m) => !except.includes(clock(m)))
    .map((m) => `${clock(m)} – ${clock(m + 30)}`)
}

const sql = async (text: string, params: unknown[]) => {
  const db = await connectLocal()
  try {
    return await db.query(text, params)
  } finally {
    await db.end()
  }
}

// ---- the parceiro's side ----------------------------------------------

test('opening hours: a wrong interval is named, a week is saved, and visitors see it', async ({ page, context }, info) => {
  const { mine: { schedule } } = rowsFor(page)
  await sql('delete from provider_working_hours where provider_id = $1', [schedule.id])
  await signInAs(context, 'seller')
  const watch = watchPage(page)
  const path = `/painel/${schedule.id}/horario`
  await openAndCheck(page, path, info, watch)
  await expect(page.getByText('Ainda não definiu o horário.')).toBeVisible()

  const week = page.locator('#semana')
  const time = (day: string, n: number, end: 'de' | 'até') => week.getByLabel(`${day}, intervalo ${n}, ${end}`, { exact: true })
  const save = () => week.getByRole('button', { name: 'Guardar horário' }).click()

  // Closing before opening: refused, naming the day, and nothing is saved.
  await time('Terça-feira', 1, 'de').fill('18:00')
  await time('Terça-feira', 1, 'até').fill('08:00')
  await save()
  await expect(week.getByRole('alert')).toHaveText('Terça-feira: A hora de fecho tem de ser depois da hora de abertura.')
  await expect(page.getByText('Ainda não definiu o horário.')).toBeVisible()

  // Two intervals of one day that overlap: the same.
  await time('Quarta-feira', 1, 'de').fill('08:00')
  await time('Quarta-feira', 1, 'até').fill('13:00')
  await time('Quarta-feira', 2, 'de').fill('12:00')
  await time('Quarta-feira', 2, 'até').fill('18:00')
  await save()
  await expect(week.getByRole('alert')).toHaveText('Quarta-feira: Dois intervalos do mesmo dia sobrepõem-se.')

  // A Monday with a lunch break; Tuesday closed; the rest as suggested.
  await time('Segunda-feira', 1, 'de').fill('09:00')
  await time('Segunda-feira', 1, 'até').fill('12:00')
  await time('Segunda-feira', 2, 'de').fill('14:00')
  await time('Segunda-feira', 2, 'até').fill('17:30')
  await week.getByRole('group', { name: 'Terça-feira' }).getByRole('checkbox', { name: 'Fechado' }).check()
  await save()
  await expect(week.getByRole('status')).toHaveText('Horário guardado.')

  // Read back on a fresh load, from the database.
  await openAndCheck(page, path, info, watch)
  const saved = week.getByRole('list', { name: 'Horário guardado' }).getByRole('listitem')
  await expect(saved).toHaveText([
    /Segunda-feira\s*09:00 – 12:00, 14:00 – 17:30/, /Terça-feira\s*Fechado/, /Quarta-feira\s*08:00 – 18:00/,
    /Quinta-feira\s*08:00 – 18:00/, /Sexta-feira\s*08:00 – 18:00/, /Sábado\s*08:00 – 18:00/, /Domingo\s*Fechado/,
  ])
  await expect(time('Segunda-feira', 2, 'de')).toHaveValue('14:00')
  await expect(time('Segunda-feira', 2, 'até')).toHaveValue('17:30')
  await expect(week.getByRole('group', { name: 'Terça-feira' }).getByRole('checkbox', { name: 'Fechado' })).toBeChecked()

  // …and on the public profile, signed out.
  await context.clearCookies()
  await open(page, `/fornecedor/${schedule.slug}`)
  const hours = page.getByLabel(`Horário — ${schedule.name}`)
  await expect(hours).toContainText(/Segunda-feira\s*09:00–12:00, 14:00–17:30\s*Terça-feira\s*Fechado/)
})

test('time off: added, kept on reload, removed; an end before its start is refused', async ({ page, context }, info) => {
  const { day, mine: { schedule } } = rowsFor(page)
  await sql('delete from provider_time_off where provider_id = $1', [schedule.id])
  await signInAs(context, 'seller')
  const watch = watchPage(page)
  const path = `/painel/${schedule.id}/horario`
  await open(page, path)
  const card = page.locator('#ausencias')
  const last = addDays(day, 7)
  await expect(card.getByText('Não tem ausências marcadas.')).toBeVisible()

  const add = async (from: string, to: string) => {
    await card.getByLabel('De', { exact: true }).fill(from)
    await card.getByLabel('Até', { exact: true }).fill(to)
    await card.getByLabel('Nota (opcional)').fill('Férias da equipa')
    await card.getByRole('button', { name: 'Adicionar ausência' }).click()
  }
  await add(last, day)
  await expect(card.getByRole('alert')).toHaveText('A ausência tem de terminar depois de começar.')
  await expect(card.getByText('Não tem ausências marcadas.')).toBeVisible()

  await add(day, last)
  await expect(card.getByRole('status')).toHaveText('Ausência adicionada.')
  const period = `${inWords(day)} a ${inWords(last)}`
  await openAndCheck(page, path, info, watch)
  await expect(card.getByText(period, { exact: true })).toBeVisible()
  await expect(card.getByText('Todo o negócio · Férias da equipa')).toBeVisible()

  await card.getByRole('button', { name: 'Remover' }).click()
  await expect(card.getByRole('status')).toHaveText('Ausência removida.')
  await open(page, path)
  await expect(card.getByText('Não tem ausências marcadas.')).toBeVisible()
})

test('an offering in the painel: duration, booking terms and place are saved and edited', async ({ page, context }, info) => {
  const { mine: { schedule } } = rowsFor(page)
  const name = 'Penteado de festa'
  await sql('delete from services where provider_id = $1 and name = $2', [schedule.id, name])
  await signInAs(context, 'seller')
  const watch = watchPage(page)
  const path = `/painel/${schedule.id}/servicos`
  await openAndCheck(page, path, info, watch)

  const add = page.locator('form', { has: page.getByRole('button', { name: 'Adicionar serviço' }) })
  await add.getByLabel('Nome do serviço').fill(name)
  await add.getByLabel('Preço (Kz)').fill('15.000')
  await add.getByLabel('Duração (minutos)').fill('45')
  await add.getByLabel('Intervalo depois (minutos)').fill('15')
  await add.getByLabel('Antecedência mínima').selectOption({ label: '2 horas' })
  await add.getByLabel('Horas de início').selectOption({ label: 'De 15 em 15 minutos' })
  await add.getByLabel('Local do serviço').selectOption({ label: 'No espaço do parceiro' })
  await add.getByRole('button', { name: 'Adicionar serviço' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Guardado.' })).toBeVisible()

  // Its row says how it is booked: by time, how long, and where.
  await open(page, path)
  const item = page.locator('[id^="servico-"]').filter({ hasText: name })
  await expect(item).toContainText('45 min · No espaço do parceiro')
  await item.getByText('Editar', { exact: true }).click()
  await expect(item.getByLabel('Intervalo depois (minutos)')).toHaveValue('15')
  await expect(item.getByLabel('Antecedência mínima')).toHaveValue('120')
  await expect(item.getByLabel('Horas de início')).toHaveValue('15')

  await item.getByLabel('Duração (minutos)').fill('90')
  await item.getByLabel('Local do serviço').selectOption({ label: 'À distância' })
  await item.getByRole('button', { name: 'Guardar serviço' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Guardado.' })).toBeVisible()
  await open(page, path)
  await expect(item).toContainText('1 h 30 min · À distância')
})

// ---- the client's side ------------------------------------------------

/** The links that choose a service, on the whole page. */
const choices = (page: Page) => page.getByRole('main').getByRole('link', { name: /^Marcar / })

/** The link at `from` scrolls `to` into view, clear of the site's sticky header. */
async function expectLanding(page: Page, from: Locator, to: Locator): Promise<void> {
  await from.click()
  await expect(to).toBeInViewport()
  await expect.poll(async () => {
    const [target, header] = await Promise.all([to.boundingBox(), page.getByRole('banner').first().boundingBox()])
    return target!.y >= header!.y + header!.height
  }, { message: 'not under the header' }).toBe(true)
}

test('a parceiro that only books by time: its services are listed once, and chosen there', async ({ page }, info) => {
  const { mine: { booking } } = rowsFor(page)
  const watch = watchPage(page)
  await openAndCheck(page, `/fornecedor/${booking.slug}`, info, watch)
  await expect(page.getByLabel(`Horário — ${booking.name}`)).toContainText(/Domingo\s*08:00–18:00/)

  // Each service once, with its price, length and place, and one «Marcar».
  const list = page.locator('#precos')
  await expect(list).toContainText(new RegExp(`${booking.short.name}\\s*30 min · No espaço do parceiro\\s*15\\s000\\sKz`))
  await expect(list).toContainText(new RegExp(`${booking.long.name}\\s*1 h · No espaço do parceiro\\s*15\\s000\\sKz`))
  await expect(choices(page)).toHaveCount(2)
  for (const { name } of [booking.short, booking.long]) {
    await expect(page.getByRole('main').getByText(name, { exact: true })).toHaveCount(1)
  }
  // No booking section yet, and no form asking for a free window: these
  // services have a duration.
  await expect(page.getByRole('heading', { name: /^(Escolher serviço|Pedir marcação|Solicitar reserva)$/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Solicitar reserva' })).toHaveCount(0)

  // «Escolher serviço» lands on the list, and so do older #reservar links.
  const heading = list.getByRole('heading', { name: 'Serviços e preços' })
  await expect(page.locator('#reservar')).toHaveText('Serviços e preços')
  await expectLanding(page, page.getByRole('link', { name: 'Escolher serviço' }).first(), heading)

  await list.getByRole('link', { name: `Marcar ${booking.long.name}` }).click()
  await expect(page).toHaveURL(new RegExp(`servico=${booking.long.id}`))
  const section = page.locator('#reservar')
  await expect(section.getByRole('heading', { name: 'Pedir marcação' })).toBeInViewport()
  await expect(section).toContainText(new RegExp(`${booking.long.name}\\s*15\\s000\\sKz.* · 1 h · No espaço do parceiro`))
  await expect(section.getByRole('link', { name: /^Marcar / })).toHaveCount(0)

  // Another service: back on the list, with nothing chosen.
  await expectLanding(page, section.getByRole('link', { name: 'Escolher outro serviço' }), heading)
  await expect(page).toHaveURL(new RegExp(`/fornecedor/${booking.slug}#precos$`))
  await expect(page.getByRole('heading', { name: 'Pedir marcação' })).toHaveCount(0)
})

test('a refusal with no service left to name is said above the list', async ({ page }) => {
  const { mine: { booking } } = rowsFor(page)
  await open(page, `/fornecedor/${booking.slug}?erro=servico`)
  await expect(page.locator('#precos').getByRole('alert')).toHaveText('Esse serviço já não está disponível. Escolha outro.')
})

test('a parceiro with both kinds of service: the timed ones once, the form for the others', async ({ page, context }, info) => {
  const { day, mine: { mixed } } = rowsFor(page)
  const watch = watchPage(page)
  const path = `/fornecedor/${mixed.slug}`
  const eachOnce = async () => {
    await expect(choices(page)).toHaveText(['Marcar', 'Marcar'])
    for (const { name } of [mixed.first, mixed.second]) {
      await expect(page.getByRole('main').getByText(name, { exact: true })).toHaveCount(1)
    }
  }
  await openAndCheck(page, path, info, watch)
  await eachOnce()

  await signInAs(context, 'ana')
  await openAndCheck(page, path, info, watch)
  await eachOnce()
  // The form is for the service without a duration, and says where the others are.
  const section = page.locator('#reservar')
  await expect(section.getByRole('heading', { name: 'Outros serviços' })).toBeVisible()
  await expect(section.getByRole('combobox', { name: /^Serviço/ }).getByRole('option')).toHaveText(['Não indicar', mixed.asked.name])
  await expect(section.getByRole('button', { name: 'Solicitar reserva' })).toBeVisible()
  await expectLanding(page, section.getByRole('link', { name: 'Serviços e preços' }),
    page.locator('#precos').getByRole('heading', { name: 'Serviços e preços' }))

  // Choosing one still leads to its free times.
  await page.getByRole('link', { name: `Marcar ${mixed.first.name}` }).click()
  await expect(section.getByRole('heading', { name: 'Pedir marcação' })).toBeInViewport()
  await expect(page.getByRole('button', { name: 'Solicitar reserva' })).toHaveCount(0)
  await pickDay(page, day)
  await expect(section.getByRole('radio', { name: '08:15 – 09:00' })).toBeVisible()
})

test('a refused appointment lands on the message that says why', async ({ page, context }) => {
  const { day, mine: { booking } } = rowsFor(page)
  await signInAs(context, 'ana')
  const send = async (phone: string) => {
    await chooseFromPrices(page, booking.slug, booking.long.id)
    await pickDay(page, day)
    await page.getByRole('radio', { name: '16:00 – 17:00' }).check()
    await page.getByLabel(/^Telemóvel/).fill(phone)
    await page.getByRole('checkbox', { name: /^Li e aceito/ }).check()
  }
  // The phone number: said at the top of the section, not above what is on screen.
  await send('12')
  await page.getByRole('button', { name: 'Pedir marcação' }).click()
  await page.waitForURL(/erro=telefone/)
  await expect(page.locator('#reservar').getByRole('alert')).toBeInViewport()

  // The service withdrawn meanwhile (another id stands in for it, so the
  // other tests keep theirs): said above the list, where another is chosen.
  await send('923 000 090')
  await page.locator('form input[name="serviceId"]').evaluate((el: HTMLInputElement) => { el.value = crypto.randomUUID() })
  await page.getByRole('button', { name: 'Pedir marcação' }).click()
  await page.waitForURL(/erro=servico/)
  const said = page.locator('#precos').getByRole('alert')
  await expect(said).toHaveText('Esse serviço já não está disponível. Escolha outro.')
  await expect(said).toBeInViewport()
})

/** «Marcar» on the profile's price list, for one service. */
async function chooseFromPrices(page: Page, slug: string, serviceId: string): Promise<void> {
  await open(page, `/fornecedor/${slug}`)
  await page.locator('#precos').locator(`a[href*="servico=${serviceId}"]`).click()
  await expect(page).toHaveURL(new RegExp(`servico=${serviceId}`))
}

test('signed out: free times are shown, and sign-in keeps the service and the day', async ({ page, context }, info) => {
  const { day, dayOff, mine: { booking } } = rowsFor(page)
  const watch = watchPage(page)
  await chooseFromPrices(page, booking.slug, booking.short.id)
  await pickDay(page, day)
  const section = page.locator('#reservar')

  // Every half hour of the day but the one taken and the two in the time off.
  const free = halfHours(['10:00', '14:00', '14:30'])
  const shown = section.locator('#horas').getByText(/^\d{2}:\d{2} – \d{2}:\d{2}$/)
  await expect(shown).toHaveText(free)
  await openAndCheck(page, page.url(), info, watch)
  // Only that no time is offered is public, never why.
  expect(await page.content()).not.toContain(TIME_OFF_NOTE)
  await expect(section.getByRole('button', { name: 'Pedir marcação' })).toHaveCount(0)

  // A day off all day is not a link, and says so when asked for by address.
  await open(page, `/fornecedor/${booking.slug}?servico=${booking.short.id}&mes=${dayOff.slice(0, 7)}&data=${dayOff}`)
  await expect(section.getByText(/^Sem horas livres a /)).toBeVisible()
  await expect(section.getByLabel(`${Number(dayOff.slice(8))} — sem horas livres`, { exact: true })).toBeVisible()

  // To sign-in and back.
  await open(page, `/fornecedor/${booking.slug}?servico=${booking.short.id}&mes=${day.slice(0, 7)}&data=${day}`)
  await section.getByRole('link', { name: 'Entre na sua conta' }).click()
  await expect(page).toHaveURL(/\/entrar\?/)
  const next = new URL(page.url()).searchParams.get('next')!
  // What sign-in does with `next` (the suite has no password to type).
  await signInAs(context, 'ana')
  await open(page, next)
  await expect(section.getByText(booking.short.name).first()).toBeVisible()
  await expect(section.getByRole('radio')).toHaveCount(free.length)
  await expect(section.getByRole('group', { name: /^Horas livres a / })).toBeVisible()
})

test('a client books a free time; it waits with the client and the parceiro', async ({ page, context }, info) => {
  // Two people and five pages, each with every generic check.
  test.setTimeout(120_000)
  const { day, mine: { booking } } = rowsFor(page)
  await signInAs(context, 'ana')
  const watch = watchPage(page)
  await chooseFromPrices(page, booking.slug, booking.short.id)
  await pickDay(page, day)
  await openAndCheck(page, page.url(), info, watch)

  const section = page.locator('#reservar')
  await expect(section.getByRole('radio', { name: '10:00 – 10:30' })).toHaveCount(0)
  await expect(section.getByRole('radio', { name: '14:00 – 14:30' })).toHaveCount(0)
  await section.getByRole('radio', { name: '11:00 – 11:30' }).check()
  await section.getByLabel(/^Telemóvel/).fill('923 000 090')
  await section.getByRole('checkbox', { name: /^Li e aceito/ }).check()
  await section.getByRole('button', { name: 'Pedir marcação' }).click()

  // The client: the request, with the time, its length and the place.
  const id = await sentBookingId(page)
  await expect(page.getByText(/^Pedido de marcação enviado\./)).toBeVisible()
  await openAndCheck(page, `/reservas/${id}`, info, watch)
  const main = page.getByRole('main')
  await expect(main).toContainText('11:00–11:30 · 30 min')
  await expect(main).toContainText(booking.short.name)
  await expect(main).toContainText('No espaço do parceiro')
  await openAndCheck(page, '/reservas', info, watch)
  await expect(page.locator(`a[href="/reservas/${id}"]`)).toContainText('11:00–11:30 · 30 min')

  // The parceiro: first on the painel, then the request with its decision.
  await signInAs(context, 'seller')
  await openAndCheck(page, `/painel/${booking.id}`, info, watch)
  // The first to answer is in the band the page opens on, the rest in the list (slice 92).
  const waiting = page.locator('section, li').filter({ has: page.locator(`a[href="/painel/${booking.id}/reservas/${id}"]`) }).first()
  await expect(waiting).toContainText(`Marcação · ${booking.short.name}`)
  await expect(waiting).toContainText('11:00–11:30 · 30 min')
  await openAndCheck(page, `/painel/${booking.id}/reservas/${id}`, info, watch)
  await expect(page.getByRole('main')).toContainText('11:00–11:30 · 30 min')
  await expect(page.getByRole('button', { name: 'Aceitar', exact: true })).toBeEnabled()
})

// ---- a category's defaults and registration (59d) ---------------------

test('a category’s defaults, set by the administrator, start a new parceiro’s first service', async ({ page, context }, info) => {
  // Three people and seven pages, each with every generic check.
  test.setTimeout(120_000)
  const { mine: { category, newcomer } } = rowsFor(page)
  const db = await connectLocal()
  try {
    await forgetBusinessesOf(db, newcomer.id)
    await db.query(`update categories set default_service_place = null, default_duration_minutes = null,
                                          default_price_unit = null where id = $1`, [category.id])
  } finally {
    await db.end()
  }
  const watch = watchPage(page)

  // The administrator finds the category, which has none, and sets them.
  await signInAs(context, 'admin')
  await openAndCheck(page, '/admin/categorias', info, watch)
  // One vertical unfolds at a time (slice 92).
  const link = page.locator(`a[href="/admin/categorias/${category.id}"]`)
  await expect(link).toBeHidden()
  await page.locator('details', { has: link }).locator('summary').click()
  await link.click()
  const defaults = page.getByRole('group', { name: 'Novos serviços nesta categoria começam com' })
  await expect(defaults.getByLabel('Duração (minutos)')).toHaveValue('')
  await openAndCheck(page, `/admin/categorias/${category.id}`, info, watch)
  await defaults.getByLabel('Local do serviço').selectOption('at_provider')
  await defaults.getByLabel('Duração (minutos)').fill('45')
  await defaults.getByLabel('Unidade do preço').selectOption({ label: 'Por hora' })
  await page.getByRole('button', { name: 'Guardar', exact: true }).click()
  await expect(page.getByText('Guardado.', { exact: true })).toBeVisible()
  await open(page, `/admin/categorias/${category.id}`)
  await expect(defaults.getByLabel('Duração (minutos)')).toHaveValue('45')

  // Somebody new registers in it. First without saying what they offer…
  await signInWith(context, newcomer.token)
  await openAndCheck(page, '/registar-negocio', info, watch)
  const register = async (address?: string) => {
    await page.getByLabel('Nome', { exact: true }).fill(`Estúdio Novo ${page.viewportSize()!.width}`)
    await page.getByRole('combobox', { name: 'Categoria' }).selectOption({ label: category.name })
    await page.getByRole('combobox', { name: 'Município' }).selectOption({ label: 'Talatona' })
    if (address) await page.getByLabel('Morada').fill(address)
    // Asked only once a version of the Condições is in force.
    const terms = page.getByRole('checkbox', { name: /Condições para Fornecedores/ })
    if (await terms.count()) await terms.check()
    await page.getByRole('button', { name: 'Registar negócio' }).click()
  }
  await register()
  await expect(page.getByRole('alert').filter({ hasText: 'Diga o que oferece: marque pelo menos uma opção.' })).toBeVisible()
  // …then with clients coming to them, and no address…
  await page.getByRole('checkbox', { name: /^Marcações no meu espaço/ }).check()
  await register()
  await expect(page.getByRole('alert').filter({ hasText: 'Indique a morada: os clientes vão ter ao seu espaço.' })).toBeVisible()
  // …then complete.
  await page.getByRole('checkbox', { name: /^Marcações no meu espaço/ }).check()
  await register('Rua do Teste, 45')
  await page.waitForURL(/\/painel\/[0-9a-f-]{36}\?novo=1&horario=1/)
  const id = page.url().match(/\/painel\/([0-9a-f-]{36})/)![1]!
  await expect(page.getByRole('status').filter({ hasText: 'Negócio registado.' }))
    .toContainText('O horário ficou de segunda a sábado, das 08:00 às 18:00')

  // The first service starts as the category says; nothing is saved yet.
  await openAndCheck(page, `/painel/${id}`, info, watch)
  await expect(page.getByRole('link', { name: 'Diga o que faz e quanto custa' }).first()).toBeVisible()
  await openAndCheck(page, `/painel/${id}/servicos`, info, watch)
  const add = page.locator('form', { has: page.getByRole('button', { name: 'Adicionar serviço' }) })
  await expect(add.getByLabel('Duração (minutos)')).toHaveValue('45')
  await expect(add.getByLabel('Local do serviço')).toHaveValue('at_provider')
  await expect(add.getByLabel('Unidade')).toHaveValue('hour')
  await expect(add).toContainText('Já vem preenchido com o habitual na sua categoria')
  await open(page, `/painel/${id}/horario`)
  const saved = page.getByRole('list', { name: 'Horário guardado' })
  await expect(saved).toContainText(/Sábado\s*08:00 – 18:00\s*Domingo\s*Fechado/)
})
