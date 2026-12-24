import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { adminProfile } from '../../guard'
import { providerForReview, queueCounts } from '@/lib/admin'
import { cancellationSummary } from '@/lib/cancellations'
import { cancellationTally } from '@/lib/booking-labels'
import { formatPrice } from '@/lib/money'
import { documentKinds, providerChecklist } from '@/lib/documents'
import { badgeState, formatDay, notYetAccepted } from '@/lib/document-checklist'
import { ACCOUNT_STATUS_REFUSAL_MESSAGE, isAccountStatusRefusal } from '@/lib/admin-user-labels'
import { doDecideDocument, doEndGrace, doReinstate, doReject, doSetAccountStatus, doSuspend, doVerify, doSetServiceFulfilment } from '../../actions'
import { Chrome } from '../../Chrome'
import { AccountStatusForm } from '../../AccountStatusForm'
import styles from '../../admin.module.css'

export const metadata: Metadata = { title: 'Rever fornecedor', robots: { index: false } }
export const dynamic = 'force-dynamic'

const DOC_REJECT_REASONS = [
  'Documento ilegível', 'Documento expirado',
  'Não corresponde ao nome declarado', 'Documento incompleto',
]
const PROVIDER_REJECT_REASONS = [
  'Documentos insuficientes', 'Dados não coincidem com os documentos',
  'Negócio não verificável', 'Morada não confere',
]
const DONE: Record<string, string> = {
  verificado: 'Fornecedor verificado e publicado.',
  rejeitado: 'Fornecedor rejeitado. O motivo fica visível no painel do fornecedor.',
  suspenso: 'Fornecedor suspenso e retirado do site.',
  reactivado: 'Fornecedor reactivado.',
  conta: 'Estado da conta actualizado.',
  servico: 'Forma de reserva do serviço guardada.',
  regra: 'Regra aplicada: o selo «Verificado» passa a depender de todos os documentos pedidos.',
}
const BADGE_LABEL = {
  shown: 'Mostra «Verificado»',
  grace: 'Mostra «Verificado» por tolerância (verificado antes da regra, com documentos em falta)',
  missing: 'Visível, mas sem «Verificado»: falta aceitar documentos pedidos',
  not_verified: 'Sem «Verificado» (não está verificado)',
} as const

