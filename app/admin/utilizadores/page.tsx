import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { MIN_SEARCH, ROLES, STATUSES, isRole, isStatus, listUsers, parseCursor } from '@/lib/admin-users'
import { ROLE_LABEL, STATUS_LABEL, STATUS_TONE } from '@/lib/admin-user-labels'
import { formatSessionTime } from '@/lib/session-labels'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Utilizadores', robots: { index: false } }
export const dynamic = 'force-dynamic'

type Search = { q?: string; funcao?: string; estado?: string; depois?: string }

/** The list's own URL with these filters, and optionally a page cursor. */
function listHref(f: { q: string; role?: string; status?: string }, after?: string): string {
  const p = new URLSearchParams()
  if (f.q) p.set('q', f.q)
  if (f.role) p.set('funcao', f.role)
  if (f.status) p.set('estado', f.status)
  if (after) p.set('depois', after)
  const s = p.toString()
  return s ? `/admin/utilizadores?${s}` : '/admin/utilizadores'
}

/**
 * Every account (slice 40c): search, filters, newest first, keyset pages.
 * Server-rendered, no client JavaScript: the filters are a GET form and
 * "Seguinte" is a link carrying the last row's cursor.
 */
export default async function Utilizadores({ searchParams }: { searchParams: Promise<Search> }) {
  const profile = await adminProfile()
  const sp = await searchParams
  const q = (typeof sp.q === 'string' ? sp.q : '').trim().slice(0, 120)
  const role = isRole(sp.funcao) ? sp.funcao : undefined
  const status = isStatus(sp.estado) ? sp.estado : undefined
  const after = parseCursor(sp.depois) ? sp.depois : undefined
  const filters = { q, role, status }

  const [counts, page] = await Promise.all([
    queueCounts(profile.id),
    listUsers(profile, { q, role, status, after }),
  ])
  const shortQuery = q.length > 0 && q.length < MIN_SEARCH
  const filtered = Boolean((q.length >= MIN_SEARCH) || role || status)

  return (
    <main>
      <Chrome title="Utilizadores" active="utilizadores" counts={counts} />
      <div className={styles.wrap}>
        <div className={styles.card}>
          <form method="get" action="/admin/utilizadores" className={styles.filters} role="search">
            <label className={styles.field}>
              <span className={styles.label}>Procurar</span>
              <input className={styles.input} name="q" defaultValue={q} maxLength={120} type="search"
                     placeholder="Email, nome ou telefone" />
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Função</span>
              <select className={styles.select} name="funcao" defaultValue={role ?? ''}>
                <option value="">Todas</option>
                {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Estado</span>
              <select className={styles.select} name="estado" defaultValue={status ?? ''}>
                <option value="">Todos</option>
                {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </select>
            </label>
            <button className={styles.submit} type="submit">Procurar</button>
          </form>
          {shortQuery ? (
            <p className={styles.note} style={{ margin: '12px 0 0' }}>
              Escreva pelo menos {MIN_SEARCH} caracteres para procurar.
            </p>
          ) : null}
        </div>

        <div className={styles.card}>
          <h2>{after ? 'Contas (continuação)' : 'Contas'}</h2>
          <p className={styles.note}>As mais recentes primeiro. Abra uma conta para ver as sessões, as aceitações legais e a função.</p>
          {page.rows.length === 0 ? (
            <p className={styles.empty}>
              {filtered ? 'Nenhuma conta corresponde a esta procura.' : 'Ainda não há contas.'}
            </p>
          ) : (
            page.rows.map((u) => (
              <a className={styles.item} href={`/admin/utilizadores/${u.id}`} key={u.id}>
                <span className={styles.userHead}>
                  <strong>{u.fullName ?? u.email}</strong>
                  <span>
                    <span className={`${styles.pill} ${u.role === 'admin' ? styles.wait : styles.off}`}>
                      {ROLE_LABEL[u.role]}
                    </span>
                    <span className={`${styles.pill} ${styles[STATUS_TONE[u.status]]}`}>{STATUS_LABEL[u.status]}</span>
                  </span>
                </span>
                {u.fullName ? <span className={styles.meta}>{u.email}</span> : null}
                <span className={styles.meta}>
                  Criada a {formatSessionTime(u.createdAt)}
                  {' · '}
                  {u.lastSignInAt ? `Última entrada a ${formatSessionTime(u.lastSignInAt)}` : 'Nunca entrou'}
                </span>
              </a>
            ))
          )}
          {after || page.next ? (
            <nav className={styles.pager} aria-label="Páginas">
              {after ? (
                <a className={`${styles.btn} ${styles.mute} ${styles.linkBtn}`} href={listHref(filters)}>Primeira página</a>
              ) : <span />}
              {page.next ? (
                <a className={`${styles.btn} ${styles.mute} ${styles.linkBtn}`} href={listHref(filters, page.next)}>Seguinte</a>
              ) : null}
            </nav>
          ) : null}
        </div>
      </div>
    </main>
  )
}
