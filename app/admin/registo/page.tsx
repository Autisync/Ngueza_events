import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts, recentAudit } from '@/lib/admin'
import { recentNotifications } from '@/lib/notifications'
import { Chrome } from '../Chrome'
import { paginate } from '@/app/ui/paginate'
import { Pager } from '@/app/ui/Pager'
import styles from '../admin.module.css'
import { AuditChanges } from '../AuditChanges'

export const metadata: Metadata = { title: 'Registo de alterações', robots: { index: false } }
export const dynamic = 'force-dynamic'

const NOTIFY_STATUS: Record<string, string> = {
  pending: 'A aguardar envio', sending: 'A enviar', sent: 'Enviado', failed: 'Falhou',
}
const NOTIFY_STATUS_CLASS: Record<string, string> = {
  pending: 'wait', sending: 'wait', sent: 'ok', failed: 'bad',
}
const NOTIFY_KIND_LABEL: Record<string, string> = {
  booking_requested: 'Pedido de reserva', booking_accepted: 'Reserva aceite',
  booking_awaiting_payment: 'Aguarda pagamento', booking_confirmed: 'Reserva confirmada (cliente)',
  booking_confirmed_provider: 'Reserva confirmada (parceiro)', booking_rejected: 'Pedido rejeitado',
  booking_expired: 'Pedido expirado', booking_cancelled_client: 'Cancelado pelo cliente',
  booking_cancelled_provider: 'Cancelado pelo parceiro', booking_completed: 'Reserva concluída',
  booking_no_show: 'Não compareceu', provider_verified: 'Parceiro verificado',
  provider_rejected: 'Parceiro rejeitado', provider_suspended: 'Parceiro suspenso',
  provider_reinstated: 'Parceiro reactivado',
}

export default async function Registo({ searchParams }: { searchParams: Promise<{ avisos?: string; pagina?: string }> }) {
  const profile = await adminProfile()
  const [counts, audit, notifications] = await Promise.all([
    queueCounts(profile.id),
    recentAudit(profile.id, 200),
    recentNotifications(profile.id, 100),
  ])

  // Two lists, two page numbers: turning one leaves the other where it was.
  const sp = await searchParams
  const notePage = paginate(notifications, sp.avisos, 20)
  const auditPage = paginate(audit, sp.pagina, 20)

  return (
    <main>
      <Chrome title="Registo de alterações" active="registo" counts={counts} />
      <div className={styles.wrap}>
        <div className={styles.card} id="avisos">
          <h2>Notificações</h2>
          <p className={styles.note}>
            O que foi enviado a clientes e parceiros por cada reserva e decisão de verificação —
            útil para responder a «o parceiro foi mesmo avisado?».
          </p>
          {notifications.length === 0 ? (
            <p className={styles.empty}>Ainda sem notificações registadas.</p>
          ) : (
            notePage.items.map((n) => (
              <div className={styles.audit} key={n.id}>
                <span className={styles.when}>
                  {new Date(n.created_at).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}
                </span>{' '}
                {NOTIFY_KIND_LABEL[n.kind] ?? n.kind} → <b>{n.to_email}</b>{' '}
                <span
                  className={`${styles.pill} ${styles[NOTIFY_STATUS_CLASS[n.status] ?? 'off']}`}
                  style={{ marginTop: 0 }}
                >
                  {NOTIFY_STATUS[n.status] ?? n.status}
                </span>
                {n.status === 'failed' && n.last_error ? (
                  <span className={styles.meta}> {n.last_error}</span>
                ) : null}
              </div>
            ))
          )}
          <Pager page={notePage} path="/admin/registo" params={{ pagina: sp.pagina }} name="avisos" anchor="avisos" label="Páginas de notificações" />
        </div>

        <div className={styles.card} id="alteracoes">
          <h2>Quem alterou o quê</h2>
          <p className={styles.note}>
            Verificações, suspensões, alterações de preço e decisões sobre documentos. Este registo
            é escrito pela base de dados e não pode ser editado nem apagado — nem por um
            administrador.
          </p>
          {audit.length === 0 ? (
            <p className={styles.empty}>Ainda sem alterações registadas.</p>
          ) : (
            auditPage.items.map((a: any) => (
              <div className={styles.audit} key={a.id}>
                <span className={styles.when}>
                  {new Date(a.created_at).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}
                </span>{' '}
                <b>{a.actor_email ?? 'sistema'}</b> · {a.target_type} ·{' '}
                <AuditChanges before={a.before} after={a.after} />
              </div>
            ))
          )}
          <Pager page={auditPage} path="/admin/registo" params={{ avisos: sp.avisos }} anchor="alteracoes" label="Páginas de alterações" />
        </div>
      </div>
    </main>
  )
}
