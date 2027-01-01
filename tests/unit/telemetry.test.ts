import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  REDIRECT_PARAMS, SECRET_PARAMS, SECRET_ROUTES, redactTelemetry, redactUrl,
} from '@/lib/telemetry'

/**
 * Slice 58b: no secret in a URL reaches Vercel Analytics or Speed
 * Insights. Every route that carries one, as the browser would report it,
 * and a sweep of app/ that makes a new one fail here until it is classified.
 */

const SITE = 'https://ngueza.co.ao'
const TOKEN = 'a'.repeat(48)              // a newsletter token (24 random bytes, hex)
const REPORT = 'f'.repeat(64)             // a report confirmation token
const JWT = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln'

const leaks = (url: string | null) =>
  url !== null && [TOKEN, REPORT, JWT, 'r3fr3sh', 'pkce-code', 'ana@exemplo.ao', 'hashed'].some((s) => url.includes(s))

describe('redactUrl: every URL that carries a secret', () => {
  const cases: Array<[string, string, string]> = [
    ['newsletter confirmation link (path)',
      `${SITE}/confirmar/${TOKEN}`, `${SITE}/confirmar/[token]`],
    ['newsletter confirmation, after the button (path + result)',
      `${SITE}/confirmar/${TOKEN}?r=confirmed`, `${SITE}/confirmar/[token]?r=confirmed`],
    ['newsletter unsubscribe link (path)',
      `${SITE}/cancelar/${TOKEN}`, `${SITE}/cancelar/[token]`],
    ['newsletter unsubscribe, after the button',
      `${SITE}/cancelar/${TOKEN}?r=unsubscribed`, `${SITE}/cancelar/[token]?r=unsubscribed`],
    ['report confirmation link (query)',
      `${SITE}/denunciar/confirmar?token=${REPORT}`, `${SITE}/denunciar/confirmar?token=redacted`],
    ['report confirmation, after the button (doConfirmReport redirect)',
      `${SITE}/denunciar/confirmar?token=${REPORT}&r=confirmed`, `${SITE}/denunciar/confirmar?token=redacted&r=confirmed`],
    ['password recovery: the session in the fragment',
      `${SITE}/nova-palavra-passe#access_token=${JWT}&refresh_token=r3fr3sh&type=recovery`, `${SITE}/nova-palavra-passe`],
    ['password recovery with a PKCE code',
      `${SITE}/nova-palavra-passe?code=pkce-code`, `${SITE}/nova-palavra-passe?code=redacted`],
    ['Google sign-in callback: the session in the fragment',
      `${SITE}/auth/google?next=%2Fconta#access_token=${JWT}&refresh_token=r3fr3sh&provider_token=x`,
      `${SITE}/auth/google?next=%2Fconta`],
    ['Google sign-in callback with a code and state',
      `${SITE}/auth/google?code=pkce-code&state=abc`, `${SITE}/auth/google?code=redacted&state=redacted`],
    ['Google sign-in refused: the error stays, the fragment goes',
      `${SITE}/auth/google#error=access_denied&error_description=x`, `${SITE}/auth/google`],
    ['email confirmation landing on the site root (fragment)',
      `${SITE}/#access_token=${JWT}&refresh_token=r3fr3sh&type=signup`, `${SITE}/`],
    ['an OTP / magic-link token hash on any page',
      `${SITE}/entrar?token_hash=hashed&type=magiclink`, `${SITE}/entrar?token_hash=redacted&type=magiclink`],
    ['sign-in that returns to a report link (next carries the token)',
      `${SITE}/entrar?next=${encodeURIComponent(`/denunciar/confirmar?token=${REPORT}`)}`,
      `${SITE}/entrar?next=${encodeURIComponent('/denunciar/confirmar?token=redacted')}`],
    ['sign-up that returns to an unsubscribe link',
      `${SITE}/criar-conta?next=${encodeURIComponent(`/cancelar/${TOKEN}`)}`,
      `${SITE}/criar-conta?next=${encodeURIComponent('/cancelar/[token]')}`],
    ['an administrator searching the console by email',
      `${SITE}/admin/consola?q=ana@exemplo.ao`, `${SITE}/admin/consola`],
    ['an administrator paging users by a cursor',
      `${SITE}/admin/utilizadores?q=ana@exemplo.ao&depois=abc`, `${SITE}/admin/utilizadores`],
    ['an email in any query',
      `${SITE}/lista-de-espera?email=ana@exemplo.ao`, `${SITE}/lista-de-espera?email=redacted`],
    ['a parameter name in capitals',
      `${SITE}/denunciar/confirmar?TOKEN=${REPORT}`, `${SITE}/denunciar/confirmar?TOKEN=redacted`],
  ]

  for (const [name, input, expected] of cases) {
    it(name, () => {
      const out = redactUrl(input)
      expect(out).toBe(expected)
      expect(leaks(out)).toBe(false)
    })
  }

  it('leaves URLs with no secret as they were, apart from the fragment', () => {
    for (const url of [
      `${SITE}/`,
      `${SITE}/procurar?categoria=saloes&zona=talatona&data=2026-12-15`,
      `${SITE}/fornecedor/salao-horizonte?mes=2026-12&data=2026-12-15`,
      `${SITE}/reservas/80000000-0000-0000-0000-000000000001?novo=1`,
      `${SITE}/painel/50000000-0000-0000-0000-000000000001/reservas`,
      `${SITE}/denunciar?tipo=fornecedor&id=50000000-0000-0000-0000-000000000001&r=pendente`,
      `${SITE}/confirmar`,
    ]) {
      expect(redactUrl(url)).toBe(url)
    }
    expect(redactUrl(`${SITE}/ajuda?assunto=reserva#contacto`)).toBe(`${SITE}/ajuda?assunto=reserva`)
  })

  it('sends nothing for a URL it cannot read, and stops at deep nesting', () => {
    expect(redactUrl('not a url')).toBeNull()
    let next = `/denunciar/confirmar?token=${REPORT}`
    for (let i = 0; i < 6; i++) next = `/entrar?next=${encodeURIComponent(next)}`
    expect(leaks(redactUrl(`${SITE}${next}`))).toBe(false)
  })

  it('is what both Analytics and Speed Insights send (beforeSend)', () => {
    expect(redactTelemetry({ type: 'pageview' as const, url: `${SITE}/cancelar/${TOKEN}` }))
      .toEqual({ type: 'pageview', url: `${SITE}/cancelar/[token]` })
    expect(redactTelemetry({ type: 'vital' as const, url: `${SITE}/confirmar/${TOKEN}`, route: '/confirmar/[token]' }))
      .toEqual({ type: 'vital', url: `${SITE}/confirmar/[token]`, route: '/confirmar/[token]' })
    expect(redactTelemetry({ type: 'event' as const, url: 'nonsense' })).toBeNull()
  })
})

