import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { formatMinor, majorInput } from '@/lib/money'
import {
  accountSinceNote, formatDay, LAUNCH_MAX, LAUNCH_MIN, PERIOD_MONTHS, perPeriod, PLAN_NAME_MAX, REASON_MAX, REASON_MIN,
  STATUS_LABEL, type SubscriptionStatus,
} from '@/lib/subscription-labels'
import { isSubscriptionStatus, launchDay, listPlans, subscriptionPage } from '@/lib/subscriptions'
import { doCreatePlan, doSetLaunchDay, doTogglePlan, doUpdatePlan } from '../subscription-actions'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Subscrições', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  dia: `Indique um dia entre ${formatDay(LAUNCH_MIN)} e ${formatDay(LAUNCH_MAX)}.`,
  motivo: `Para mudar um dia já definido, escreva o motivo (entre ${REASON_MIN} e ${REASON_MAX} caracteres).`,
  confirmar: 'Confirme que este é o dia de lançamento antes de o definir.',
  mudou: 'Outro administrador mudou o dia de lançamento entretanto. Veja o dia actual e tente de novo.',
  plano_name: `Indique o nome do plano, entre 2 e ${PLAN_NAME_MAX} caracteres.`,
  plano_price: 'Indique um preço válido, por exemplo 15.000 ou 0.',
  plano_period: 'Escolha um período da lista.',
  plano_nome_usado: 'Já existe um plano com este nome.',
}

const DONE: Record<string, string> = {
  lancamento: 'Dia de lançamento guardado.',
  plano: 'Plano guardado.',
}

const TONE: Record<SubscriptionStatus, string> = {
  free_period: styles.ok!, active: styles.ok!, lapsed: styles.off!,
}

const FILTERS: { key: SubscriptionStatus | null; label: string }[] = [
  { key: null, label: 'Todos' },
  { key: 'free_period', label: STATUS_LABEL.free_period },
  { key: 'active', label: STATUS_LABEL.active },
  { key: 'lapsed', label: STATUS_LABEL.lapsed },
]

/**
 * Parceiro subscriptions (slice 72, 0070): launch day, the plans, and
 * every business's state as the database computes it. Nothing on this
 * page charges anyone, and no state hides a listing.
 */
