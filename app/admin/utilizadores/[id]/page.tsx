import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { adminProfile } from '../../guard'
import { queueCounts } from '@/lib/admin'
import { ACCEPTANCE_LIMIT, ROLE_REFUSALS, isRole, roleChoices, userDetail, type RoleRefusal } from '@/lib/admin-users'
import {
  ACCOUNT_STATUS_REFUSAL_MESSAGE, LEGAL_CONTEXT_LABEL, LEGAL_KIND_LABEL, ROLE_ACTION, ROLE_LABEL, ROLE_REFUSAL_MESSAGE,
  STATUS_LABEL, STATUS_TONE, countLabel, isAccountStatusRefusal,
} from '@/lib/admin-user-labels'
import { SESSION_LIST_LIMIT, adminUserSessions } from '@/lib/sessions'
import { activityLabel, deviceLabel, formatSessionTime, maskIp } from '@/lib/session-labels'
import { isUuid } from '@/lib/safe'
import { Chrome } from '../../Chrome'
import styles from '../../admin.module.css'
import { doEndUserSessions, doSetRole, doSetUserStatus } from '../actions'
import { AccountStatusForm } from '../../AccountStatusForm'

export const metadata: Metadata = { title: 'Utilizador', robots: { index: false } }
export const dynamic = 'force-dynamic'

const VERIFICATION_LABEL: Record<string, string> = {
  unverified: 'Por submeter', pending: 'Em análise', verified: 'Verificado',
  rejected: 'Rejeitado', suspended: 'Suspenso',
}

/**
 * One account, for administrators (slice 40c): who it is, what it has
 * done, what it accepted, where it is signed in, and its role. Every
 * action is a form posting to a server action; the ones that cannot be
 * undone by a click (a role, ending sessions) first open a confirmation
 * step on this page (?confirmar=…). No client JavaScript.
 */
