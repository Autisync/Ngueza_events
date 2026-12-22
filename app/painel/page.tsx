import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { myUnreadNotificationCount } from '@/lib/notifications'
import { ownedProviders, pendingRequestsByProvider } from '@/lib/painel'
import { responseDeadline } from '@/lib/booking-labels'
import { verificationLabel } from '@/lib/painel-labels'
import { Icon } from '@/app/SiteHeader'
import { DashShell } from '@/app/dash/DashShell'
import { ROLE_LABEL } from '@/app/dash/ClientShell'
import { Card, Empty, Grid, PageHead, Pill, dash } from '@/app/dash/parts'

export const metadata: Metadata = { title: 'Os meus negócios', robots: { index: false } }
export const dynamic = 'force-dynamic'

const TONE: Record<string, 'good' | 'warn' | 'bad' | 'neutral'> = {
  pillOk: 'good', pillWait: 'warn', pillBad: 'bad', pillOff: 'neutral',
}

/** Every business the parceiro owns (slice 50 look). */
export default async function Painel({ searchParams }: { searchParams: Promise<{ todos?: string }> }) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')

  const [providers, unread, pending, { todos }] = await Promise.all([
    ownedProviders(profile.id), myUnreadNotificationCount(profile.id).catch(() => 0),
    pendingRequestsByProvider(profile.id), searchParams,
  ])
  // One business: straight to it, where its requests are (slice 43c, P1).
  // Not for a suspended one, whose page has nothing to act on, and not
  // when the business page's own «Os meus negócios» link asked for the list.
  if (providers.length === 1 && providers[0]!.verificationStatus !== 'suspended' && !todos) {
    redirect(`/painel/${providers[0]!.id}`)
  }
  const waiting = [...pending.values()].reduce((n, p) => n + p.count, 0)

  return (
    <DashShell
      title="Os meus negócios"
      groups={[
        { items: [{ href: '/painel', label: 'Os meus negócios', icon: 'store' }] },
        {
          title: 'Conta',
          items: [
            { href: '/conta', label: 'A minha conta', icon: 'user' },
            { href: '/conta/notificacoes', label: 'Notificações', icon: 'bell', count: unread },
          ],
        },
      ]}
      primary={{ href: '/registar-negocio', label: 'Registar negócio', icon: 'plus' }}
      account={{
        name: profile.fullName?.trim() || profile.email,
        roleLabel: ROLE_LABEL[profile.role] ?? profile.role,
        unread,
        href: '/conta/perfil',
      }}
    >
      <PageHead
        title="Os meus negócios"
        sub={providers.length === 0
          ? 'Ainda não registou nenhum negócio.'
          : waiting > 0
            ? `${waiting} ${waiting === 1 ? 'pedido de reserva por responder' : 'pedidos de reserva por responder'}. Responda antes do prazo, ou o pedido expira.`
            : `${providers.length} ${providers.length === 1 ? 'negócio' : 'negócios'}. Escolha um para ver as reservas, os pedidos e as avaliações.`}
      />

      {providers.length === 0 ? (
        <Grid kind="one">
          <Card title="Comece por registar o seu negócio">
            <Empty icon="store">
              <p style={{ margin: 0 }}>Leva dois minutos. Depois adiciona preços e envia os documentos para verificação.</p>
              <a className={`${dash.btn} ${dash.btnPrimary}`} href="/registar-negocio">Registar negócio</a>
            </Empty>
          </Card>
        </Grid>
      ) : (
        <div className={dash.events}>
          {providers.map((p) => {
            const s = verificationLabel(p.verificationStatus, p.documentCount)
            const req = pending.get(p.id)
            const deadline = req ? responseDeadline(req.nextDeadline) : null
            return (
              <a className={dash.event} key={p.id} href={`/painel/${p.id}`}>
                <div className={dash.eventTop}>
                  <span className={dash.eventIcon}><Icon name={p.supplierType === 'venue' ? 'pin' : 'store'} size={20} /></span>
                  <span className={dash.eventChip}>{p.supplierType === 'venue' ? 'Espaço' : 'Serviço'}</span>
                </div>
                <h3 className={dash.eventTitle}>{p.name}</h3>
                <div className={dash.headActions} style={{ gap: 6 }}>
                  <Pill tone={TONE[s.cls] ?? 'neutral'}>{s.label}</Pill>
                  {p.isPublished ? <Pill tone="good">Visível</Pill> : <Pill>Não visível</Pill>}
                  <Pill>{p.serviceCount} {p.serviceCount === 1 ? 'serviço' : 'serviços'}</Pill>
                </div>
                {req ? (
                  <p className={dash.rowMeta} style={{ margin: '10px 0 0', color: 'var(--azul-900)' }}>
                    <strong>{req.count === 1 ? '1 pedido por responder' : `${req.count} pedidos por responder`}</strong>
                    {deadline ? (deadline.overdue ? '' : ` · o primeiro até ${deadline.at}`) : ''}
                  </p>
                ) : null}
              </a>
            )
          })}
        </div>
      )}
    </DashShell>
  )
}
