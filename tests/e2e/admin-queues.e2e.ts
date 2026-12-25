import { expect, test, type Page } from '@playwright/test'
import { checkRoute, greenFilledControls, open, watchPage } from './support/checks'
import { HORIZONTE } from './support/personas'
import type { QueueRows } from './support/queue-rows'
import { runState } from './support/run'
import { signInAs } from './support/session'

/**
 * The administrator's queue pages (slice 73, added for A1's screens,
 * ux-signed-in.md §7 and §8), as the seeded administrator on a session
 * with a second factor (ADMIN_REQUIRE_MFA=1), at 390 × 844 and 1440 × 900
 * (the signed-in projects), with every check the other signed-in routes
 * get. Each queue holds a row global-setup put there
 * (support/queue-rows.ts), so the page is tested with something to
 * decide, not only its empty state; two empty states are tested too,
 * reached through the keyset cursor past the last row.
 *
 * Beyond the generic checks, one fact per page: the row is listed and its
 * decision is within reach (visible and enabled). Nothing here clicks a
 * decision; the only click is a filter, which is a link.
 */
type Route = { name: string; path: (q: QueueRows) => string; shows: (page: Page, q: QueueRows) => Promise<void> }

/** Past every row: the keyset cursor of a row created on the last day of 2099. */
const PAST_THE_END = '2099-12-31T00:00:00.000000Z'

const enabled = async (page: Page, scope: ReturnType<Page['locator']>, names: string[]) => {
  for (const name of names) await expect(scope.getByRole('button', { name, exact: true })).toBeEnabled()
}

