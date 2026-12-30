import { expect, test } from '@playwright/test'
import { EXCEPTIONS } from './exceptions'
import { axeFindings, overflowFindings, targetFindings } from './support/checks'

/**
 * The checks themselves can fail (slice 73, acceptance: «a deliberately
 * broken check fails»). Each case is a small page set in the browser, so a
 * change that blinds a check (a selector that matches nothing, a size rule
 * that always passes) fails here on every run, not only on the day someone
 * breaks a real page. No server: page.setContent only.
 */
const page390 = { width: 390, height: 844 }
test.use({ viewport: page390 })

const shell = (body: string) => `<!doctype html><html lang="pt"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Teste</title>
<style>body{margin:0;font:16px/1.5 system-ui} a{color:#0b4f8f} .big{display:inline-block;min-width:44px;min-height:44px}</style>
</head><body><main>${body}</main></body></html>`

test('a 40 px button fails the 44 px check', async ({ page }, info) => {
  await page.setContent(shell('<button style="height:40px;width:120px">Enviar</button>'))
  const found = await targetFindings(page, '/teste', info)
  expect(found).toHaveLength(1)
  expect(found[0]).toContain('button')
  expect(found[0]).toContain('120×40')
})

test('a link inside running text is exempt; a link alone in a list item is not', async ({ page }, info) => {
  await page.setContent(shell(`
    <p>Leia os <a href="/termos">Termos</a> antes de continuar.</p>
    <ul><li><a href="/ajuda">Ajuda</a></li></ul>`))
  const found = await targetFindings(page, '/teste', info)
  expect(found).toHaveLength(1)
  expect(found[0]).toContain('«Ajuda»')
})

test('a link in the sentence a checkbox accepts is exempt; a link alone in a label is not', async ({ page }, info) => {
  await page.setContent(shell(`
    <label style="display:flex;min-height:44px"><input type="checkbox" name="aceito">
      <span>Li e aceito os <a href="/termos">Termos</a> em vigor.</span></label>
    <label style="display:block"><a href="/ajuda">Ajuda</a></label>`))
  const found = await targetFindings(page, '/teste', info)
  expect(found).toHaveLength(1)
  expect(found[0]).toContain('«Ajuda»')
})

test('a control is measured with its label; hidden controls are not targets', async ({ page }, info) => {
  await page.setContent(shell(`
    <label style="display:flex;align-items:center;min-height:44px;width:200px"><input type="checkbox" name="ok"> Aceito</label>
    <details><summary class="big">Mais</summary><a href="/escondido">Escondido</a></details>
    <a href="/fora" style="position:absolute;top:-60px">Saltar</a>
    <a href="/nada" style="display:none">Nada</a>`))
  expect(await targetFindings(page, '/teste', info)).toEqual([])
})

test('an exception allows only what it names, and says so', async ({ page }, info) => {
  await page.setContent(shell('<a class="seal" href="/x" style="display:inline-block;height:30px">Selo</a>'))
  // The list is empty since slice 82, so this test lends it an entry.
  EXCEPTIONS.push({ check: 'target-size', route: '/excepcao', selector: 'a.seal', reason: 'teste', fixedBy: 'teste' })
  try {
    expect(await targetFindings(page, '/teste', info)).toHaveLength(1)
    expect(await targetFindings(page, '/excepcao', info)).toEqual([])
  } finally {
    EXCEPTIONS.pop()
  }
  expect(info.annotations.some((a) => a.type === 'exception' && a.description?.includes('Selo'))).toBe(true)
})

test('a removed label is a serious axe violation', async ({ page }, info) => {
  await page.setContent(shell('<form><input type="text" name="nome"><button class="big">Enviar</button></form>'))
  const found = await axeFindings(page, '/teste', info)
  expect(found.some((f) => f.includes('label'))).toBe(true)
})

test('text below 4.5:1 is a serious axe violation', async ({ page }, info) => {
  await page.setContent(shell('<p style="color:#b0bac3">Já passou</p>'))
  const found = await axeFindings(page, '/teste', info)
  expect(found.some((f) => f.includes('color-contrast'))).toBe(true)
})

test('a page wider than the screen fails the horizontal scroll check', async ({ page }) => {
  await page.setContent(shell('<div class="wide" style="width:484px;height:10px"></div>'))
  const found = await overflowFindings(page)
  expect(found).toHaveLength(1)
  expect(found[0]).toContain('div.wide')
})
