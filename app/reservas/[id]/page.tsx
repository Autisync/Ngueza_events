import type { Metadata } from 'next'
import { BackLink } from '@/app/dash/parts'
import { notFound, redirect } from 'next/navigation'
import { reportHref } from '@/lib/report-labels'
import { currentProfile } from '@/lib/auth'
import { bookingDetail } from '@/lib/booking'
import {
  appointmentWhen, bookingRef, datedTierSteps, eventDay, formatWhen, nextStep, PLACE_LABEL, replacementKeepsDay,
  replacementSearchHref, STATUS_CLASS, STATUS_LABEL, statusLabel, TRANSITION_ERROR,
} from '@/lib/booking-labels'
import { normalizePhone, whatsappUrl } from '@/lib/safe'
import { myReviewForBooking } from '@/lib/moderation'
import { APPEAL_PATH, hiddenExplanation } from '@/lib/moderation-labels'
import { bookingPayments } from '@/lib/payments'
import { PAYMENT_STATUS_CLASS, PAYMENT_STATUS_LABEL } from '@/lib/payment-labels'
import { formatMinor, majorInput } from '@/lib/money'
import { paymentProgress } from '@/lib/payments'
import { refundEntitlement } from '@/lib/cancellation-policy'
import { eventTips } from '@/lib/event-tips'
import { planningContext } from '@/lib/provider'
import { eventWeather } from '@/lib/weather'
import { doAnswerRefund, doClientCancel } from '@/app/booking-actions'
import { REFUND_METHOD_PHRASE, refundsFor } from '@/lib/refunds'
import { formatLuanda } from '@/lib/notify'
import { doLeaveReview } from '@/app/review-actions'
import { PaymentProofUpload } from './PaymentProofUpload'
import styles from '../reservas.module.css'
import shared from '@/app/shared.module.css'
import { todayInLuanda } from '@/lib/safe'

/** Whole Kwanzas without ",00", as the parceiro's side of this page shows
 *  them (slice 43c; here since slice 86); cêntimos only when there are some. */
const kz = (minor: bigint) => formatMinor(minor, { compact: true })

export const metadata: Metadata = { title: 'A minha reserva', robots: { index: false } }
export const dynamic = 'force-dynamic'

