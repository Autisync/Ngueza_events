import { expect, test, type Page } from '@playwright/test'
import pg from 'pg'
import { checkRoute, greenFilledControls, open, watchPage } from './support/checks'
import { assertLocalDatabase, assertLocalHost } from './support/guard'
import { HORIZONTE, PERSONAS } from './support/personas'
import { holdRun, makeQueueRows, removeQueueRows, type QueueRows } from './support/queue-rows'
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
    // Slice 92: one queue of everything that waits, each row leading to
    // the page that decides it.
    name: 'dashboard',
    path: () => '/admin',
    shows: async (page, q) => {
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^\d+ decis(ão|ões) à espera$/)
      await expect(page.getByRole('list', { name: 'À espera, por tipo' }).getByRole('link')).toHaveCount(6)
      await expect(page.getByRole('link', { name: `Analisar: ${q.pendingProviderName}` }))
        .toHaveAttribute('href', `/admin/fornecedores/${q.pendingProviderId}`)
      // No job has run on a fresh database: that is said above everything.
      await expect(page.getByRole('link', { name: 'Ver o estado do site' })).toHaveAttribute('href', '/admin/estado')
    },
  },
  {
    // Slice 83: the health card lists the public pages beside the jobs.
    name: 'site state',
    path: () => '/admin/estado',
    shows: async (page) => {
      const card = page.locator('div', { has: page.getByRole('heading', { level: 2, name: 'Tarefas agendadas e páginas públicas' }) }).last()
      for (const label of ['Página inicial', 'Pesquisa', 'Pesquisa com data', 'Dias livres mais próximos', 'Perfil de um parceiro']) {
        await expect(card.locator('div', { has: page.getByText(label, { exact: true }) }).last()).toContainText('OK')
      }
      await expect(page.locator('#interruptores').getByRole('button')).toHaveCount(3)
    },
  },
  {
    name: 'configuration',
    path: () => '/admin/configuracao',
    shows: async (page) => {
      await expect(page.getByRole('main').getByRole('list').last().getByRole('link')).toHaveCount(7)
    },
  },
  {
    name: 'project templates, one open',
    path: () => '/admin/modelos',
    shows: async (page) => {
      await page.getByRole('link', { name: 'Casamento', exact: true }).click()
      await expect(page).toHaveURL(/abrir=/)
      const need = page.locator('details', { hasText: 'Local da festa' }).first()
      await expect(need.getByLabel('Parte (%)')).toBeHidden()
      await need.locator('summary').click()
      await expect(need.getByLabel('Parte (%)')).toBeVisible()
    },
  },
  {
    name: 'categories, one vertical open',
    path: () => '/admin/categorias',
    shows: async (page) => {
      const folds = page.locator('details[name="vertical"]')
      await folds.nth(0).locator('summary').click()
      await folds.nth(1).locator('summary').click()
      await expect(folds.nth(0)).not.toHaveAttribute('open')
      await expect(folds.nth(1)).toHaveAttribute('open')
    },
  },
  {
    name: 'metrics',
    path: () => '/admin/metricas',
    shows: async (page) => {
      await expect(page.getByRole('heading', { level: 2, name: 'Da pesquisa à reserva, este mês' })).toBeVisible()
    },
  },
  {
    name: 'users',
    path: () => '/admin/utilizadores',
    shows: async (page) => { await expect(page.getByRole('link', { name: 'João Baptista' })).toBeVisible() },
  },
  {
    // The log in words: no column name, no stored code.
    name: 'audit log',
    path: () => '/admin/registo',
    shows: async (page) => {
      await expect(page.locator('#alteracoes')).toContainText('Verificação: Por submeter')
      const text = await page.getByRole('main').innerText()
      expect(text).not.toMatch(/verification_status|is_published|booking_\w+|support_request_new/)
    },
  },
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
      await expect(await parceiroRow(page, q.pendingProviderId)).toBeVisible()
      await expect(await parceiroRow(page, HORIZONTE.id)).toContainText('Verificado')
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
    shows: async (page, q) => {
      const card = page.locator('div', { has: page.locator(`input[name="hideId"][value="${q.hideId}"]`) }).last()
      await expect(card.getByRole('heading', { level: 2 })).toContainText(q.pendingProviderName)
      await expect(card.getByRole('link', { name: 'Abrir o parceiro →' }))
        .toHaveAttribute('href', `/admin/fornecedores/${q.pendingProviderId}`)
      await enabled(page, card, ['Repor'])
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
    // The console (§7.4): a client's email finds the client and their bookings.
    name: 'console, a client',
    path: () => '/admin/consola?q=joao.cliente',
    shows: async (page, q) => {
      await expect(page.locator('input[name="q"]')).toHaveValue('joao.cliente')
      await expect(page.locator(`a[href="/admin/utilizadores/${PERSONAS.client.id}"]`)).toBeVisible()
      await expect(page.locator(`a[href="/admin/consola/reserva/${q.paymentBookingId}"]`)).toBeVisible()
    },
  },
  {
    // …and a name finds the parceiros: the one in review and «DJ E2E».
    name: 'console, parceiros',
    path: () => '/admin/consola?q=E2E',
    shows: async (page, q) => {
      await expect(page.locator(`a[href="/admin/fornecedores/${q.pendingProviderId}"]`)).toContainText(q.pendingProviderName)
      await expect(page.locator(`a[href="/admin/fornecedores/${q.djProviderId}"]`)).toContainText(q.djProviderName)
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

/**
 * A parceiro's row under «Todos», which is every parceiro ten to a page
 * (slice 87): starts at the first page and turns them until the row shows.
 */
async function parceiroRow(page: Page, id: string) {
  const row = page.locator(`a[href="/admin/fornecedores/${id}"]`)
  await open(page, '/admin/fornecedores?estado=all')
  const next = page.getByRole('navigation', { name: 'Páginas de parceiros' }).getByRole('link', { name: 'Seguinte' })
  for (let turn = 0; turn < 40 && (await row.count()) === 0 && (await next.count()) > 0; turn++) {
    const before = page.url()
    await next.click()
    await expect(page).not.toHaveURL(before)
  }
  return row
}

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
  await expect(await parceiroRow(page, q.pendingProviderId)).toBeVisible()
})