// ---- the sweep: every route and parameter in app/ is classified ---------------

const ROOT = join(__dirname, '..', '..')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}

/** Dynamic segments that name a record, not a secret: an id or slug that
 *  reveals nothing without the session RLS checks. */
const PUBLIC_DYNAMIC_ROUTES = new Set([
  '/fornecedor/[slug]',                       // public listing
  '/categorias/[slug]',                       // public category page (slice 77)
  '/categorias/[slug]/[zona]',                // public category-in-a-zone page
  '/reservas/[id]',                           // a booking: its parties only (RLS)
  '/conta/projectos/[id]',                    // the owner's project (RLS)
  '/painel/[providerId]',                     // the supplier's own dashboard (RLS)
  '/painel/[providerId]/cancelamento',
  '/painel/[providerId]/pedidos',
  '/painel/[providerId]/avaliacoes',
  '/painel/[providerId]/fotos',
  '/painel/[providerId]/reservas',
  '/painel/[providerId]/reservas/[bookingId]',
  '/painel/[providerId]/horario',
  '/painel/[providerId]/calendario',
  '/painel/[providerId]/servicos',
  '/painel/[providerId]/espacos',
  '/painel/[providerId]/documentos',
  '/painel/[providerId]/dados',
  '/api/contacto/[providerId]',               // a route handler, not a page view
  '/admin/fornecedores/[providerId]',         // administrators only
  '/admin/localizacoes/[id]',
  '/admin/categorias/[id]',
  '/admin/utilizadores/[id]',
  '/admin/legal/[kind]',
  '/admin/consola/reserva/[id]',
  '/admin/subscricoes/[providerId]',
])

/** Query parameters the code writes whose values are no secret: page
 *  state, ids, flags, results, or parameters of another service's URL. */
