import { expect, test } from '@playwright/test'

test('help: typing shows the answers, and choosing one opens it', async ({ page }) => {
  await page.goto('/ajuda')
  const search = page.getByRole('search')
  await expect(page.getByRole('link', { name: 'Não consigo entrar na conta' })).toBeVisible()
  await search.getByRole('searchbox').pressSequentially('devolver o dinheiro')
  const hit = page.getByRole('link', { name: 'Como recebo o reembolso?' })
  await hit.click()
  await expect(page.locator('#reembolso')).toBeVisible()
  await expect(page).toHaveURL(/#reembolso$/)
  await search.getByRole('searchbox').fill('xyzzy')
  await expect(page.getByText('Não encontrámos essa dúvida aqui.')).toBeVisible()
})

test('help: each step of a booking shows its own panel, by keyboard too', async ({ page }) => {
  await page.goto('/ajuda')
  await expect(page.getByRole('heading', { name: 'À espera da resposta do parceiro' })).toBeVisible()
  await page.getByRole('radio', { name: /Por pagar/ }).check()
  await expect(page.getByRole('heading', { name: 'Pague ao parceiro e envie o comprovativo' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'À espera da resposta do parceiro' })).toBeHidden()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('heading', { name: 'O parceiro confirma que recebeu' })).toBeVisible()
})

test('help: the reference is asked for only when the subject is a booking', async ({ page }) => {
  await page.goto('/ajuda?assunto=pagamento&ref=81A0F3C2#contacto')
  await expect(page.getByRole('radio', { name: 'Um pagamento' })).toBeChecked()
  await expect(page.locator('[name=bookingRef]')).toHaveValue('81A0F3C2')
  await page.getByRole('radio', { name: 'A minha conta' }).check()
  await expect(page.locator('[name=bookingRef]')).toBeHidden()
})

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('help: the search still answers', async ({ page }) => {
    await page.goto('/ajuda')
    await page.getByRole('searchbox').fill('esqueci a palavra-passe')
    await page.getByRole('button', { name: 'Procurar' }).click()
    await expect(page).toHaveURL(/\?q=/)
    await expect(page.getByRole('search').locator('xpath=following-sibling::*').getByRole('link', { name: 'Não consigo entrar na conta' })).toBeVisible()
  })

  test('quote: what was said goes through sign-in', async ({ page }) => {
    await page.goto('/pedir-orcamento')
    await page.getByRole('spinbutton', { name: /Número de pessoas/ }).fill('120')
    await page.getByRole('button', { name: 'Continuar' }).click()
    await expect(page).toHaveURL(/\/entrar\?next=/)
    expect(new URL(page.url()).searchParams.get('next')).toBe('/pedir-orcamento?pessoas=120')
  })
})