export default async function Utilizador({
  params, searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ feito?: string; erro?: string; n?: string; confirmar?: string }>
}) {
  const profile = await adminProfile()
  const { id } = await params
  if (!isUuid(id)) notFound()
  const flags = await searchParams
  const [counts, user] = await Promise.all([queueCounts(profile.id), userDetail(profile, id)])
  if (!user) notFound()
  // Looking at someone else's sessions is recorded in audit_log (0059).
  const sessions = await adminUserSessions(profile, id)

  const self = user.id === profile.id
  const choices = roleChoices(user, profile.id)
  const confirmRole = isRole(flags.confirmar) && choices.includes(flags.confirmar) ? flags.confirmar : null
  const confirmSessions = flags.confirmar === 'sessoes' && !self && sessions.length > 0
  const refusal = (ROLE_REFUSALS as readonly string[]).includes(flags.erro ?? '') ? (flags.erro as RoleRefusal) : null
  const statusRefusal = flags.erro?.startsWith('conta_') ? flags.erro.slice('conta_'.length) : null
  const n = Number.parseInt(flags.n ?? '', 10) || 0
  const now = new Date()
  const here = `/admin/utilizadores/${user.id}`

  const done =
    flags.feito === 'funcao' ? `Função alterada para ${ROLE_LABEL[user.role]}. As sessões desta conta foram terminadas.`
    : flags.feito === 'estado'
      ? user.status === 'suspended'
        ? 'Conta suspensa. A pessoa recebe um email com o motivo e com a forma de contestar.'
        : 'Conta reactivada. A pessoa recebe um email a dizer que pode voltar a entrar.'
    : flags.feito === 'sessoes'
      ? n === 0 ? 'Não havia sessões abertas. Fica registado na mesma.'
        : n === 1 ? 'Terminámos 1 sessão. Esse dispositivo terá de entrar novamente.'
        : `Terminámos ${n} sessões. Esses dispositivos terão de entrar novamente.`
    : null

  return (
    <main>
      <Chrome title={user.fullName ?? user.email} active="utilizadores" counts={counts} />
      <div className={styles.wrap}>
        <p style={{ margin: '0 0 14px' }}><a href="/admin/utilizadores">← Todos os utilizadores</a></p>
        {done ? <p className={styles.alert} role="status">{done}</p> : null}
        {refusal ? (
          <p className={`${styles.alert} ${styles.alertBad}`} role="alert">
            Não foi possível alterar a função. {ROLE_REFUSAL_MESSAGE[refusal]}
          </p>
        ) : null}

        <div className={styles.card}>
          <h2>Conta</h2>
          <dl className={styles.facts}>
            <dt>Email</dt><dd>{user.email}{user.emailVerified ? ' · confirmado' : ' · por confirmar'}</dd>
            <dt>Nome</dt><dd>{user.fullName ?? '—'}</dd>
            <dt>Telefone</dt><dd>{user.phone ? `${user.phone}${user.phoneVerified ? ' · verificado' : ''}` : '—'}</dd>
            <dt>Função</dt><dd>{ROLE_LABEL[user.role]}</dd>
            <dt>Estado</dt>
            <dd>
              <span className={`${styles.pill} ${styles[STATUS_TONE[user.status]]}`} style={{ marginTop: 0 }}>
                {STATUS_LABEL[user.status]}
              </span>
              {user.deletedAt ? ` a ${formatSessionTime(user.deletedAt)}` : null}
            </dd>
            <dt>Criada</dt><dd>{formatSessionTime(user.createdAt)}</dd>
            <dt>Última entrada</dt><dd>{user.lastSignInAt ? formatSessionTime(user.lastSignInAt) : 'Nunca entrou'}</dd>
          </dl>
          <div className={styles.stats} style={{ marginTop: 16 }}>
            <div className={styles.stat}>
              <span className={styles.n}>{user.bookingsAsClient}</span>
              <span className={styles.label}>Reservas como cliente</span>
            </div>
            <div className={styles.stat}>
              <span className={styles.n}>{user.suppliersOwned}</span>
              <span className={styles.label}>Fornecedores</span>
            </div>
            <div className={styles.stat}>
              <span className={styles.n}>{user.reviewsWritten}</span>
              <span className={styles.label}>Avaliações escritas</span>
            </div>
          </div>
        </div>

        <div className={styles.card} id="estado">
          <h2>Suspensão</h2>
          {isAccountStatusRefusal(statusRefusal) ? (
            <p className={`${styles.alert} ${styles.alertBad}`} role="alert">
              Não foi possível alterar o estado da conta. {ACCOUNT_STATUS_REFUSAL_MESSAGE[statusRefusal]}
            </p>
          ) : null}
          {self ? (
            <p className={styles.note} style={{ margin: 0 }}>
              Esta é a sua conta. Só outro administrador a pode suspender.
            </p>
          ) : (
            <AccountStatusForm action={doSetUserStatus} hidden={{ userId: user.id }}
                               status={user.status} reason={user.suspensionReason}
                               open={statusRefusal === 'reason'} />
          )}
        </div>

        <div className={styles.card}>
          <h2>Fornecedores</h2>
          {user.suppliers.length === 0 ? (
            <p className={styles.note}>Esta conta não tem fornecedores.</p>
          ) : (
            <>
              {user.suppliers.map((s) => (
                <div className={`${styles.row} ${styles.rowWrap}`} key={s.id}>
                  <span><a href={`/admin/fornecedores/${s.id}`}><b>{s.name}</b></a> · /fornecedor/{s.slug}</span>
                  <span>
                    {VERIFICATION_LABEL[s.verificationStatus] ?? s.verificationStatus}
                    {' · '}<a href={`/admin/fornecedores/${s.id}#conta`}>Conta do responsável</a>
                  </span>
                </div>
              ))}
              {user.suppliersOwned > user.suppliers.length ? (
                <p className={styles.note} style={{ margin: '10px 0 0' }}>
                  E mais {user.suppliersOwned - user.suppliers.length}.
                </p>
              ) : null}
            </>
          )}
        </div>

        <div className={styles.card} id="funcao">
          <h2>Função</h2>
          <p className={styles.note}>
            Actualmente: <b>{ROLE_LABEL[user.role]}</b>. Atribuir ou retirar a função de administrador
            termina todas as sessões desta conta e fica no registo de alterações com o seu nome.
          </p>
          {self ? (
            <p className={styles.note} style={{ margin: 0 }}>
              Esta é a sua conta. Só outro administrador pode alterar a sua função.
            </p>
          ) : choices.length === 0 ? (
            <p className={styles.note} style={{ margin: 0 }}>
              {user.status === 'active' ? 'Não há alterações de função disponíveis para esta conta.'
                : 'Uma conta suspensa ou eliminada não pode ser administradora.'}
            </p>
          ) : profile.aal !== 'aal2' ? (
            <p className={styles.note} style={{ margin: 0 }}>
              {ROLE_REFUSAL_MESSAGE.aal2}{' '}
              <a href={`/conta/seguranca?next=${encodeURIComponent(here)}`}>Verificação em dois passos</a>
            </p>
          ) : confirmRole ? (
            <div className={styles.confirmBox}>
              <p>
                {confirmRole === 'admin'
                  ? <>Tornar <b>{user.fullName ?? user.email}</b> administrador? Passa a poder ver e decidir tudo
                      na administração, incluindo atribuir esta função a outras pessoas.</>
                  : <>Retirar a função de administrador a <b>{user.fullName ?? user.email}</b>? Passa a
                      {' '}{ROLE_LABEL[confirmRole].toLowerCase()} e perde o acesso à administração.</>}
                {' '}Todas as sessões desta conta terminam.
              </p>
              <form action={doSetRole} className={styles.actions}>
                <input type="hidden" name="userId" value={user.id} />
                <input type="hidden" name="role" value={confirmRole} />
                <button className={`${styles.btn} ${confirmRole === 'admin' ? styles.go : styles.no}`} type="submit">
                  Confirmar
                </button>
                <a className={`${styles.btn} ${styles.mute} ${styles.linkBtn}`} href={`${here}#funcao`}>Cancelar</a>
              </form>
            </div>
          ) : (
            <div className={styles.actions}>
              {choices.map((r) => (
                <a key={r} className={`${styles.btn} ${r === 'admin' ? styles.mute : styles.no} ${styles.linkBtn}`}
                   href={`${here}?confirmar=${r}#funcao`}>
                  {ROLE_ACTION[r]}
                </a>
              ))}
            </div>
          )}
        </div>

        <div className={styles.card} id="sessoes">
          <h2>Sessões ({sessions.length >= SESSION_LIST_LIMIT ? `${SESSION_LIST_LIMIT}+` : sessions.length})</h2>
          <p className={styles.note}>
            Os dispositivos com sessão iniciada nesta conta. Consultar esta lista fica registado.
          </p>
          {sessions.length === 0 ? (
            <p className={styles.empty}>Nenhuma sessão aberta.</p>
          ) : (
            sessions.map((s) => {
              const ip = maskIp(s.ip)
              return (
                <div className={`${styles.row} ${styles.rowWrap}`} key={s.id}>
                  <span>
                    <b>{deviceLabel(s.userAgent)}</b>
                    {s.isCurrent ? ' · esta sessão' : ''}
                    {ip ? ` · IP ${ip}` : ''}
                    {s.aal === 'aal2' ? ' · dois passos' : ''}
                  </span>
                  <span>
                    Entrou a {formatSessionTime(s.createdAt)} · {activityLabel(s.lastActiveAt, now)}
                  </span>
                </div>
              )
            })
          )}
          {self ? (
            <p className={styles.note} style={{ margin: '12px 0 0' }}>
              As suas próprias sessões terminam-se em <a href="/conta/sessoes">Sessões e dispositivos</a>.
            </p>
          ) : sessions.length === 0 ? null : confirmSessions ? (
            <div className={styles.confirmBox}>
              <p>
                {sessions.length >= SESSION_LIST_LIMIT
                  ? <>Terminar todas as sessões ({SESSION_LIST_LIMIT} ou mais) de <b>{user.fullName ?? user.email}</b>?</>
                  : <>Terminar {countLabel(sessions.length, 'sessão', 'sessões')} de <b>{user.fullName ?? user.email}</b>?</>}
                {' '}Todos os dispositivos desta conta terão de entrar novamente. Fica registado com o seu nome.
              </p>
              <form action={doEndUserSessions} className={styles.actions}>
                <input type="hidden" name="userId" value={user.id} />
                <button className={`${styles.btn} ${styles.no}`} type="submit">Confirmar</button>
                <a className={`${styles.btn} ${styles.mute} ${styles.linkBtn}`} href={`${here}#sessoes`}>Cancelar</a>
              </form>
            </div>
          ) : (
            <div className={styles.actions} style={{ marginTop: 12 }}>
              <a className={`${styles.btn} ${styles.no} ${styles.linkBtn}`} href={`${here}?confirmar=sessoes#sessoes`}>
                Terminar todas as sessões
              </a>
            </div>
          )}
        </div>

        <div className={styles.card}>
          <h2>Aceitações legais</h2>
          <p className={styles.note}>
            Que versão de cada documento esta conta aceitou, quando e em que momento.
            {user.acceptances.length >= ACCEPTANCE_LIMIT ? ` Mostram-se as ${ACCEPTANCE_LIMIT} mais recentes.` : ''}
          </p>
          {user.acceptances.length === 0 ? (
            <p className={styles.empty}>Nenhuma aceitação registada.</p>
          ) : (
            user.acceptances.map((a, i) => (
              <div className={`${styles.row} ${styles.rowWrap}`} key={`${a.kind}-${a.acceptedAt.toISOString()}-${i}`}>
                <span><b>{LEGAL_KIND_LABEL[a.kind]}</b> · versão {a.version}</span>
                <span>
                  {formatSessionTime(a.acceptedAt)} · {LEGAL_CONTEXT_LABEL[a.context]}
                  {a.bookingId ? <> · <a href={`/admin/consola/reserva/${a.bookingId}`}>reserva {a.bookingId.slice(0, 8).toUpperCase()}</a></> : null}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </main>
  )
}
