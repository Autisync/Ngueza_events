import { expect, test, type Page } from '@playwright/test'
import { checkRoute, open, watchPage } from './support/checks'
import { HORIZONTE, type PersonaName } from './support/personas'
import { signInAs, suiteData } from './support/session'

/**
 * Signed-in routes (slice 73, decision 5; ux-signed-in.md S0) at 390 × 844,
 * each as the person it is for, with the same checks as the visitor routes
 * and the facts slice 43c checked by hand (decision 7).
 */
type Route = { name: string; who: PersonaName; path: () => string; parceiro?: boolean }

const ROUTES: Route[] = [
  { name: 'client account', who: 'client', path: () => '/conta' },
  { name: 'client projecto', who: 'client', path: () => `/conta/projectos/${suiteData().projectId}` },
  { name: 'client booking', who: 'client', path: () => `/reservas/${suiteData().pendingBookingId}` },
  // One business: /painel lands on it (slice 43c).
  { name: 'parceiro overview', who: 'owner', path: () => '/painel', parceiro: true },
  { name: 'parceiro business', who: 'owner', path: () => `/painel/${HORIZONTE.id}`, parceiro: true },
  {
    name: 'parceiro pending request', who: 'owner', parceiro: true,
    path: () => `/painel/${HORIZONTE.id}/reservas/${suiteData().pendingBookingId}`,
  },
  // ADMIN_REQUIRE_MFA=1 (global-setup): the admin token carries aal2.
  { name: 'administration', who: 'admin', path: () => '/admin' },
]

/** Filled controls whose background is the green state colour (--bom).
 *  Green carries state only, never a primary action (43c, ux plan §3.1). */
async function greenFilledControls(page: Page): Promise<string[]> {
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

for (const route of ROUTES) {
  test(`${route.name} (${route.who})`, async ({ page, context }, info) => {
    await signInAs(context, route.who)
    const watch = watchPage(page)
    const path = route.path()
    await open(page, path)
    // Signed in for real: not bounced to /entrar or /conta/seguranca.
    expect(new URL(page.url()).pathname).not.toMatch(/^\/(entrar|conta\/seguranca|sessao-terminada)/)
    await checkRoute(page, new URL(page.url()).pathname, info, watch)
    expect(await greenFilledControls(page), 'no green-filled primary action').toEqual([])
    if (route.parceiro) {
      // Nothing is agreed while the request waits (43c).
      await expect(page.getByText('Total acordado')).toHaveCount(0)
    }
  })
}

test('pending request at 390px: deadline, Aceitar and Rejeitar in the first screen, above Pagamento', async ({ page, context }) => {
  await signInAs(context, 'owner')
  await open(page, `/painel/${HORIZONTE.id}/reservas/${suiteData().pendingBookingId}`)
  const viewport = page.viewportSize()!.height
  const box = async (locator: ReturnType<Page['locator']>) => {
    await expect(locator).toBeVisible()
    const b = (await locator.boundingBox())!
    return { top: b.y, bottom: b.y + b.height }
  }
  const facts = {
    deadline: await box(page.getByRole('status').filter({ hasText: 'Responda até' })),
    Aceitar: await box(page.getByRole('button', { name: 'Aceitar', exact: true })),
    Rejeitar: await box(page.getByRole('button', { name: 'Rejeitar', exact: true })),
  }
  // «Pagamento» shows once the request carries a price; a request made
  // through the form has none until the parceiro asks for payment, so the
  // order is asserted whenever the card is there.
  const payment = page.getByRole('heading', { name: 'Pagamento', exact: true })
  const paymentTop = (await payment.count()) ? (await box(payment)).top : Infinity
  for (const [what, b] of Object.entries(facts)) {
    expect(b.bottom, `${what} inside the first ${viewport}px`).toBeLessThanOrEqual(viewport)
    expect(b.bottom, `${what} above «Pagamento»`).toBeLessThanOrEqual(paymentTop)
  }
})
