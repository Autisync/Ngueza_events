import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { adminProfile } from '../../guard'
import { queueCounts } from '@/lib/admin'
import { isUuid } from '@/lib/safe'
import { formatMinor } from '@/lib/money'
import { formatDay, perPeriod, STATUS_LABEL, subscriptionLine } from '@/lib/subscription-labels'
import { adminSubscription, listPlans } from '@/lib/subscriptions'
import { doAssignPlan } from '../../subscription-actions'
import { Chrome } from '../../Chrome'
import styles from '../../admin.module.css'

export const metadata: Metadata = { title: 'Subscrição', robots: { index: false } }
export const dynamic = 'force-dynamic'

/**
 * One business's subscription (slice 72): the state the database
 * computes (its free period is its owner account's), the line its owner
 * reads, the plan it is on, and who changed the plan when. Putting a
 * business on a plan charges nothing.
 */
export default async function Subscricao({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ feito?: string; erro?: string }>
}) {
  const profile = await adminProfile()
  const { providerId } = await params
  if (!isUuid(providerId)) notFound()
  const [counts, sub, plans, flags] = await Promise.all([
    queueCounts(profile.id), adminSubscription(profile.id, providerId), listPlans(profile.id), searchParams,
  ])
  if (!sub) notFound()
  const planName = (id: unknown) => plans.find((p) => p.id === id)?.name ?? (id ? 'plano removido' : 'sem plano')
  // The current plan stays in the list even when retired; others only if active.
  const choices = plans.filter((p) => p.isActive || p.id === sub.planId)

  return (
    <main>
      <Chrome title="Subscrição" active="subscricoes" counts={counts} />
      <div className={styles.wrap}>
        <p style={{ margin: '0 0 12px' }}><a className={styles.tap} href="/admin/subscricoes#parceiros">← Todas as subscrições</a></p>
        {flags.feito === 'plano' ? <p className={styles.alert} role="status">Plano guardado.</p> : null}
        {flags.erro === 'retirado' ? (
          <p className={`${styles.alert} ${styles.alertBad}`} role="alert">Esse plano foi retirado entretanto. Escolha outro.</p>
        ) : null}

        <div className={styles.card}>
          <h2>{sub.providerName}</h2>
          <p className={styles.note}>
            Registado a {new Date(sub.registeredAt).toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda' })} ·{' '}
            <a href={`/admin/fornecedores/${sub.providerId}`}>ver o negócio</a>
          </p>
          <p style={{ margin: '0 0 6px' }}>
            <span className={`${styles.pill} ${sub.state.status === 'lapsed' ? styles.off : styles.ok}`}>
              {STATUS_LABEL[sub.state.status]}
            </span>
          </p>
          {sub.state.parceiroSince ? (
            <p className={styles.note}>
              Conta de parceiro desde {formatDay(sub.state.parceiroSince)} (registo do primeiro negócio). O período
              gratuito é o da conta: igual para todos os negócios do mesmo dono.
            </p>
          ) : null}
          <p className={styles.note} style={{ marginBottom: 0 }}>
            O parceiro lê no painel: «{subscriptionLine(sub.state)}».
          </p>
        </div>

        <div className={styles.card} id="plano">
          <h2>Plano</h2>
          <p className={styles.note}>Escolher um plano não cobra nada ao parceiro.</p>
          <form action={doAssignPlan} className={styles.actions} style={{ alignItems: 'end' }}>
            <input type="hidden" name="providerId" value={sub.providerId} />
            <label className={styles.field} style={{ flex: '1 1 220px', margin: 0 }}>
              <span className={styles.label}>Plano</span>
              <select className={styles.select} name="planId" defaultValue={sub.planId ?? ''}>
                <option value="">Sem plano</option>
                {choices.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {formatMinor(p.priceMinor)} {perPeriod(p.periodMonths)}{p.isActive ? '' : ' (retirado)'}
                  </option>
                ))}
              </select>
            </label>
            <button className={styles.submit} type="submit" style={{ margin: 0 }}>Guardar</button>
          </form>
        </div>

        <div className={styles.card}>
          <h2>Alterações</h2>
          {sub.history.length === 0 ? (
            <p className={styles.empty}>Nenhuma alteração ao plano.</p>
          ) : (
            sub.history.map((h, i) => (
              <div className={styles.audit} key={i}>
                <span className={styles.when}>
                  {new Date(h.at).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}
                </span>{' '}
                <b>{h.actor ?? 'sistema'}</b>
                {'plan_id' in h.after ? <> · plano: {planName(h.before.plan_id)} → {planName(h.after.plan_id)}</> : null}
                {/* On creation every column is "changed"; only a real end date counts. */}
                {h.after.active_until != null || h.before.active_until != null ? <> · fim do período pago alterado</> : null}
              </div>
            ))
          )}
        </div>
      </div>
    </main>
  )
}
