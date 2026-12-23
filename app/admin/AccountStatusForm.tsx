import type { AccountStatus } from '@/lib/admin-users'
import styles from './admin.module.css'

/**
 * Suspend or reinstate an account (slice 35b). Shared by a supplier's
 * page ("Conta do responsável") and an account's own page, both plain
 * forms posting to a server action, so it works without JavaScript.
 *
 * Suspending opens behind a <details>, like the listing's own
 * suspension, and asks for the reason the person will read: it is
 * emailed to them with how to appeal. Internal notes stay in the console.
 */
export function AccountStatusForm({
  action, hidden, status, reason, open = false,
}: {
  action: (formData: FormData) => Promise<void>
  hidden: Record<string, string>
  status: AccountStatus
  reason: string | null
  /** Opened again after the server refused a reason, so the form is in view. */
  open?: boolean
}) {
  const fields = Object.entries(hidden).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ))

  if (status === 'deleted') {
    return <p className={styles.note} style={{ margin: 0 }}>Conta eliminada. Não pode ser suspensa nem reactivada.</p>
  }

  if (status === 'suspended') {
    return (
      <>
        <p className={styles.note}>
          <b>Conta suspensa.</b>{' '}
          {reason ? <>Motivo enviado à pessoa: «{reason}»</> : 'Sem motivo registado (suspensa antes de o motivo ser pedido).'}
        </p>
        <form action={action}>
          {fields}
          <input type="hidden" name="status" value="active" />
          <button className={`${styles.btn} ${styles.go}`} type="submit">Reactivar conta</button>
        </form>
        <p className={styles.note} style={{ margin: '10px 0 0' }}>
          A pessoa recebe um email a dizer que pode voltar a entrar.
        </p>
      </>
    )
  }

  return (
    <details className={styles.confirm} open={open}>
      <summary>Suspender conta…</summary>
      <p className={styles.note}>
        A pessoa deixa de conseguir entrar e as sessões terminam. Recebe um email com este motivo e com a
        forma de contestar (responder ao email, escrever ao apoio ou usar o formulário de ajuda). Escreva-o
        para ela ler: as notas internas ficam na consola.
      </p>
      <form action={action}>
        {fields}
        <input type="hidden" name="status" value="suspended" />
        <label className={styles.note} htmlFor={`motivo-${hidden.profileId ?? hidden.userId}`} style={{ display: 'block', margin: '0 0 6px' }}>
          Motivo, para a pessoa ler
        </label>
        <textarea className={styles.input} id={`motivo-${hidden.profileId ?? hidden.userId}`} name="reason"
                  required minLength={3} maxLength={1000} rows={3} />
        <button className={`${styles.btn} ${styles.no}`} type="submit" style={{ marginTop: 10 }}>
          Confirmar suspensão da conta
        </button>
      </form>
    </details>
  )
}
