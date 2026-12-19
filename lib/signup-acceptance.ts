/**
 * The one-time acceptance screen (slice 41c, 0065). Pure: no database, no
 * cookies, so the rules about who sees it and where it sends them are
 * unit-tested on their own, and importable from anywhere.
 *
 * Every account must have accepted the Termos de Utilização and the
 * Política de Privacidade and stated it is 18 or over. The email sign-up
 * form records all three; an account created with Google (or before this
 * slice) records them on ACCEPTANCE_PATH, once, before anything else works.
 * The database says what is missing (signup_requirements_missing) and
 * refuses the key writes until then (require_signup_acceptance).
 */

import { safeNext } from '@/lib/safe'

/** What an account may still lack, in the order the database returns it. */
export const SIGNUP_REQUIREMENTS = ['terms', 'privacy', 'age'] as const
export type SignupRequirement = (typeof SIGNUP_REQUIREMENTS)[number]

export const ACCEPTANCE_PATH = '/aceitar-termos'

/** The database's text[] (node-postgres parses it into string[]), kept to the known values. */
export function parseMissing(raw: unknown): SignupRequirement[] {
  if (!Array.isArray(raw)) return []
  return SIGNUP_REQUIREMENTS.filter((r) => raw.includes(r))
}

/**
 * Whether this account must see the screen. Administrators never do: they
 * are NGUEZA's staff accounts, and the console must not stop behind a
 * marketplace screen (the database exempts them too).
 */
export function needsAcceptance(role: string, missing: readonly SignupRequirement[]): boolean {
  return role !== 'admin' && missing.length > 0
}

/**
 * Pages an account that has not yet accepted may still open: the screen
 * itself; the documents it asks them to accept, which they must be able to
 * read first; help; and the steps of signing in and out. Everything else
 * sends them to the screen. Pages only: a server action is refused by
 * currentProfile() whatever page it was posted from, because the path of a
 * POST is the caller's to choose.
 */
const EXEMPT = [
  ACCEPTANCE_PATH,
  '/termos', '/privacidade', '/cancelamento', '/condicoes-fornecedores', '/cookies', '/regras-de-conteudo',
  '/ajuda',
  '/auth/google', '/sair', '/sessao-terminada', '/nova-palavra-passe',
]

export function isAcceptanceExempt(path: string): boolean {
  return EXEMPT.some((p) => path === p || path.startsWith(`${p}/`))
}

/**
 * The screen, with where to go afterwards. `next` is the page they were
 * going to, query and fragment included (a supplier's page with the day
 * they picked on its calendar), made safe here: never another site, and
 * never the screen itself.
 */
export function acceptancePath(next: unknown): string {
  const target = acceptanceNext(next)
  return target === DEFAULT_NEXT ? ACCEPTANCE_PATH : `${ACCEPTANCE_PATH}?next=${encodeURIComponent(target)}`
}

const DEFAULT_NEXT = '/conta'

/** Sign-in pages carry their own destination; after the screen, that is where to go. */
const SIGN_IN_PAGES = ['/entrar', '/criar-conta']

/** Where the screen sends them once they accept: `next`, if safe and not the screen itself. */
export function acceptanceNext(next: unknown): string {
  const target = safeNext(next, DEFAULT_NEXT)
  const [path] = target.split(/[?#]/) as [string]
  if (path === ACCEPTANCE_PATH || path.startsWith('/api/')) return DEFAULT_NEXT
  if (SIGN_IN_PAGES.includes(path)) {
    // /entrar?next=/reservas, reached signed in: straight to /reservas.
    const inner = new URLSearchParams(target.slice(path.length).split('#')[0]).get('next')
    return inner && !SIGN_IN_PAGES.includes(inner.split(/[?#]/)[0]!) ? acceptanceNext(inner) : DEFAULT_NEXT
  }
  return target
}

/** The words the one checkbox says, for what is missing: the email sign-up's own, when everything is. */
export function acceptanceParts(missing: readonly SignupRequirement[]): { age: boolean; documents: boolean } {
  return {
    age: missing.includes('age'),
    documents: missing.includes('terms') || missing.includes('privacy'),
  }
}
