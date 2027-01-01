import { AUDIT_TARGET, auditLines } from '@/lib/audit-labels'
import dash from '@/app/dash/dash.module.css'
import styles from './admin.module.css'

export interface AuditRow {
  id: string | number
  created_at: string | Date
  target_type: string
  target_id: string | null
  target_name: string | null
  actor_email: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
}

/** One line of the audit log, in words (slice 92): what changed, from what
 *  to what, who and when. */
export function AuditEntry({ row }: { row: AuditRow }) {
  const created = row.after?.created === true
  const lines = auditLines(row.target_type, row.before, row.after)
  return (
    <div className={styles.audit}>
      <p>
        <strong>{AUDIT_TARGET[row.target_type] ?? row.target_type}{row.target_name ? ` · ${row.target_name}` : ''}</strong>
        {created ? ' · criado' : ''}
      </p>
      {lines.length > 0 ? (
        <ul>
          {lines.map((l) => (
            <li key={l.field}>
              {l.field}: {l.from !== null && l.to !== null ? <>{l.from} <span aria-hidden="true">→</span><span className={dash.srOnly}> passou a </span> <b>{l.to}</b></>
                : l.to !== null ? <b>{l.to}</b> : <>{l.from}, retirado</>}
            </li>
          ))}
        </ul>
      ) : null}
      <p className={styles.when}>
        {row.actor_email ?? 'Sistema'}, {new Date(row.created_at).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
      </p>
    </div>
  )
}