const PUBLIC_PARAMS = new Set([
  'abrir',                           // which project template is unfolded (slice 92)
  'pagina', 'avisos', 'decididas',   // page numbers of a list (slices 87, 88)
  'a', 'aplicada', 'arquivado', 'arquivados', 'assunto', 'atualizado', 'avaliado', 'bloqueado', 'canal',
  'categoria', 'comodidade', 'confirmar', 'data', 'days', 'denuncia', 'depois', 'editar', 'enviado', 'erro',
  'error_description', 'espaco', 'estado', 'factor', 'feito', 'guardado', 'historico', 'id',
  'linha', 'mes', 'modelo', 'n', 'novidades', 'novo', 'oferta', 'ordem', 'para', 'passo', 'pedir', 'proposta', 'publicado',
  'publicar', 'r', 'ref', 'sessoes', 'submetido', 'terminadas', 'tipo', 'todos', 'ver', 'verificados', 'versao', 'zona',
  // «Horário e ausências» (slice 59a): an offering's id, an ISO weekday,
  // the time off just added (the owner's, under RLS).
  'servico', 'dia', 'nova',
  // A business just registered with pre-filled hours (slice 59d): a flag.
  'horario',
  // Other services' URLs: Google Maps, WhatsApp, mailto, Supabase Auth.
  'api', 'query', 'text', 'subject', 'grant_type', 'provider', 'scope',
])

describe('the sweep of app/', () => {
  it('classifies every dynamic route segment as secret or not', () => {
    const routes = new Set<string>()
    for (const file of walk(join(ROOT, 'app'))) {
      if (!/\/(page|route)\.tsx?$/.test(file)) continue
      const route = '/' + relative(join(ROOT, 'app'), file).split('/').slice(0, -1)
        .filter((s) => !/^\(.*\)$/.test(s)).join('/')
      if (route.includes('[')) routes.add(route)
    }
    const secret = new Set<string>(SECRET_ROUTES)
    const unclassified = [...routes].filter((r) => !secret.has(r) && !PUBLIC_DYNAMIC_ROUTES.has(r))
    expect(unclassified, 'add each to SECRET_ROUTES (lib/telemetry.ts) or PUBLIC_DYNAMIC_ROUTES here').toEqual([])
    for (const r of SECRET_ROUTES) expect(routes.has(r), `${r} no longer exists`).toBe(true)
  })

  it('classifies every query parameter the code writes as secret, redirect or not', () => {
    const names = new Set<string>()
    for (const file of [...walk(join(ROOT, 'app')), ...walk(join(ROOT, 'lib'))]) {
      if (!/\.tsx?$/.test(file)) continue
      for (const m of readFileSync(file, 'utf8').matchAll(/[?&]([a-z_]+)=/g)) names.add(m[1]!)
    }
    const unclassified = [...names].filter((n) => !SECRET_PARAMS.has(n) && !REDIRECT_PARAMS.has(n) && !PUBLIC_PARAMS.has(n))
    expect(unclassified, 'add each to SECRET_PARAMS / REDIRECT_PARAMS (lib/telemetry.ts) or PUBLIC_PARAMS here').toEqual([])
    // The ones this slice is about are still written somewhere, and redacted.
    for (const n of ['token', 'next']) expect(names.has(n)).toBe(true)
  })

  it('the root layout sends analytics only through the redacting wrapper', () => {
    const layout = readFileSync(join(ROOT, 'app', 'layout.tsx'), 'utf8')
    expect(layout).not.toMatch(/@vercel\/(analytics|speed-insights)/)
    expect(layout).toContain('<Telemetry />')
    const wrapper = readFileSync(join(ROOT, 'app', 'TelemetryScripts.tsx'), 'utf8')
    expect(wrapper).toContain('<Analytics beforeSend={redactTelemetry} />')
    expect(wrapper).toContain('<SpeedInsights beforeSend={redactTelemetry} />')
    // Nothing else in app/ mounts them without the redaction.
    const others = walk(join(ROOT, 'app')).filter((f) => /\.tsx?$/.test(f) && !/Telemetry(Scripts)?\.tsx$/.test(f))
      .filter((f) => /@vercel\/(analytics|speed-insights)/.test(readFileSync(f, 'utf8')))
    expect(others).toEqual([])
  })
})