export default async function Subscricoes({
  searchParams,
}: { searchParams: Promise<{ erro?: string; feito?: string; estado?: string; depois?: string }> }) {
  const profile = await adminProfile()
  const flags = await searchParams
  const status = isSubscriptionStatus(flags.estado) ? flags.estado : null
  const [counts, launch, plans, page] = await Promise.all([
    queueCounts(profile.id), launchDay(profile.id), listPlans(profile.id),
    subscriptionPage(profile.id, { status, after: flags.depois }),
  ])
  const error = flags.erro ? ERRORS[flags.erro] ?? 'Verifique os dados introduzidos.' : null
  const done = flags.feito ? DONE[flags.feito] : null
  const filterHref = (key: SubscriptionStatus | null) => `/admin/subscricoes${key ? `?estado=${key}` : ''}#parceiros`

  return (
    <main>
      <Chrome title="Subscrições" active="subscricoes" counts={counts} />
      <div className={styles.wrap}>
        {done ? <p className={styles.alert} role="status">{done}</p> : null}
        {error ? <p className={`${styles.alert} ${styles.alertBad}`} role="alert">{error}</p> : null}

        <div className={styles.card} id="lancamento">
          <h2>Dia de lançamento</h2>
          {launch?.launchOn ? (
            <>
              <p style={{ margin: '0 0 8px', fontSize: '1.05rem' }}><b>{formatDay(launch.launchOn)}</b></p>
              <p className={styles.note}>
                Cada conta de parceiro tem um único período gratuito para todos os seus negócios: 3 meses a
                contar deste dia, ou do registo do seu primeiro negócio, se for depois. Um negócio aberto mais
                tarde não recomeça o período.
                {launch.lastReason ? <> Último motivo de mudança: «{launch.lastReason}».</> : null}
              </p>
              <details>
                <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--azul-700)' }}>
                  Mudar o dia de lançamento
                </summary>
                <form action={doSetLaunchDay} style={{ marginTop: 12 }}>
                  <input type="hidden" name="expected" value={launch.launchOn} />
                  <p className={styles.note}>
                    Mudar o dia muda o fim do período gratuito de todas as contas cujo primeiro negócio foi
                    registado antes dele.
                    A mudança fica no registo de alterações, com o seu nome e o motivo.
                  </p>
                  <label className={styles.field}>
                    <span className={styles.label}>Novo dia</span>
                    <input className={styles.input} name="day" type="date" required
                           min={LAUNCH_MIN} max={LAUNCH_MAX} defaultValue={launch.launchOn} style={{ maxWidth: '14rem' }} />
                  </label>
                  <label className={styles.field}>
                    <span className={styles.label}>Motivo</span>
                    <textarea className={styles.input} name="reason" required rows={3}
                              minLength={REASON_MIN} maxLength={REASON_MAX} />
                  </label>
                  <button className={styles.submit} type="submit">Mudar o dia</button>
                </form>
              </details>
            </>
          ) : (
            <>
              <p className={styles.note}>
                Ainda não definido. Até lá, cada parceiro vê «Período gratuito começa no lançamento».
                Definido o dia, cada conta de parceiro tem um único período gratuito para todos os seus
                negócios: 3 meses a contar dele, ou do registo do seu primeiro negócio, se for depois.
              </p>
              <form action={doSetLaunchDay}>
                <input type="hidden" name="expected" value="" />
                <label className={styles.field}>
                  <span className={styles.label}>Dia de lançamento</span>
                  <input className={styles.input} name="day" type="date" required
                         min={LAUNCH_MIN} max={LAUNCH_MAX} style={{ maxWidth: '14rem' }} />
                </label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', margin: '0 0 14px' }}>
                  <input type="checkbox" name="confirm" required style={{ marginTop: 4 }} />
                  <span>Confirmo que é este o dia de lançamento. Depois de definido, só muda com um motivo escrito.</span>
                </label>
                <button className={styles.submit} type="submit">Definir dia de lançamento</button>
              </form>
            </>
          )}
        </div>

        <div className={styles.card} id="planos">
          <h2>Planos</h2>
          <p className={styles.note}>
            Os planos de subscrição dos parceiros. Nada aqui é cobrado: a NGUEZA ainda não cobra subscrições, e
            não cobra comissão sobre reservas. Retirar um plano tira-o das escolhas; os parceiros que já o têm
            continuam com ele.
          </p>
          {plans.length === 0 ? <p className={styles.empty}>Ainda não há planos.</p> : null}
          {plans.map((p) => (
            <div key={p.id} className={styles.item} style={{ display: 'grid', gap: 10 }}>
              <form action={doUpdatePlan} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'end' }}>
                <input type="hidden" name="planId" value={p.id} />
                <label className={styles.field} style={{ flex: '2 1 160px', margin: 0 }}>
                  <span className={styles.label}>Nome</span>
                  <input className={styles.input} name="name" required maxLength={PLAN_NAME_MAX} defaultValue={p.name} />
                </label>
                <label className={styles.field} style={{ flex: '1 1 120px', margin: 0 }}>
                  <span className={styles.label}>Preço (Kz)</span>
                  <input className={styles.input} name="price" required inputMode="decimal" defaultValue={majorInput(p.priceMinor)} />
                </label>
                <label className={styles.field} style={{ flex: '1 1 130px', margin: 0 }}>
                  <span className={styles.label}>Período</span>
                  <select className={styles.select} name="period" defaultValue={String(p.periodMonths)}>
                    {PERIOD_MONTHS.map((m) => <option key={m} value={m}>{perPeriod(m)}</option>)}
                  </select>
                </label>
                <button className={styles.submit} type="submit" style={{ margin: 0 }}>Guardar</button>
              </form>
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <span className={`${styles.pill} ${p.isActive ? styles.ok : styles.off}`}>{p.isActive ? 'Activo' : 'Retirado'}</span>
                <span className={styles.meta}>
                  {formatMinor(p.priceMinor)} {perPeriod(p.periodMonths)} · {p.providers}{' '}
                  {p.providers === 1 ? 'parceiro' : 'parceiros'}
                </span>
                <form action={doTogglePlan}>
                  <input type="hidden" name="planId" value={p.id} />
                  <input type="hidden" name="active" value={p.isActive ? 'false' : 'true'} />
                  <button className={styles.inline} type="submit"
                          style={{ fontWeight: 700, background: 'none', border: 0, cursor: 'pointer', padding: 0 }}>
                    {p.isActive ? 'Retirar' : 'Activar'}
                  </button>
                </form>
              </span>
            </div>
          ))}

          <h2 style={{ marginTop: 18 }}>Novo plano</h2>
          <form action={doCreatePlan}>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Nome</span>
                <input className={styles.input} name="name" required maxLength={PLAN_NAME_MAX} placeholder="Essencial" />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Preço (Kz)</span>
                <input className={styles.input} name="price" required inputMode="decimal" placeholder="15.000" />
              </label>
            </div>
            <label className={styles.field}>
              <span className={styles.label}>Período</span>
              <select className={styles.select} name="period" defaultValue="1" style={{ maxWidth: '14rem' }}>
                {PERIOD_MONTHS.map((m) => <option key={m} value={m}>{perPeriod(m)}</option>)}
              </select>
            </label>
            <button className={styles.submit} type="submit">Criar plano</button>
          </form>
        </div>

        <div className={styles.card} id="parceiros">
          <h2>Parceiros</h2>
          <p className={styles.note}>
            O estado de cada negócio, calculado pela base de dados. O período gratuito é o da conta do dono,
            contado do registo do seu primeiro negócio: negócios da mesma conta terminam no mesmo dia.
            «{STATUS_LABEL.lapsed}» não esconde nenhum anúncio nem recusa reservas.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
            {FILTERS.map((f) => (
              <a key={f.label} href={filterHref(f.key)} aria-current={f.key === status ? 'page' : undefined}
                 style={{
                   padding: '7px 13px', borderRadius: 999, fontSize: '0.88rem', fontWeight: 600,
                   textDecoration: 'none',
                   background: f.key === status ? 'var(--azul-700)' : 'var(--azul-050)',
                   color: f.key === status ? 'var(--branco)' : 'var(--tinta-2)',
                   border: '1px solid var(--linha)',
                 }}>
                {f.label}
              </a>
            ))}
          </div>
          {page.rows.length === 0 ? (
            <p className={styles.empty}>{flags.depois ? 'Não há mais negócios.' : 'Nenhum negócio neste estado.'}</p>
          ) : (
            page.rows.map((r) => {
              const since = accountSinceNote(r.registeredAt, r.parceiroSince)
              return (
                <a className={styles.item} key={r.providerId} href={`/admin/subscricoes/${r.providerId}`}>
                  <strong>{r.providerName}</strong>
                  <span className={styles.meta}>
                    Registado a {new Date(r.registeredAt).toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda' })} ·{' '}
                    {since ? <>{since} · </> : null}
                    {r.freeLastDay ? `gratuito até ${formatDay(r.freeLastDay)}` : 'período gratuito começa no lançamento'} ·{' '}
                    {r.planName ?? 'sem plano'}
                  </span>
                  <span><span className={`${styles.pill} ${TONE[r.status]}`}>{STATUS_LABEL[r.status]}</span></span>
                </a>
              )
            })
          )}
          {page.next ? (
            <p style={{ margin: '12px 0 0' }}>
              <a href={`/admin/subscricoes?${status ? `estado=${status}&` : ''}depois=${encodeURIComponent(page.next)}#parceiros`}>
                Negócios seguintes →
              </a>
            </p>
          ) : null}
        </div>
      </div>
    </main>
  )
}
