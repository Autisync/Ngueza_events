import type { Metadata } from 'next'
import { BackLink } from '@/app/dash/parts'
import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { formatMinor } from '@/lib/money'
import { myQuoteRequests, offersOnRequest, type QuoteRequest } from '@/lib/quotes'
import { doAcceptOffer, doCloseQuoteRequest } from '../../quote-actions'
import { paginate } from '@/app/ui/paginate'
import { Pager } from '@/app/ui/Pager'
import styles from '../../painel/painel.module.css'

export const metadata: Metadata = { title: 'Os meus pedidos de orçamento', robots: { index: false } }
export const dynamic = 'force-dynamic'

const STATUS_LABEL: Record<QuoteRequest['status'], string> = {
  open: 'Aberto', closed: 'Fechado', expired: 'Expirado',
}
const STATUS_CLASS: Record<QuoteRequest['status'], string> = {
  open: 'pillOk', closed: 'pillOff', expired: 'pillOff',
}

/** An offer's row: a link to the supplier's page, or the same row without
 *  one when that page is closed to the public. */
function OfferRow({ href, children }: { href: string | null; children: ReactNode }) {
  return href
    ? <a className={styles.item} style={{ border: 0 }} href={href}>{children}</a>
    : <div className={styles.item} style={{ border: 0 }}>{children}</div>
}

function when(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString('pt-PT', { timeZone: 'Africa/Luanda', dateStyle: 'long' })
}

export default async function MeusPedidos({
  searchParams,
}: { searchParams: Promise<{ enviado?: string; erro?: string; pagina?: string }> }) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/conta/pedidos')

  const [requests, { enviado, erro, pagina }] = await Promise.all([myQuoteRequests(profile.id), searchParams])
  const offersByRequest = await Promise.all(
    requests.map((r) => offersOnRequest(profile.id, r.id)),
  )

  const page = paginate(requests, pagina)

  return (
    <main>
      <section className={styles.top}>
        <div className={styles.wrap}>
          <BackLink href="/conta" label="A minha conta" />
          <h1 className={styles.title}>Os meus pedidos de orçamento</h1>
        </div>
      </section>

      <div className={styles.wrap}>
        {enviado ? <p className={`ngz-enviado ${styles.alert} ${styles.ok}`} role="status">Pedido enviado aos parceiros.</p> : null}
        {erro === 'proposta' ? (
          <p className={styles.alert}>
            Não foi possível aceitar essa proposta — pode já ter sido decidida. Actualize a página.
          </p>
        ) : null}
        {erro === 'indisponivel' ? (
          <p className={styles.alert}>
            Esse parceiro não está disponível na NGUEZA de momento, por isso a proposta não pode ser aceite.
            O seu pedido continua aberto às outras propostas.
          </p>
        ) : null}

        <p style={{ marginBottom: 18 }}>
          <a className={styles.submit} href="/pedir-orcamento"
             style={{ display: 'inline-block', textDecoration: 'none' }}>
            Novo pedido
          </a>
        </p>

        {requests.length === 0 ? (
          <p className={styles.empty}>
            Ainda não fez nenhum pedido de orçamento. <a href="/pedir-orcamento">Pedir agora</a>
          </p>
        ) : (
          page.items.map((r) => {
            const offers = offersByRequest[requests.indexOf(r)] ?? []
            return (
              <div className={styles.card} key={r.id}>
                <div className={styles.state}>
                  <span className={`${styles.pill} ${styles[STATUS_CLASS[r.status]]}`}>
                    {STATUS_LABEL[r.status]}
                  </span>
                  <span className={styles.pill} style={{ background: 'var(--azul-050)', color: 'var(--tinta-2)' }}>
                    {r.categoryName} · {r.locationName}
                  </span>
                </div>
                <p className={styles.note} style={{ marginBottom: 10 }}>{r.description}</p>
                <p className={styles.hint} style={{ marginBottom: 16 }}>
                  {r.eventDate ? `Data pretendida: ${when(r.eventDate)} · ` : null}
                  {r.capacity ? `${r.capacity} pessoas · ` : null}
                  Publicado em {when(r.createdAt)}
                </p>

                <h2 style={{ fontSize: 'var(--texto-xl)', lineHeight: 'var(--entrelinha-2xl)' }}>
                  {offers.length === 0 ? 'Ainda sem propostas' : `${offers.length} proposta(s)`}
                </h2>
                {offers.length > 0 ? (
                  <div className={styles.list} style={{ marginTop: 8 }}>
                    {offers.map((o) => (
                      <div key={o.id} style={{ borderBottom: '1px solid var(--linha)' }}>
                        {/* A listing that is not public (hidden, suspended,
                            unpublished) has no page to open: the offer is
                            shown, not linked, and cannot be accepted. */}
                        <OfferRow href={o.providerPublic ? `/fornecedor/${o.providerSlug}` : null}>
                          <span>
                            <strong>{o.providerName}</strong>
                            {o.message ? <span className={styles.meta}>{o.message}</span> : null}
                            {o.status === 'withdrawn' ? (
                              <span className={styles.meta}>Proposta retirada</span>
                            ) : null}
                            {o.status === 'accepted' ? (
                              <span className={styles.meta}>Proposta aceite</span>
                            ) : null}
                            {!o.providerPublic ? (
                              <span className={styles.meta}>
                                Este parceiro não está disponível de momento. A proposta não pode ser aceite.
                              </span>
                            ) : null}
                          </span>
                          <span className={styles.price}>{formatMinor(o.priceMinor)}</span>
                        </OfferRow>
                        {o.status === 'submitted' && r.status === 'open' && o.providerPublic ? (
                          <form action={doAcceptOffer} style={{ padding: '0 16px 12px' }}>
                            <input type="hidden" name="offerId" value={o.id} />
                            <button className={styles.submit} type="submit">
                              Aceitar esta proposta
                            </button>
                          </form>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}

                {r.status === 'open' ? (
                  <form action={doCloseQuoteRequest} style={{ marginTop: 14 }}>
                    <input type="hidden" name="quoteRequestId" value={r.id} />
                    <button className={`${styles.submit} ${styles.ghost}`} type="submit">
                      Encerrar pedido
                    </button>
                  </form>
                ) : null}
              </div>
            )
          })
        )}
        <Pager page={page} path="/conta/pedidos" label="Páginas de pedidos" />
      </div>
    </main>
  )
}
