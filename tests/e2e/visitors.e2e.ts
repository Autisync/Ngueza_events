import { expect, test } from '@playwright/test'
import { checkRoute, open, watchPage } from './support/checks'
import { HORIZONTE } from './support/personas'

/**
 * Visitor routes (slice 73, decision 5; ux-visitors.md V0), signed out, at
 * 390 × 844 and 1440 × 900 (the two visitor projects in
 * playwright.config.ts). The seeded data decides what each one shows:
 * Salão Horizonte is the only published salão in Talatona, its 15 Dec 2037
 * is taken by the seeded confirmed booking, and nothing public is in
 * Cazenga (Salão Central is pending). The home page's categories rail and
 * the category pages (slices 76 and 77) appear only for categories with
 * parceiros, so they too are the seed's: Eventos holds every seeded venue,
 * and Horizonte is the one salão in Talatona.
 */
const ROUTES: { name: string; path: string; shows: RegExp }[] = [
  { name: 'home', path: '/', shows: /Procurar para este dia[\s\S]*Explore por categoria/ },
  { name: 'search with results', path: '/procurar?categoria=saloes-de-festas&zona=talatona', shows: /Salão Horizonte/ },
  {
    name: 'search empty because the day is taken',
    path: '/procurar?categoria=saloes-de-festas&zona=talatona&data=2037-12-15',
    shows: /Sem disponibilidade nesse dia:\s*Salão Horizonte/,
  },
  { name: 'search with no match at all', path: '/procurar?categoria=saloes-de-festas&zona=cazenga', shows: /Ainda não temos parceiros aqui/ },
  { name: 'category page', path: '/categorias/eventos', shows: /Eventos[\s\S]*Salão Horizonte/ },
  {
    name: 'category in a município',
    path: '/categorias/saloes-de-festas/talatona',
    shows: /Salões de festas em Talatona[\s\S]*Salão Horizonte/,
  },
  { name: 'venue profile', path: `/fornecedor/${HORIZONTE.slug}`, shows: /Disponibilidade/ },
  { name: 'sign in for a business', path: '/entrar?next=/registar-negocio', shows: /para registar o seu negócio/ },
  { name: 'help', path: '/ajuda', shows: /Em que podemos ajudar/ },
]

for (const route of ROUTES) {
  test(`${route.name} (${route.path})`, async ({ page }, info) => {
    const watch = watchPage(page)
    await open(page, route.path)
    // The state the seed should produce, so a smoke pass means the right page.
    await expect(page.locator('main').first()).toContainText(route.shows)
    await checkRoute(page, new URL(route.path, 'http://x').pathname, info, watch)
  })
}