export default async function Rever({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ feito?: string; erro?: string }>
}) {
  const profile = await adminProfile()
  const { providerId } = await params
  const [p, counts, flags, kinds, items, cancellations] = await Promise.all([
    providerForReview(profile.id, providerId),
    queueCounts(profile.id),
    searchParams,
    documentKinds(),
    providerChecklist(profile.id, providerId),
    cancellationSummary(profile.id, providerId),
  ])
  if (!p || !items) notFound()
  const kindName = (slug: string) => kinds.find((k) => k.slug === slug)?.name ?? slug
  const stillOpen = notYetAccepted(items)
  const badge = badgeState(p)
  const accountRefusal = flags.erro?.startsWith('conta_') ? flags.erro.slice('conta_'.length) : null

  const price = (s: any) =>
    formatPrice(
      s.price_mode === 'on_request' ? { mode: 'on_request' }
      : s.price_mode === 'range'
        ? { mode: 'range', minor: BigInt(s.price_minor), maxMinor: BigInt(s.price_max_minor) }
        : { mode: s.price_mode, minor: BigInt(s.price_minor) },
    )

  return (
    <main>
      <Chrome title={p.name} active="fornecedores" counts={counts} />
      <div className={styles.wrap}>
        {flags.feito ? <p className={styles.alert}>{DONE[flags.feito]}</p> : null}
        {flags.erro === 'sem_documento_aceite' ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            Aceite pelo menos um documento antes de verificar este fornecedor.
          </p>
        ) : null}
        {flags.erro === 'documentos_em_falta' ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            Faltam documentos pedidos por aceitar (ou fora da validade): {stillOpen.map((i) => i.kind.name).join(', ') || '—'}.
            A base de dados só deixa verificar com todos aceites.
          </p>
        ) : null}
        {flags.erro === 'modo_em_uso' ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            Esse serviço tem reservas em curso: a forma de reserva só muda quando não houver nenhuma.
            O limite «ao mesmo tempo» pode mudar; as reservas que já ocupam o seu lugar mantêm-no.
          </p>
        ) : null}
        {flags.erro === 'modo' ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            Escolha a forma de reserva e, se indicar um limite, um número entre 1 e 1000.
          </p>
        ) : null}
        {flags.erro === 'motivo' ? (
          <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
            Escreva um motivo — o fornecedor precisa de saber o que corrigir.
          </p>
        ) : null}

        <div className={styles.card}>
          <h2>O negócio</h2>
          <div className={styles.row}><span>Categoria</span><span>{p.categoryName}</span></div>
          <div className={styles.row}><span>Município</span><span>{p.locationName}</span></div>
          <div className={styles.row}><span>Tipo</span>
            <span>{p.supplierType === 'venue' ? 'Espaço (data exclusiva)' : 'Serviço'}</span></div>
          <div className={styles.row}><span>Morada</span><span>{p.addressLine ?? '—'}</span></div>
          <div className={styles.row}><span>Telefone</span><span>{p.phone ?? '—'}</span></div>
          <div className={styles.row}><span>WhatsApp</span><span>{p.whatsapp ?? '—'}</span></div>
          <div className={styles.row}><span>Anos declarados</span>
            <span>{p.yearsActiveDeclared ?? '—'}</span></div>
          {cancellations ? (
            // Slice 47b (0069): the parceiro's own cancellations of confirmed bookings.
            <div className={styles.row}><span>Cancelamentos</span>
              <span>
                {cancellationTally(cancellations.cancellations, cancellations.bookings)}
                {' · '}{cancellations.recentCancellations} nos últimos {cancellations.windowDays} dias
                {' · '}<a href="/admin/cancelamentos">alertas</a>
              </span></div>
          ) : null}
          {p.description ? (
            <p style={{ marginTop: 14, color: 'var(--tinta-2)', fontSize: '0.94rem' }}>
              {p.description}
            </p>
          ) : null}
        </div>

        <div className={styles.card}>
          <h2>O responsável</h2>
          <div className={styles.row}><span>Nome</span><span>{p.ownerName ?? '—'}</span></div>
          <div className={styles.row}><span>Email</span><span>{p.ownerEmail}</span></div>
          <div className={styles.row}><span>Email confirmado</span>
            <span>{p.emailVerified ? 'Sim' : 'Não'}</span></div>
          <div className={styles.row}><span>Telefone confirmado</span>
            <span>{p.phoneVerified ? 'Sim' : 'Não'}</span></div>
          <div className={styles.row}><span>Conta</span>
            <span>{p.ownerStatus === 'active' ? 'Activa' : 'Suspensa'}</span></div>
        </div>

        <div className={styles.card} id="documentos">
          <h2>Documentos</h2>
          <p className={styles.note}>
            As ligações abrem o ficheiro por três minutos e não ficam no histórico da página —
            cada documento é reaberto por pedido, nunca embutido na página (§40).
          </p>
          {/* What this parceiro owes (0068: general, its type's, its
              categories'), as facts. The decision stays with the reviewer. */}
          <div className={styles.checklist}>
            {items.map((i) => (
              <span key={i.kind.slug} className={`${styles.pill} ${
                i.state === 'accepted' ? styles.ok : i.state === 'submitted' ? styles.wait
                : i.state === 'rejected' || i.state === 'expired' ? styles.bad : styles.off}`}>
                {i.state === 'accepted' ? '✓ ' : i.state === 'missing' ? '✗ ' : ''}{i.kind.name}
                {!i.required ? ' (opcional)' : ''} —{' '}
                {i.state === 'accepted' ? (i.validUntil ? `aceite até ${formatDay(i.validUntil)}` : 'aceite')
                  : i.state === 'submitted' ? 'por rever'
                  : i.state === 'expired' ? 'fora da validade'
                  : i.state === 'rejected' ? 'rejeitado' : 'em falta'}
              </span>
            ))}
          </div>
          <div className={styles.row} style={{ marginBottom: 10 }}>
            <span>A comparar com</span>
            <span><strong>{p.name}</strong> · responsável <strong>{p.ownerName ?? p.ownerEmail}</strong></span>
          </div>
          {p.documents.length === 0 ? (
            <p className={styles.empty}>Sem documentos anexados.</p>
          ) : (
            p.documents.map((d) => (
              <div className={styles.doc} key={d.id}>
                <div>
                  <strong>{kindName(d.kind)}</strong>
                  <span className={styles.meta}>
                    {d.originalFilename ?? '—'}
                    {d.byteSize ? ` · ${Math.round(d.byteSize / 1024)} KB` : ''}
                  </span>
                  {d.reviewNote ? <span className={styles.meta}>{d.reviewNote}</span> : null}
                  <span className={`${styles.pill} ${
                    d.status === 'accepted' ? styles.ok
                    : d.status === 'rejected' ? styles.bad : styles.wait}`}>
                    {d.status === 'accepted' ? 'Aceite'
                      : d.status === 'rejected' ? 'Rejeitado' : 'Por rever'}
                  </span>
                  {d.status === 'accepted' && d.validUntil ? (
                    <span className={styles.meta}>Válido até {formatDay(d.validUntil)}</span>
                  ) : null}
                </div>
                <div className={styles.actions}>
                  <a className={`${styles.btn} ${styles.mute}`} style={{ textDecoration: 'none', alignSelf: 'flex-start' }}
                     href={`/api/admin/documento?id=${d.id}`} target="_blank" rel="noopener">
                    Abrir
                  </a>
                  <form action={doDecideDocument}>
                    <input type="hidden" name="providerId" value={p.id} />
                    <input type="hidden" name="documentId" value={d.id} />
                    <input type="hidden" name="decision" value="accepted" />
                    {/* An identity card's expiry: from the day after, it no
                        longer counts towards «Verificado» (0068). */}
                    <label className={styles.field} style={{ margin: '0 0 6px' }}>
                      <span className={styles.label}>Válido até <span className={styles.meta}>(opcional)</span></span>
                      <input className={styles.input} type="date" name="validUntil"
                             defaultValue={d.validUntil ?? ''} />
                    </label>
                    <button className={`${styles.btn} ${styles.go}`} type="submit">Aceitar</button>
                  </form>
                  <form action={doDecideDocument}>
                    <input type="hidden" name="providerId" value={p.id} />
                    <input type="hidden" name="documentId" value={d.id} />
                    <input type="hidden" name="decision" value="rejected" />
                    <div className={styles.chips}>
                      {DOC_REJECT_REASONS.map((r) => (
                        <button key={r} className={styles.chip} type="submit"
                                name="noteCanned" value={r}>
                          {r}
                        </button>
                      ))}
                    </div>
                    <input className={styles.input} name="noteText" placeholder="Outro motivo"
                           style={{ marginBottom: 6, minWidth: 180 }} />
                    <button className={`${styles.btn} ${styles.no}`} type="submit">Rejeitar</button>
                  </form>
                </div>
              </div>
            ))
          )}
        </div>

        <div className={styles.card} id="servicos">
          <h2>Serviços</h2>
          <p className={styles.note}>
            Como cada serviço se reserva. «Data inteira»: cada reserva confirmada ocupa um espaço
            nesse período. «Por horário»: várias reservas ao mesmo tempo, até ao limite (vazio: o
            limite partilhado do fornecedor). «Por pedido»: combinado caso a caso, não ocupa nada.
            A forma de reserva só muda quando o serviço não tem reservas em curso.
          </p>
          {p.services.length === 0 ? (
            <p className={styles.empty}>Nenhum serviço publicado ainda.</p>
          ) : (
            p.services.map((s: any) => (
              <form key={s.id} action={doSetServiceFulfilment} className={styles.item}
                    style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'end' }}>
                <input type="hidden" name="providerId" value={p.id} />
                <input type="hidden" name="serviceId" value={s.id} />
                <span style={{ flex: '1 1 200px' }}>
                  <strong>{s.name}</strong>
                  <span className={styles.meta}>{price(s)}</span>
                </span>
                <label className={styles.field} style={{ margin: 0 }}>
                  <span className={styles.label}>Reserva</span>
                  <select className={styles.select} name="model" defaultValue={s.fulfilment_model}>
                    <option value="exclusive_slot">Data inteira (um espaço)</option>
                    <option value="capacity_slot">Por horário (várias ao mesmo tempo)</option>
                    <option value="on_request">Por pedido</option>
                  </select>
                </label>
                <label className={styles.field} style={{ margin: 0, flex: '0 0 90px' }}>
                  <span className={styles.label}>Ao mesmo tempo</span>
                  <input className={styles.input} name="limit" type="number" min={1} max={1000}
                         defaultValue={s.concurrency_limit ?? ''} />
                </label>
                <button className={`${styles.btn} ${styles.mute}`} type="submit">Guardar</button>
              </form>
            ))
          )}
        </div>

        <div className={styles.card} id="decisao">
          <h2>Decisão</h2>
          <p className={styles.note}>
            Verificar publica o perfil imediatamente. Fica registado quem decidiu.
          </p>
          <div className={styles.row} style={{ marginBottom: 10 }}>
            <span>Selo</span><span>{BADGE_LABEL[badge]}</span>
          </div>
          {badge === 'grace' ? (
            <details className={styles.confirm} style={{ marginBottom: 14 }}>
              <summary>Aplicar a regra a este parceiro…</summary>
              <form action={doEndGrace}>
                <input type="hidden" name="providerId" value={p.id} />
                <p className={styles.note}>
                  Deixa de mostrar «Verificado» até {stillOpen.length === 1 ? 'o documento em falta ser aceite'
                    : 'os documentos em falta serem aceites'} ({stillOpen.map((i) => i.kind.name).join(', ')}).
                  Continua visível no site.
                </p>
                <button className={`${styles.btn} ${styles.no}`} type="submit">Aplicar a regra</button>
              </form>
            </details>
          ) : null}

          {p.verificationStatus !== 'verified' && p.verificationStatus !== 'suspended' ? (
            stillOpen.length === 0 ? (
              <form action={doVerify} style={{ marginBottom: 14 }}>
                <input type="hidden" name="providerId" value={p.id} />
                <button className={`${styles.btn} ${styles.go}`} type="submit">
                  Verificar e publicar
                </button>
              </form>
            ) : (
              <p className={styles.note}>
                Para verificar, aceite primeiro todos os documentos pedidos. Ainda não aceites:{' '}
                {stillOpen.map((i) => i.kind.name).join(', ')}. A base de dados recusa verificar sem eles.
              </p>
            )
          ) : null}

          {p.verificationStatus === 'suspended' ? (
            <form action={doReinstate} style={{ marginBottom: 14 }}>
              <input type="hidden" name="providerId" value={p.id} />
              <button className={`${styles.btn} ${styles.go}`} type="submit">Reactivar</button>
            </form>
          ) : null}

          {/* Reject only what is waiting for a decision (R035): a live
              supplier is suspended, not "rejected". Two steps, never one
              tap: choose a reason, then confirm. */}
          {p.verificationStatus === 'pending' ? (
            <details className={styles.confirm}>
              <summary>Rejeitar…</summary>
              <form action={doReject}>
                <input type="hidden" name="providerId" value={p.id} />
                <div className={styles.chips} role="radiogroup" aria-label="Motivo">
                  {PROVIDER_REJECT_REASONS.map((r) => (
                    <label key={r} className={styles.chipPick}>
                      <input type="radio" name="reasonCanned" value={r} />
                      <span>{r}</span>
                    </label>
                  ))}
                </div>
                <input className={styles.input} name="reasonText"
                       placeholder="Ou escreva o motivo — o fornecedor vê este texto" />
                <button className={`${styles.btn} ${styles.no}`} type="submit" style={{ marginTop: 10 }}>
                  Confirmar rejeição
                </button>
              </form>
            </details>
          ) : null}

          {p.verificationStatus !== 'suspended' ? (
            <details className={styles.confirm}>
              <summary>Suspender…</summary>
              <p className={styles.note}>
                O perfil e as fotografias saem do site de imediato e os novos pedidos são recusados.
                As reservas existentes continuam. O responsável recebe um email com o motivo e com a
                forma de contestar.
              </p>
              <form action={doSuspend}>
                <input type="hidden" name="providerId" value={p.id} />
                <input className={styles.input} name="reason" required placeholder="Motivo da suspensão" />
                <button className={`${styles.btn} ${styles.no}`} type="submit" style={{ marginTop: 10 }}>
                  Confirmar suspensão
                </button>
              </form>
            </details>
          ) : null}
        </div>

        <div className={styles.card} id="conta">
          <h2>Conta do responsável</h2>
          <p className={styles.note}>
            Suspender a conta impede o acesso a tudo, não apenas a este negócio.{' '}
            <a href={`/admin/utilizadores/${p.ownerId}`}>Ver a conta</a>
          </p>
          {isAccountStatusRefusal(accountRefusal) ? (
            <p className={styles.alert} style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
              Não foi possível alterar o estado da conta. {ACCOUNT_STATUS_REFUSAL_MESSAGE[accountRefusal]}
            </p>
          ) : null}
          <AccountStatusForm action={doSetAccountStatus} hidden={{ providerId: p.id, profileId: p.ownerId }}
                             status={p.ownerStatus} reason={p.ownerSuspensionReason}
                             open={accountRefusal === 'reason'} />
        </div>

        <div className={styles.card}>
          <h2>Histórico</h2>
          {p.history.length === 0 ? (
            <p className={styles.empty}>Sem alterações registadas.</p>
          ) : (
            p.history.map((h: any, i: number) => (
              <div className={styles.audit} key={i}>
                <span className={styles.when}>
                  {new Date(h.created_at).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}
                </span>{' '}
                <b>{h.actor_email ?? 'sistema'}</b>{' · '}
                {Object.keys(h.after).map((k) => (
                  <span key={k}>{k}: {JSON.stringify(h.before[k])} → {JSON.stringify(h.after[k])} </span>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
    </main>
  )
}
