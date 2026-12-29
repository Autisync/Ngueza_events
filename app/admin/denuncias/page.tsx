import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts, reportQueuePage, type QueuedReport } from '@/lib/admin'
import { TARGET_KIND, reasonLabel } from '@/lib/report-labels'
import { bookingRef } from '@/lib/booking-labels'
import { HIDDEN_WHAT, RESOLVE_NOTICE, isHideable, isResolveOutcome } from '@/lib/moderation-labels'
import { doResolveReport } from '../actions'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Denúncias', robots: { index: false } }
export const dynamic = 'force-dynamic'

/** Who reported (slice 58): an account, a visitor's confirmed email, or
 *  nobody known. A supplier never sees this page. */
function reporterLine(r: QueuedReport): string {
  if (!r.reporter) return 'Denunciante desconhecido'
  // Before 0063 anyone could put any account on a report: say so.
  if (!r.reporter.verified) return `Conta indicada, não verificada (denúncia antiga): ${r.reporter.email}`
  return r.reporter.kind === 'account'
    ? `Conta: ${r.reporter.email}`
    : `Visitante, email confirmado: ${r.reporter.email}`
}

/** Where to look at what was reported. */
function TargetLinks({ r }: { r: QueuedReport }) {
  const links: Array<[string, string]> = []
  if (r.targetType === 'booking') links.push([`/admin/consola/reserva/${r.targetId}`, `Abrir a reserva ${bookingRef(r.targetId)} →`])
  if (r.providerSlug && r.targetType !== 'booking') {
    links.push([`/fornecedor/${r.providerSlug}${r.targetType === 'review' ? '#avaliacoes' : ''}`, 'Ver a página pública →'])
  }
  if (r.providerId) links.push([`/admin/fornecedores/${r.providerId}`, 'Abrir o parceiro →'])
  if (links.length === 0) return <p className={styles.note}>O conteúdo denunciado já não existe.</p>
  return (
    <p style={{ marginTop: 12, fontSize: '0.9rem', display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
      {links.map(([href, label]) => <a key={href} className={styles.tap} href={href}>{label}</a>)}
    </p>
  )
}

/** A decision the database refused, shown inside the report's own card. */
const DECIDE_ERROR = new Map<string, string>([
  ['escolha', 'Para confirmar a denúncia, escolha se o conteúdo fica escondido ou visível.'],
  ['nada_a_esconder', 'Não há nada público a esconder nesta denúncia. Confirme-a sem esconder.'],
  ['tentar_de_novo',
   'Outra pessoa da equipa alterou as fotografias deste parceiro ao mesmo tempo. Nada foi decidido: tente de novo.'],
])

export default async function Denuncias({
  searchParams,
}: { searchParams: Promise<{ erro?: string; feito?: string; depois?: string; denuncia?: string }> }) {
  const { erro, feito, depois, denuncia } = await searchParams
  const profile = await adminProfile()
  const [counts, { reports, next }] = await Promise.all([
    queueCounts(profile.id), reportQueuePage(profile.id, { after: depois }),
  ])

  return (
    <main>
      <Chrome title="Denúncias" active="denuncias" counts={counts} />
      <div className={styles.wrap}>
        {erro === 'ja_decidida' ? <p className={styles.alert} role="status">{RESOLVE_NOTICE.already_decided}</p> : null}
        {isResolveOutcome(feito) && feito !== 'already_decided' ? (
          <p className={styles.alert} role="status">{RESOLVE_NOTICE[feito]}</p>
        ) : null}
        <p className={styles.note}>
          <a className={styles.tap} href="/admin/denuncias/escondidos">Conteúdo escondido →</a>
        </p>
        {reports.length > 0 && (depois || counts.openReports > reports.length) ? (
          <p className={styles.note}>
            A mostrar {reports.length} de {counts.openReports} denúncias abertas, das mais antigas para as
            mais recentes.
          </p>
        ) : null}
        {reports.length === 0 ? (
          // Reached from «Denúncias seguintes →» after the rest were decided.
          <p className={styles.empty}>{depois ? 'Não há mais denúncias abertas depois destas.' : 'Nenhuma denúncia aberta.'}</p>
        ) : (
          reports.map((r) => (
            <div className={styles.card} key={r.id} id={`denuncia-${r.id}`}>
              <h2>{reasonLabel(r.reason)}</h2>
              <p className={styles.note}>
                {TARGET_KIND[r.targetType]}
                {r.providerName ? <> · {r.providerName}</> : null} ·{' '}
                {reporterLine(r)} ·{' '}
                {new Date(r.createdAt).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}
              </p>
              {r.reviewComment ? (
                <blockquote style={{ margin: '0 0 12px', padding: '8px 12px', borderLeft: '3px solid var(--linha)',
                                     fontSize: '0.9rem', color: 'var(--tinta-2)' }}>
                  {r.reviewComment}
                </blockquote>
              ) : null}
              {r.detail ? (
                <p style={{ fontSize: '0.94rem', color: 'var(--tinta-2)' }}>{r.detail}</p>
              ) : null}
              {denuncia === r.id && erro && DECIDE_ERROR.has(erro) ? (
                <p className={`${styles.alert} ${styles.alertBad}`} role="alert">
                  {DECIDE_ERROR.get(erro)}
                </p>
              ) : null}
              <div className={styles.actions}>
                <form action={doResolveReport}>
                  <input type="hidden" name="reportId" value={r.id} />
                  <input type="hidden" name="outcome" value="upheld" />
                  <input type="hidden" name="targetType" value={r.targetType} />
                  {isHideable(r.targetType) ? (
                    r.alreadyHidden ? (
                      // Hidden by an earlier decision: keeping it hidden is the
                      // only answer; restoring is on the hidden-content list.
                      <>
                        <input type="hidden" name="hide" value="manter" />
                        <p className={styles.note}>Já está escondido por outra decisão.</p>
                      </>
                    ) : (
                      <fieldset style={{ border: 0, padding: 0, margin: '0 0 10px' }}>
                        <legend className={styles.note} style={{ marginBottom: 6 }}>
                          Ao confirmar, {HIDDEN_WHAT[r.targetType]}:
                        </legend>
                        <span className={styles.chips}>
                          <label className={styles.chipPick}>
                            <input type="radio" name="hide" value="esconder" required /> Esconder do público
                          </label>
                          <label className={styles.chipPick}>
                            <input type="radio" name="hide" value="manter" required /> Manter visível
                          </label>
                        </span>
                      </fieldset>
                    )
                  ) : null}
                  <input className={styles.input} name="note" maxLength={1000}
                         placeholder="O que foi feito (só a equipa vê)" />
                  <button className={`${styles.btn} ${styles.no}`} type="submit" style={{ marginTop: 8 }}>
                    Confirmar denúncia
                  </button>
                </form>
                <form action={doResolveReport}>
                  <input type="hidden" name="reportId" value={r.id} />
                  <input type="hidden" name="outcome" value="dismissed" />
                  <button className={`${styles.btn} ${styles.mute}`} type="submit">
                    Arquivar
                  </button>
                </form>
              </div>
              <TargetLinks r={r} />
            </div>
          ))
        )}
        {depois || next ? (
          <p className={styles.note} style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
            {depois ? <a className={styles.tap} href="/admin/denuncias">← Das mais antigas</a> : null}
            {next ? (
              <a className={styles.tap} href={`/admin/denuncias?depois=${encodeURIComponent(next)}`}>
                Denúncias seguintes →
              </a>
            ) : null}
          </p>
        ) : null}
      </div>
    </main>
  )
}