export default async function ReservaDetalhe({
  params, searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ novo?: string; feito?: string; avaliado?: string; erro?: string }>
}) {
  const profile = await currentProfile()
  const { id } = await params
  if (!profile) redirect(`/entrar?next=/reservas/${id}`)

  const [booking, flags] = await Promise.all([bookingDetail(profile.id, id), searchParams])
  // RLS already hides someone else's booking, so an empty result here is
  // a genuine 404, not an authorisation leak worth a different message.
  if (!booking) notFound()

  const canCancel = ['requested', 'accepted', 'awaiting_payment', 'confirmed'].includes(booking.status)
  // The client's own review, hidden or not (slice 58c): its author reads
  // it either way, and is told when and why the team hid it.
  const myReview = booking.status === 'completed' ? await myReviewForBooking(profile.id, booking.id) : null
  const canReview = booking.status === 'completed' && !myReview
  const cancelled = booking.status === 'cancelled_client' || booking.status === 'cancelled_provider'
  const [payments, refunds] = await Promise.all([
    ['awaiting_payment', 'confirmed', 'cancelled_client', 'cancelled_provider'].includes(booking.status)
      ? bookingPayments(profile.id, booking.id) : Promise.resolve([]),
    cancelled ? refundsFor(profile.id, booking.id) : Promise.resolve([]),
  ])
  const cancelledAt = cancelled
    ? booking.history.filter((h) => h.toStatus === booking.status).at(-1)?.createdAt ?? null
    : null
  // What to prefill as "valor pago": the rest of the sinal while it is
  // outstanding, then the rest of the total (slice 31).
  const progress = paymentProgress(booking.totalMinor, payments)
  const deposit = booking.depositMinor === null ? null : BigInt(booking.depositMinor)
  const dueNow = deposit !== null && progress.declaredMinor < deposit
    ? deposit - progress.declaredMinor
    : progress.remainingMinor && progress.remainingMinor > 0n ? progress.remainingMinor : null
  // "Via S8, Talatona" already names the município; don't say it twice.
  const zone = booking.providerZone && !booking.providerAddress?.toLowerCase().includes(booking.providerZone.toLowerCase())
    ? booking.providerZone : null
  // An appointment at a distance has no place to go; at the client's home
  // the place is the client's own address (59c), whether or not the booking
  // is an appointment. Only the parceiro's premises, or a place not
  // stated, have the parceiro's street.
  const home = booking.serviceAddress
  const atClient = home !== null || booking.servicePlace === 'at_client'
  const atPremises = !atClient
    && (!booking.appointment || booking.servicePlace === null || booking.servicePlace === 'at_provider')
  const location = atPremises ? [booking.providerAddress, zone].filter(Boolean).join(', ') || null : null
  const next = nextStep({
    status: booking.status,
    providerName: booking.providerName,
    startsAt: booking.startsAt,
    expiresAt: booking.expiresAt,
    proofSubmitted: payments.some((p) => p.status === 'submitted' || p.status === 'confirmed'),
    dueNow: dueNow === null ? null : kz(dueNow),
    canReview,
    address: location,
    canContact: Boolean(booking.providerPhone || booking.providerWhatsapp),
    appointment: booking.appointment,
  })
  const showEntitlement = canCancel
    || booking.status === 'cancelled_client' || booking.status === 'cancelled_provider'
  const entitlement = showEntitlement ? await refundEntitlement(profile.id, booking.id) : null

  // Still worth planning for while the date could still happen —
  // requested/accepted/awaiting_payment/confirmed, the same set canCancel
  // already uses. Nothing to advise on once it's cancelled or past.
  const eventDateIso = canCancel
    ? new Date(booking.startsAt).toLocaleDateString('en-CA', { timeZone: 'Africa/Luanda' })
    : null
  // Weather only where the parceiro is, or where nothing says otherwise
  // (D11): NGUEZA never geocodes a client's address, and remote has no sky.
  const [weather, planning] = eventDateIso && atPremises
    ? await Promise.all([
        eventWeather(booking.providerId, eventDateIso),
        planningContext(booking.providerId),
      ])
    : [null, null]
  const tips = planning ? eventTips(planning.categorySlug, planning.supplierType) : null

  const cancelWord = booking.appointment ? 'Cancelar marcação' : 'Cancelar reserva'
  return (
    <main>
      <section className={styles.top}>
        <div className={styles.wrap}>
          <BackLink href="/reservas" label="As minhas reservas" />
          <h1 className={styles.title}>{booking.providerName}</h1>
        </div>
      </section>
      <div className={styles.wrap}>
        {flags.novo ? (
          <p className={`ngz-enviado ${styles.alert}`} role="status">
            {booking.appointment
              ? `Pedido de marcação enviado. O parceiro tem ${booking.expiresAt ? `até ${formatWhen(booking.expiresAt)}` : 'até à hora marcada'} para responder.`
              : 'Pedido enviado. O parceiro tem até 48 horas para responder.'}
          </p>
        ) : null}
        {flags.feito ? <p className={styles.alert}>Feito.</p> : null}
        {flags.avaliado ? <p className={styles.alert}>Avaliação publicada. Obrigado!</p> : null}
        {flags.erro ? (
          <p className={`${styles.alert} ${styles.alertBad}`}>
            {TRANSITION_ERROR[flags.erro] ?? TRANSITION_ERROR.dados}
          </p>
        ) : null}

        {next ? (
          // The one thing to do next, first — before any of the detail.
          <div className={styles.card}>
            <p style={{ margin: '0 0 8px' }}>
              <span className={`${styles.pill} ${next.tone === 'done' ? styles.ok : next.tone === 'act' ? styles.wait : styles.off}`} style={{ marginTop: 0 }}>Próximo passo</span>
            </p>
            <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 6px' }}>{next.title}</h2>
            <p style={{ margin: next.action ? '0 0 14px' : 0, color: 'var(--tinta-2)', fontSize: 'var(--texto-base)' }}>{next.detail}</p>
            {next.action ? (
              <a className={shared.button} style={{ display: 'inline-block', textDecoration: 'none' }}
                 href={next.action.href}
                 {...(next.action.href.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                {next.action.label}
              </a>
            ) : null}
          </div>
        ) : null}

        <div className={styles.card}>
          <span className={`${styles.pill} ${styles[STATUS_CLASS[booking.status]]}`}>
            {statusLabel(booking.status, booking.appointment)}
          </span>
          {booking.appointment ? (
            <div className={styles.row} style={{ marginTop: 14 }}>
              <span>Quando</span><span>{appointmentWhen(booking.startsAt, booking.endsAt)}</span>
            </div>
          ) : (
            <>
              <div className={styles.row} style={{ marginTop: 14 }}>
                <span>Data</span><span>{formatWhen(booking.startsAt)}</span>
              </div>
              <div className={styles.row}>
                <span>Até</span><span>{formatWhen(booking.endsAt)}</span>
              </div>
            </>
          )}
          {booking.serviceName ? (
            <div className={styles.row}><span>Serviço</span><span>{booking.serviceName}</span></div>
          ) : null}
          {booking.resourceName ? (
            <div className={styles.row}><span>Espaço</span><span>{booking.resourceName}</span></div>
          ) : null}
          {booking.partySize ? (
            <div className={styles.row}><span>Pessoas</span><span>{booking.partySize}</span></div>
          ) : null}
          {booking.notes ? (
            <div className={styles.row}><span>Observações</span><span>{booking.notes}</span></div>
          ) : null}
          <div className={styles.row}>
            <span>Parceiro</span>
            <span>{booking.providerPublic ? <a href={`/fornecedor/${booking.providerSlug}`}>{booking.providerName}</a> : booking.providerName}</span>
          </div>
          {atClient ? (
            // «Em sua casa», with the address the client gave (59c, D11).
            <>
              <div className={styles.row}>
                <span>Local</span>
                <span>
                  {PLACE_LABEL.at_client}
                  {home ? ` — ${[home.addressLine, home.locationName].filter(Boolean).join(', ')}` : ''}
                </span>
              </div>
              {home?.referencePoint ? (
                <div className={styles.row}><span>Ponto de referência</span><span>{home.referencePoint}</span></div>
              ) : null}
              {home?.accessNotes ? (
                <div className={styles.row}><span>Acesso</span><span>{home.accessNotes}</span></div>
              ) : null}
            </>
          ) : booking.appointment && booking.servicePlace ? (
            <div className={styles.row}>
              <span>Local</span>
              <span>{PLACE_LABEL[booking.servicePlace]}{location ? ` — ${location}` : ''}</span>
            </div>
          ) : location ? <div className={styles.row}><span>Local</span><span>{location}</span></div> : null}
          <div className={styles.row}><span>Referência</span><span><strong>{bookingRef(booking.id)}</strong></span></div>
        </div>

        {weather || tips ? (
          <div className={styles.card}>
            <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 4px' }}>Dicas para o dia</h2>
            {weather?.kind === 'forecast' ? (
              <p style={{ margin: '0 0 12px', fontSize: 'var(--texto-sm)' }}>
                <strong>Previsão para o dia:</strong> {weather.conditionLabel}, {weather.minC}°–{weather.maxC}°C,
                {' '}{weather.rainChancePercent}% de probabilidade de chuva.
              </p>
            ) : null}
            {weather?.kind === 'seasonal' ? (
              <p style={{ margin: '0 0 12px', color: 'var(--tinta-2)', fontSize: 'var(--texto-sm)' }}>
                <strong>Clima:</strong> {weather.note}
              </p>
            ) : null}
            {tips ? (
              <ul style={{ margin: '0 0 4px', paddingLeft: 20, fontSize: 'var(--texto-sm)', color: 'var(--tinta-2)' }}>
                {[...tips.specific, ...tips.general].map((tip) => (
                  <li key={tip} style={{ marginBottom: 6 }}>{tip}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {(payments.length > 0 && !cancelled) || booking.status === 'awaiting_payment' ? (
          <div className={styles.card} id="pagamento">
            <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 4px' }}>Pagamento</h2>
            <p style={{ margin: '0 0 12px', color: 'var(--tinta-2)', fontSize: 'var(--texto-sm)' }}>
              Paga directamente ao parceiro, fora da NGUEZA. Depois envie aqui o comprovativo;
              a reserva fica confirmada quando o parceiro confirmar que recebeu.
            </p>
            {booking.totalMinor !== null ? (
              <>
                <div className={styles.row}><span>Total acordado</span><span>{kz(BigInt(booking.totalMinor))}</span></div>
                {booking.depositMinor !== null ? (
                  <div className={styles.row}><span>Sinal a pagar agora</span><strong>{kz(BigInt(booking.depositMinor))}</strong></div>
                ) : null}
                <div className={styles.row}><span>Já declarado</span><span>{kz(progress.declaredMinor)}</span></div>
                {progress.remainingMinor !== null ? (
                  <div className={styles.row}><span>Por pagar</span><span>{kz(progress.remainingMinor)}</span></div>
                ) : null}
              </>
            ) : null}
            {booking.paymentInstructions ? (
              <div style={{ margin: '14px 0', padding: '12px 14px', borderRadius: 9,
                            background: 'var(--azul-050)', border: '1px solid var(--linha)' }}>
                <strong style={{ display: 'block', fontSize: 'var(--texto-sm)', marginBottom: 4 }}>Como pagar</strong>
                <span style={{ whiteSpace: 'pre-line', fontSize: 'var(--texto-base)' }}>{booking.paymentInstructions}</span>
                <span style={{ display: 'block', marginTop: 6, fontSize: 'var(--texto-sm)', color: 'var(--tinta-3)' }}>
                  Indique a referência {bookingRef(booking.id)} no pagamento. A NGUEZA nunca lhe pede
                  para pagar para outra conta.
                </span>
              </div>
            ) : null}
            {payments.map((p) => (
              <div className={styles.row} key={p.id}>
                <span>
                  {formatWhen(p.createdAt)}
                  {p.reference ? ` · ${p.reference}` : ''}
                </span>
                <span>
                  {kz(BigInt(p.amountMinor))}{' '}
                  <span className={`${styles.pill} ${styles[PAYMENT_STATUS_CLASS[p.status]]}`}>
                    {PAYMENT_STATUS_LABEL[p.status]}
                  </span>
                </span>
              </div>
            ))}
            {booking.status === 'awaiting_payment' ? (
              <div style={{ marginTop: payments.length > 0 ? 16 : 0 }}>
                <PaymentProofUpload bookingId={booking.id} defaultAmount={dueNow === null ? undefined : majorInput(dueNow)} />
              </div>
            ) : null}
          </div>
        ) : null}

        <SupplierContact booking={booking} />

        <p style={{ margin: '0 0 16px', fontSize: 'var(--texto-sm)', color: 'var(--tinta-3)' }}>
          Algo não está bem com esta {booking.appointment ? 'marcação' : 'reserva'}?{' '}
          <a href={`/ajuda?assunto=reserva&ref=${bookingRef(booking.id)}#contacto`}>Peça ajuda à NGUEZA</a>
          {' '}ou <a href={reportHref('booking', booking.id)} rel="nofollow">denuncie-a</a>.
        </p>

        {booking.status === 'unavailable' ? (
          <div className={styles.card}>
            <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 4px' }}>Esta data foi reservada por outro cliente</h2>
            <p style={{ margin: '0 0 12px', color: 'var(--tinta-2)', fontSize: 'var(--texto-sm)' }}>
              O seu pedido foi encerrado e não tem nada a pagar. Veja o que ainda está livre
              nesse dia, na mesma zona.
            </p>
            <a className={shared.button} style={{ display: 'inline-block', textDecoration: 'none' }} href={`/procurar?${new URLSearchParams({
              data: todayInLuanda(new Date(booking.startsAt)),
              zona: booking.providerLocationId,
              categoria: booking.providerCategoryId,
              ...(booking.partySize ? { pessoas: String(booking.partySize) } : {}),
            }).toString()}`}>
              Ver o que está livre nesse dia
            </a>
          </div>
        ) : null}

        {booking.status === 'cancelled_provider' ? (
          // Neutral facts, not a percentage (slice 47, review R013): the
          // client's cancellation tiers don't apply when the supplier cancels.
          <div className={styles.card}>
            <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 4px' }}>Cancelada pelo parceiro</h2>
            {cancelledAt ? (
              <div className={styles.row}><span>Quando</span>
                <span>{new Date(cancelledAt).toLocaleDateString('pt-AO', { timeZone: 'Africa/Luanda' })}</span></div>
            ) : null}
            {booking.cancellationReason ? (
              <div className={styles.row}><span>Motivo</span><span>{booking.cancellationReason}</span></div>
            ) : null}
            {progress.declaredMinor > 0n ? (
              <div className={styles.row}><span>O que declarou ter pago</span>
                <span>{kz(progress.declaredMinor)} ({payments.length} {payments.length === 1 ? 'comprovativo' : 'comprovativos'})</span></div>
            ) : null}
            <p style={{ margin: '10px 0 0', color: 'var(--tinta-2)', fontSize: 'var(--texto-sm)' }}>
              Os prazos de cancelamento da política aplicam-se quando é o cliente a cancelar,
              por isso não se aplicam aqui. Se já tinha pago, combine a devolução com o
              parceiro — a NGUEZA não guarda nem transfere dinheiro.
            </p>
            {/* Slice 47b: the next thing they need is someone else for the
                same day: same kind of service, same zone, same date. */}
            <p style={{ margin: '14px 0 0' }}>
              <a className={shared.button} style={{ display: 'inline-block', textDecoration: 'none' }}
                 href={replacementSearchHref({
                   startsAt: booking.startsAt,
                   categoryId: booking.serviceCategoryId ?? booking.providerCategoryId,
                   locationId: booking.providerLocationId,
                   partySize: booking.partySize,
                 })}>
                {replacementKeepsDay(booking.startsAt) ? 'Ver alternativas nesse dia' : 'Ver alternativas'}
              </a>
            </p>
            <p style={{ margin: '8px 0 0', color: 'var(--tinta-2)', fontSize: 'var(--texto-sm)' }}>
              Precisa de ajuda para encontrar alternativa?{' '}
              <a href={`/ajuda?assunto=reserva&ref=${bookingRef(booking.id)}#contacto`}>Fale com a NGUEZA</a>.
            </p>
          </div>
        ) : null}

        {refunds.length > 0 ? (
          // The supplier's statements of what they returned; the client
          // answers each, once (0045).
          <div className={styles.card} id="devolucao">
            <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 4px' }}>Devolução</h2>
            {refunds.map((r) => (
              <div key={r.id} style={{ borderBottom: '1px solid var(--linha)', padding: '10px 0' }}>
                <p style={{ margin: 0 }}>
                  {booking.providerName} diz que lhe devolveu <strong>{kz(r.amountMinor)}</strong>{' '}
                  por {REFUND_METHOD_PHRASE[r.method]}{r.reference ? ` (ref. ${r.reference})` : ''}.
                </p>
                {r.clientResponse ? (
                  <>
                    <p style={{ margin: '6px 0 0' }}>
                      <span className={`${styles.pill} ${r.clientResponse === 'received' ? styles.ok : styles.bad}`}>
                        {r.clientResponse === 'received' ? 'Confirmou que recebeu' : 'Disse que não recebeu'}
                      </span>
                    </p>
                    {r.clientResponse === 'disputed' && r.helpRespondBy ? (
                      // The help request the dispute opened (0067), read under
                      // RLS: it is the client's own.
                      <p style={{ margin: '8px 0 0', color: 'var(--tinta-2)', fontSize: 'var(--texto-sm)' }}>
                        Abrimos um pedido de ajuda à equipa NGUEZA. Respondemos por email até{' '}
                        {formatLuanda(r.helpRespondBy)} (hora de Luanda).
                      </p>
                    ) : null}
                  </>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
                    <form action={doAnswerRefund}>
                      <input type="hidden" name="bookingId" value={booking.id} />
                      <input type="hidden" name="attestationId" value={r.id} />
                      <input type="hidden" name="response" value="received" />
                      <button className={styles.submit} type="submit">Recebi</button>
                    </form>
                    <details style={{ flex: '1 1 220px' }}>
                      <summary className={styles.btn} style={{ display: 'inline-block', listStyle: 'none' }}>Não recebi…</summary>
                      <form action={doAnswerRefund} style={{ marginTop: 10 }}>
                        <input type="hidden" name="bookingId" value={booking.id} />
                        <input type="hidden" name="attestationId" value={r.id} />
                        <input type="hidden" name="response" value="disputed" />
                        <label className={styles.field}>
                          <span className={styles.label}>O que aconteceu? <span style={{ fontWeight: 400 }}>(o parceiro vê)</span></span>
                          <textarea className={styles.area} name="note" maxLength={1000}
                                    placeholder="Por exemplo: o valor não chegou à minha conta." />
                        </label>
                        <button className={styles.btn} type="submit">Confirmar que não recebi</button>
                      </form>
                    </details>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : null}

        {entitlement ? (
          <div className={styles.card}>
            <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 4px' }}>
              {entitlement.isFinal ? 'Reembolso a que tem direito' : 'Se cancelar hoje'}
            </h2>
            <p style={{ margin: '0 0 12px', color: 'var(--tinta-2)', fontSize: 'var(--texto-sm)' }}>
              Segundo a política «{entitlement.policyName}» do parceiro. O reembolso em si é
              combinado directamente com o parceiro — a NGUEZA não guarda nem transfere dinheiro.
            </p>
            <div className={styles.row}>
              <span>{entitlement.isFinal ? 'Reembolso' : 'Reembolso estimado agora'}</span>
              <span><strong>{entitlement.refundPct}%</strong></span>
            </div>
            {!entitlement.isFinal && entitlement.tiers.length > 0 ? (
              <>
                <p style={{ margin: '14px 0 4px', fontSize: 'var(--texto-sm)', fontWeight: 600 }}>Se cancelar…</p>
                {datedTierSteps(entitlement.tiers, booking.startsAt).map((step) => (
                  <div className={styles.row} key={step.label}
                       style={step.past ? { color: 'var(--tinta-3)', textDecoration: 'line-through' } : undefined}>
                    <span>{step.label}</span><span>{step.refundPct}% de volta</span>
                  </div>
                ))}
              </>
            ) : null}
          </div>
        ) : null}

        {canCancel ? (
          // Two steps (slice 86): a cancellation cannot be undone, and one tap
          // on a phone used to do it. What it costs is said before, not after.
          <details className={styles.cancelBox}>
            <summary>{cancelWord}…</summary>
            <ul className={styles.consequences}>
              <li>Não pode ser desfeito: {booking.appointment ? 'a hora' : 'a data'} fica livre para outros clientes.</li>
              {entitlement && !entitlement.isFinal ? (
                <li>
                  Se já pagou, o reembolso estimado hoje é de <strong>{entitlement.refundPct}%</strong>,
                  combinado directamente com o parceiro.
                </li>
              ) : null}
              <li>O parceiro é avisado por email.</li>
            </ul>
            <form action={doClientCancel}>
              <input type="hidden" name="bookingId" value={booking.id} />
              <button className={styles.btn} type="submit">Sim, {cancelWord.toLowerCase()}</button>
            </form>
          </details>
        ) : null}

        {canReview ? (
          <div className={styles.card} id="avaliar">
            <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 4px' }}>Deixe a sua avaliação</h2>
            <p style={{ margin: '0 0 16px', color: 'var(--tinta-2)', fontSize: 'var(--texto-sm)' }}>
              Como a reserva foi feita através da NGUEZA, a sua avaliação fica marcada como
              «Reserva verificada».
            </p>
            <form action={doLeaveReview}>
              <input type="hidden" name="bookingId" value={booking.id} />
              <input type="hidden" name="providerId" value={booking.providerId} />
              {/* A fieldset, not a label wrapping labels; no star pre-selected,
                  so the score is the client's choice rather than a default
                  they forgot to change. */}
              <fieldset className={styles.field} style={{ border: 0, padding: 0, margin: '0 0 18px' }}>
                <legend className={styles.label}>Avaliação geral</legend>
                <span className={styles.stars}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <label className={styles.star} key={n}>
                      <input type="radio" name="ratingOverall" value={n} required
                             aria-label={n === 1 ? '1 estrela' : `${n} estrelas`} />
                      <span aria-hidden="true">★</span>
                    </label>
                  ))}
                </span>
              </fieldset>
              <label className={styles.field}>
                <span className={styles.label}>Comentário <span style={{ color: 'var(--tinta-3)', fontWeight: 400 }}>(opcional)</span></span>
                <textarea className={styles.area} name="comment" maxLength={2000} rows={3} />
              </label>
              <button className={styles.submit} type="submit">Publicar avaliação</button>
            </form>
          </div>
        ) : null}

        {myReview ? (
          <div className={styles.card} id="avaliacao">
            <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 4px' }}>A sua avaliação</h2>
            {myReview.hiddenReason ? (
              <p className={`${styles.alert} ${styles.alertBad}`} role="note" style={{ margin: '8px 0 12px' }}>
                <strong>{hiddenExplanation('review', myReview.hiddenReason).title}.</strong>{' '}
                {hiddenExplanation('review', myReview.hiddenReason).body}{' '}
                <a href={APPEAL_PATH}>Pedir nova análise</a>
              </p>
            ) : null}
            <p style={{ margin: 0, color: 'var(--tinta-2)', fontSize: 'var(--texto-base)' }}>
              <span aria-label={`${myReview.ratingOverall} de 5 estrelas`}>
                {'★'.repeat(myReview.ratingOverall)}{'☆'.repeat(5 - myReview.ratingOverall)}
              </span>
              {myReview.comment ? <><br />{myReview.comment}</> : null}
            </p>
          </div>
        ) : null}

        <div className={styles.card}>
          <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 12px' }}>Histórico</h2>
          {booking.history.map((h, i) => (
            <div className={styles.history} key={i}>
              {formatWhen(h.createdAt)} — {h.fromStatus ? `${STATUS_LABEL[h.fromStatus as keyof typeof STATUS_LABEL] ?? h.fromStatus} → ` : ''}
              {STATUS_LABEL[h.toStatus as keyof typeof STATUS_LABEL] ?? h.toStatus}
            </div>
          ))}
        </div>
      </div>
    </main>
  )
}

/** How the client reaches the supplier. Straight to the supplier's own
 *  number — not through /api/contacto, which counts pre-booking contact
 *  (§32 leakage); talking about a booking already made is not leakage. */
function SupplierContact({ booking }: { booking: NonNullable<Awaited<ReturnType<typeof bookingDetail>>> }) {
  const whatsapp = normalizePhone(booking.providerWhatsapp)
  const phone = normalizePhone(booking.providerPhone)
  if (!whatsapp && !phone) return null
  const hello = `Olá! Escrevo sobre o meu pedido de reserva na NGUEZA para ${eventDay(booking.startsAt)} (ref. ${bookingRef(booking.id)}).`
  return (
    <div className={styles.card} id="contacto">
      <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)', margin: '0 0 4px' }}>Falar com {booking.providerName}</h2>
      <p style={{ margin: '0 0 12px', color: 'var(--tinta-2)', fontSize: 'var(--texto-sm)' }}>
        Referência da reserva: <strong>{bookingRef(booking.id)}</strong>. Indique-a ao parceiro.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        {whatsapp ? (
          <a className={shared.button} style={{ display: 'inline-block', textDecoration: 'none' }}
             href={whatsappUrl(whatsapp, hello)} target="_blank" rel="noopener noreferrer">
            WhatsApp
          </a>
        ) : null}
        {phone ? (
          <a className={shared.button}
             style={{ display: 'inline-block', textDecoration: 'none', background: 'var(--branco)',
                      color: 'var(--azul-700)', border: '1px solid var(--azul-500)' }}
             href={`tel:${phone}`}>
            Ligar
          </a>
        ) : null}
      </div>
    </div>
  )
}