const ROUTES: Route[] = [
  {
    name: 'verification queue',
    path: () => '/admin/fornecedores',
    shows: async (page, q) => {
      const row = page.locator(`a[href="/admin/fornecedores/${q.pendingProviderId}"]`)
      await expect(row).toContainText(q.pendingProviderName)
      await expect(row).toContainText('1 documento')
      await expect(page.getByRole('link', { name: 'Em análise', exact: true })).toHaveAttribute('aria-current', 'page')
    },
  },
  {
    // The state filter: every parceiro, the pending one with the verified.
    name: 'verification queue, filter «Todos»',
    path: () => '/admin/fornecedores?estado=all',
    shows: async (page, q) => {
      await expect(page.getByRole('link', { name: 'Todos', exact: true })).toHaveAttribute('aria-current', 'page')
      await expect(page.locator(`a[href="/admin/fornecedores/${q.pendingProviderId}"]`)).toBeVisible()
      await expect(page.locator(`a[href="/admin/fornecedores/${HORIZONTE.id}"]`)).toContainText('Verificado')
    },
  },
  {
    name: 'parceiro under review',
    path: (q) => `/admin/fornecedores/${q.pendingProviderId}`,
    shows: async (page) => {
      const doc = page.locator('#documentos > div', { hasText: 'bilhete-de-identidade.pdf' })
      await expect(doc).toContainText('Por rever')
      await enabled(page, doc, ['Aceitar', 'Rejeitar'])
    },
  },
  {
    name: 'payment proofs',
    path: () => '/admin/pagamentos',
    shows: async (page, q) => {
      // The innermost block holding both its decisions and its reference: the card.
      const card = page.locator('div', { has: page.locator(`input[name="paymentId"][value="${q.paymentId}"]`) })
        .filter({ hasText: `Referência: ${q.paymentReference}` }).last()
      await expect(card).toContainText(q.djProviderName)
      await enabled(page, card, ['Plausível', 'Rejeitar'])
    },
  },
  {
    name: 'reports',
    path: () => '/admin/denuncias',
    shows: async (page, q) => {
      const card = page.locator(`#denuncia-${q.reportId}`)
      await expect(card).toContainText(q.pendingProviderName)
      await enabled(page, card, ['Confirmar denúncia', 'Arquivar'])
    },
  },
  {
    name: 'reports, none after the last',
    path: () => `/admin/denuncias?depois=${encodeURIComponent(`${PAST_THE_END}|ffffffff-ffff-ffff-ffff-ffffffffffff`)}`,
    shows: async (page) => {
      await expect(page.getByText('Não há mais denúncias abertas depois destas.')).toBeVisible()
    },
  },
  {
    name: 'hidden content',
    path: () => '/admin/denuncias/escondidos',
    shows: async (page) => {
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    },
  },
  {
    name: 'help requests',
    path: () => '/admin/apoio',
    shows: async (page, q) => {
      const request = page.locator('form', { has: page.locator(`input[name="requestId"][value="${q.helpRequestId}"]`) })
      await expect(page.getByText(q.helpMessage)).toBeVisible()
      await enabled(page, request, ['Marcar como resolvido'])
    },
  },
  {
    name: 'document rules',
    path: () => '/admin/documentos',
    shows: async (page) => {
      // «Em análise com documentos por aceitar» counts the pending parceiro.
      const waiting = page.locator('a[href="/admin/fornecedores?estado=pending"]')
      expect(Number(await waiting.textContent())).toBeGreaterThanOrEqual(1)
      await enabled(page, page.locator('#pedidos'), ['Ver quem abrange'])
    },
  },
  {
    name: 'cancellation flags',
    path: () => '/admin/cancelamentos',
    shows: async (page, q) => {
      const flag = page.locator('div', { has: page.locator(`input[name="flagId"][value="${q.flagId}"]`) }).last()
      await expect(flag.getByRole('link', { name: q.djProviderName })).toHaveAttribute('href', `/admin/fornecedores/${q.djProviderId}`)
      await expect(flag.locator(`a[href="/admin/consola/reserva/${q.cancelledBookingId}#cronologia"]`)).toBeVisible()
      await enabled(page, flag, ['Marcar como revisto'])
    },
  },
  {
    name: 'cancellation flags, none after the last',
    path: () => `/admin/cancelamentos?depois=${encodeURIComponent(`${PAST_THE_END}|999999999`)}`,
    shows: async (page) => {
      await expect(page.getByText('Nada por rever.')).toBeVisible()
    },
  },
  {
    name: 'a flagged cancellation’s booking',
    path: (q) => `/admin/consola/reserva/${q.cancelledBookingId}`,
    shows: async (page, q) => {
      await expect(page.getByRole('heading', { level: 2, name: 'Cancelada pelo parceiro' })).toBeVisible()
      await expect(page.getByRole('link', { name: q.djProviderName })).toHaveAttribute('href', `/admin/fornecedores/${q.djProviderId}`)
    },
  },
  {
    name: 'subscriptions',
    path: () => '/admin/subscricoes',
    shows: async (page) => {
      await expect(page.locator('#parceiros').getByRole('link', { name: 'Todos', exact: true })).toHaveAttribute('aria-current', 'page')
      await expect(page.locator(`a[href="/admin/subscricoes/${HORIZONTE.id}"]`)).toContainText(HORIZONTE.name)
    },
  },
  {
    name: 'a business’s subscription',
    path: () => `/admin/subscricoes/${HORIZONTE.id}`,
    shows: async (page) => {
      await expect(page.getByRole('heading', { level: 2, name: HORIZONTE.name })).toBeVisible()
      await expect(page.getByRole('combobox', { name: 'Plano' })).toBeEnabled()
      await enabled(page, page.locator('#plano'), ['Guardar'])
    },
  },
]

for (const route of ROUTES) {
  test(`${route.name} (admin)`, async ({ page, context }, info) => {
    const q = runState().queues
    await signInAs(context, 'admin')
    const watch = watchPage(page)
    await open(page, route.path(q))
    // Through the MFA gate, not bounced to /entrar or /conta/seguranca.
    expect(new URL(page.url()).pathname).toMatch(/^\/admin/)
    await checkRoute(page, new URL(page.url()).pathname, info, watch)
    expect(await greenFilledControls(page), 'no green-filled primary action').toEqual([])
    await route.shows(page, q)
  })
}

// The filter is a link: following one lands on its state, and the row the
// queue holds is still there under «Todos».
test('verification queue: the state filter leads to its state', async ({ page, context }) => {
  test.skip(page.viewportSize()!.width > 390, 'one width is enough for a link')
  const q = runState().queues
  await signInAs(context, 'admin')
  await open(page, '/admin/fornecedores')
  await page.getByRole('link', { name: 'Verificados', exact: true }).click()
  await expect(page).toHaveURL(/estado=verified$/)
  await expect(page.locator(`a[href="/admin/fornecedores/${q.pendingProviderId}"]`)).toHaveCount(0)
  await page.getByRole('link', { name: 'Todos', exact: true }).click()
  await expect(page).toHaveURL(/estado=all$/)
  await expect(page.locator(`a[href="/admin/fornecedores/${q.pendingProviderId}"]`)).toBeVisible()
})