// Two worktrees' gates may share a database (review of cd89be1). Another
// run starting while this one is going leaves this run's rows alone, but
// removes what a run that died left; and a run's teardown leaves nothing
// of its own, the team's email about its help request included.
test('another run on this database: this run keeps its rows, a dead run\'s are removed', async ({ page }) => {
  test.skip(page.viewportSize()!.width > 390, 'the database only')
  test.setTimeout(120_000)
  const q = runState().queues
  const connect = () => {
    assertLocalDatabase(process.env.DATABASE_URL)
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
    assertLocalHost(client.host)
    return client
  }
  const db = connect()
  await db.connect()
  const count = async (sql: string, ids: string[]) => Number((await db.query(sql, [ids])).rows[0].n)
  const rowsOf = async (r: QueueRows) => ({
    provider: await count('select count(*) as n from providers where id = any($1::uuid[])', [r.pendingProviderId]),
    paper: await count('select count(*) as n from provider_documents where id = any($1::uuid[])', [r.documentId]),
    report: await count('select count(*) as n from reports where id = any($1::uuid[])', [r.reportId]),
    hide: await count('select count(*) as n from content_hides where id = any($1::uuid[])', [r.hideId]),
    help: await count('select count(*) as n from support_requests where id = any($1::uuid[])', [r.helpRequestId]),
    email: await count(`select count(*) as n from notification_outbox
                         where kind = 'support_request_new' and context->>'support_request_id' = any($1::text[])`, [r.helpRequestId]),
  })
  const all = { provider: 1, paper: 1, report: 1, hide: 1, help: 1, email: 1 }
  const none = { provider: 0, paper: 0, report: 0, hide: 0, help: 0, email: 0 }
  try {
    // A run that dies after making its rows: its lock goes with its connection.
    const dead = await holdRun(connect())
    const deadRows = await makeQueueRows(db, dead.runId)
    await dead.release()
    // A run that starts now, while this one is going.
    const next = await holdRun(connect())
    try {
      const nextRows = await makeQueueRows(db, next.runId)
      expect(await rowsOf(q), 'this run\'s rows').toEqual(all)
      expect(await rowsOf(deadRows), 'the dead run\'s rows').toEqual(none)
      expect(await rowsOf(nextRows), 'the new run\'s rows').toEqual(all)
      await removeQueueRows(db, next.runId)
      expect(await rowsOf(nextRows), 'the new run\'s rows after its teardown').toEqual(none)
    } finally {
      await removeQueueRows(db, next.runId).catch(() => {})
      await next.release()
    }
    expect(await rowsOf(q), 'this run\'s rows').toEqual(all)
  } finally {
    await db.end()
  }
})
