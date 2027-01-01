import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { ownedDocuments, ownedProvider } from '@/lib/painel'
import { documentKinds, requiredKinds } from '@/lib/documents'
import { badgeState, checklist, formatDay, notYetAccepted, outstanding } from '@/lib/document-checklist'
import { verificationLabel } from '@/lib/painel-labels'
import { luandaToday } from '@/lib/project-math'
import { doSubmitForVerification, doWithdrawDocument } from '../../actions'
import { DocumentUpload } from '../DocumentUpload'
import { PageHead, dash } from '@/app/dash/parts'
import styles from '../../painel.module.css'
import { Flash } from '../Flash'

export const metadata: Metadata = { title: 'Documentos', robots: { index: false } }
export const dynamic = 'force-dynamic'

/** The papers a business sends to be verified, and where each stands (slices 46, 54a; its own page since slice 92). */
export default async function Documentos({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ erro?: string; guardado?: string; submetido?: string; tipo?: string }>
}) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')
  const { providerId } = await params
  const provider = await ownedProvider(profile.id, providerId)
  if (!provider) notFound()

  const [documents, kinds, required, flags] = await Promise.all([
    ownedDocuments(profile.id, providerId), documentKinds(),
    // What this parceiro owes is the database's answer (0068): general
    // requirements, its type's, and each of its categories'.
    requiredKinds(profile.id, providerId), searchParams,
  ])
  const items = checklist(kinds, documents.map((d) => ({
    kind: d.kind, status: d.status as 'submitted' | 'accepted' | 'rejected',
    reviewNote: d.review_note, createdAt: d.created_at.toISOString(), validUntil: d.valid_until,
  })), required, luandaToday())
  const missing = outstanding(items)
  const notAccepted = notYetAccepted(items)
  const badge = badgeState(provider)
  const kindName = (slug: string) => kinds.find((k) => k.slug === slug)?.name ?? slug
  const uploadKind = kinds.some((k) => k.slug === flags.tipo) ? flags.tipo : missing[0]?.kind.slug
  // After a rejection the parceiro fixes what was asked and re-queues; the
  // decision itself is still an administrator's.
  const canSubmit = provider.verificationStatus === 'unverified' || provider.verificationStatus === 'rejected'
  const v = verificationLabel(provider.verificationStatus, documents.length)

  return (
    <>
      <PageHead title="Documentos" sub="Com todos aceites, a sua página mostra «Verificado»." />
      <Flash flags={flags} />
      {flags.submetido ? (
        <p className={`${dash.alert} ${dash.alertOk}`} role="status">Submetido. A nossa equipa analisa os documentos e avisamos por email.</p>
      ) : null}
      <div className={styles.wrap}>
        <div className={styles.card} id="verificacao">
          <h2>Estado da página</h2>
          <p className={styles.note}>
            Um perfil só fica visível para clientes depois de verificado.
          </p>
          <div className={styles.state}>
            <span className={`${styles.pill} ${styles[v.cls]}`}>
              {v.label}
            </span>
            <span className={`${styles.pill} ${provider.isPublished ? styles.pillOk : styles.pillOff}`}>
              {provider.isPublished ? 'Visível no site' : 'Não visível'}
            </span>
          </div>

          {provider.rejectionReason ? (
            <p className={styles.alert}>{provider.rejectionReason}</p>
          ) : null}

          </div>
        <div className={styles.card}>
          <h2>O que a NGUEZA pede</h2>
          {/* «Verificado» needs every paper on this list accepted (0068):
              say plainly whether it shows, and what is still missing. */}
          {badge === 'shown' ? (
            <p className={styles.note}>O seu perfil mostra «Verificado»: todos os documentos pedidos estão aceites.</p>
          ) : badge === 'grace' ? (
            <p className={styles.alert}>
              O seu perfil mostra «Verificado», mas a NGUEZA passou a pedir todos os documentos abaixo.
              Envie os que faltam para não perder o selo.
            </p>
          ) : badge === 'missing' ? (
            <p className={styles.alert}>
              O seu perfil continua visível, mas sem «Verificado» até {notAccepted.length === 1
                ? 'este documento ser aceite' : `estes ${notAccepted.length} documentos serem aceites`}:{' '}
              {notAccepted.map((i) => i.kind.name).join(', ')}.
            </p>
          ) : notAccepted.length > 0 ? (
            <p className={styles.note}>
              Para ser verificado, {notAccepted.length === 1 ? 'falta aceitar' : `falta aceitar ${notAccepted.length} documentos`}:{' '}
              {notAccepted.map((i) => i.kind.name).join(', ')}.
            </p>
          ) : null}
          {/* One line per paper this parceiro owes (0068): what is missing,
              waiting, accepted (and until when), expired, or rejected and why. */}
          <ul className={styles.checklist}>
            {items.map((i) => (
              <li key={i.kind.slug} className={styles[`ck_${i.state}`]}>
                <span className={styles.ckMark} aria-hidden="true">
                  {i.state === 'accepted' ? '✓' : i.state === 'submitted' ? '…'
                    : i.state === 'rejected' || i.state === 'expired' ? '!' : ''}
                </span>
                <div className={styles.ckBody}>
                  <strong>{i.kind.name}</strong>
                  {!i.required ? <span className={styles.meta}> (opcional)</span> : null}
                  {i.state === 'rejected' ? (
                    <span className={styles.ckNote}>
                      Rejeitado{i.note ? `: ${i.note}` : ''}. Corrija e envie de novo.
                    </span>
                  ) : i.state === 'expired' ? (
                    <span className={styles.ckNote}>Fora da validade. Envie um documento actual.</span>
                  ) : i.state === 'accepted' && i.validUntil ? (
                    <span className={styles.meta}>Válido até {formatDay(i.validUntil)}</span>
                  ) : i.state === 'missing' && i.kind.hint ? (
                    <span className={styles.meta}>{i.kind.hint}</span>
                  ) : null}
                </div>
                <span className={styles.ckState}>
                  {i.state === 'accepted' ? 'Aceite'
                    : i.state === 'submitted' ? 'Em análise'
                    : (
                      <a href={`/painel/${provider.id}/documentos?tipo=${i.kind.slug}#anexar`}>
                        {i.state === 'rejected' || i.state === 'expired' ? 'Enviar outro' : 'Enviar'}
                      </a>
                    )}
                </span>
              </li>
            ))}
          </ul>

          {documents.length > 0 ? (
            <details className={styles.sent}>
              <summary>Ficheiros enviados ({documents.length})</summary>
              <div className={styles.list} style={{ marginTop: 10 }}>
                {documents.map((d) => (
                  <div className={styles.item} key={d.id}>
                    <div>
                      <strong>{kindName(d.kind)}</strong>
                      <span className={styles.meta}>{d.original_filename ?? '—'}</span>
                      {d.review_note ? <span className={styles.meta}>{d.review_note}</span> : null}
                    </div>
                    <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      <span className={`${styles.pill} ${
                        d.status === 'accepted' ? styles.pillOk
                        : d.status === 'rejected' ? styles.pillBad : styles.pillWait}`}>
                        {d.status === 'accepted' ? 'Aceite'
                          : d.status === 'rejected' ? 'Rejeitado' : 'Em análise'}
                      </span>
                      {/* Sent the wrong file? Withdraw it while it waits. */}
                      {d.status === 'submitted' ? (
                        <form action={doWithdrawDocument}>
                          <input type="hidden" name="providerId" value={provider.id} />
                          <input type="hidden" name="documentId" value={d.id} />
                          <button type="submit" className={styles.linkBtn}>Retirar</button>
                        </form>
                      ) : null}
                    </span>
                  </div>
                ))}
              </div>
            </details>
          ) : null}

          <div id="anexar" style={{ marginTop: 16, marginBottom: 16, scrollMarginTop: 80 }}>
            <DocumentUpload providerId={provider.id} defaultKind={uploadKind}
                            kinds={kinds.map((k) => ({ value: k.slug, label: k.name }))} />
          </div>

          {canSubmit ? (
            missing.length > 0 ? (
              <p className={styles.hint}>
                Para submeter, falta enviar: {missing.map((i) => i.kind.name).join(', ')}.
              </p>
            ) : (
              <form action={doSubmitForVerification}>
                <input type="hidden" name="providerId" value={provider.id} />
                <button className={styles.submit} type="submit">
                  {provider.verificationStatus === 'rejected' ? 'Voltar a submeter para verificação' : 'Submeter para verificação'}
                </button>
              </form>
            )
          ) : null}
        </div>
      </div>
    </>
  )
}
