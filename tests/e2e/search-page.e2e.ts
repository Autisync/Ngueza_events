import { expect, test } from '@playwright/test'

/**
 * /procurar as slice 91 drew it: the strip of days is links that keep the
 * rest of the search, and the sentence sends the same fields the old form did.
 */
const SEARCH = '/procurar?categoria=saloes-de-festas&zona=talatona&pessoas=100'

test('a day in the strip keeps the rest of the search, and «qualquer dia» takes the day away', async ({ page }) => {
  await page.goto(SEARCH)
  const strip = page.getByRole('navigation', { name: 'Escolher o dia' })
  await expect(strip.getByRole('link', { name: 'qualquer dia' })).toHaveAttribute('aria-current', 'true')

  await strip.getByRole('link').nth(3).click()
  await expect(page).toHaveURL(/data=\d{4}-\d{2}-\d{2}/)
  const asked = new URL(page.url()).searchParams
  expect(asked.get('pessoas')).toBe('100')
  expect(asked.get('categoria')).toBeTruthy()
  expect(asked.get('zona')).toBeTruthy()
  await expect(strip.getByRole('link').nth(3)).toHaveAttribute('aria-current', 'true')

  await strip.getByRole('link', { name: 'qualquer dia' }).click()
  await expect(page).not.toHaveURL(/data=/)
  expect(new URL(page.url()).searchParams.get('pessoas')).toBe('100')
})

test('a day past the strip has its own leaf, and the heading says it in full', async ({ page }) => {
  await page.goto(`${SEARCH}&data=2037-12-16`)
  await expect(page.getByRole('navigation', { name: 'Escolher o dia' }).getByRole('link', { name: 'dez 16, quarta, dezembro' }))
    .toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Salões de festas em Talatona quarta, 16 de dezembro de 2037')
})

test('the sentence searches with the fields filled in', async ({ page }) => {
  await page.goto(SEARCH)
  const alterar = page.getByRole('button', { name: 'Alterar' })
  if (await alterar.isVisible()) await alterar.click()
  await expect(page.getByLabel('Número de pessoas (opcional)')).toHaveValue('100')
  await page.getByLabel('Zona').selectOption('')
  await page.getByLabel('Número de pessoas (opcional)').fill('120')
  await page.getByRole('button', { name: 'Ver resultados' }).click()
  await expect(page).toHaveURL(/pessoas=120/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Salões de festas')
})

test('a taken day offers the nearest free days as links to the same search', async ({ page }) => {
  await page.goto('/procurar?categoria=saloes-de-festas&zona=talatona&data=2037-12-15')
  const taken = page.getByRole('region', { name: /^Ocupado a / })
  const day = taken.getByRole('listitem').first().getByRole('link')
  await expect(day).toHaveAttribute('href', /zona=[^&]+.*data=2037-12-/)
  await day.click()
  await expect(page.locator('main')).toContainText('Salão Horizonte')
  await expect(page.locator('main')).toContainText('Livre')
})

test('the people beside the title keep their shape and leave it room', async ({ page }) => {
  await page.goto('/procurar?categoria=saloes-de-festas&zona=talatona&data=2037-12-15')
  const picture = page.locator('h1 + div img')
  if (!(await picture.isVisible())) return // a phone shows none
  const box = (await picture.boundingBox())!
  expect(box.width / box.height).toBeCloseTo(760 / 411, 1)
  expect((await page.getByRole('heading', { level: 1 }).boundingBox())!.width).toBeGreaterThan(360)
})
