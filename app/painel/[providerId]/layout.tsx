import { notFound, redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { myUnreadNotificationCount } from '@/lib/notifications'
import { dashboardCounts, ownedProvider } from '@/lib/painel'
import { hiddenForProvider } from '@/lib/moderation'
import { DashShell, type NavGroup } from '@/app/dash/DashShell'
import { ROLE_LABEL } from '@/app/dash/ClientShell'

/**
 * The supplier's dashboard shell (slice 50), around every page of one
 * business: its overview, bookings, quotes, reviews, photos and policy.
 */
export default async function SupplierLayout({
  children, params,
}: {
  children: React.ReactNode
  params: Promise<{ providerId: string }>
}) {
  const { providerId } = await params
  const profile = await currentProfile()
  if (!profile) redirect(`/entrar?next=/painel/${providerId}`)
  const provider = await ownedProvider(profile.id, providerId)
  // RLS hides other people's businesses: not found, never "forbidden".
  if (!provider) notFound()

  const [counts, unread, hidden] = await Promise.all([
    dashboardCounts(profile.id, providerId),
    myUnreadNotificationCount(profile.id).catch(() => 0),
    hiddenForProvider(profile.id, providerId),
  ])
  // A listing the NGUEZA team hid has no public page to open (slice 58c).
  const listingHidden = hidden.some((h) => h.targetType === 'provider')
  const base = `/painel/${provider.id}`

  const groups: NavGroup[] = [
    { items: [{ href: base, label: 'Visão geral', icon: 'home' }] },
    {
      title: 'Clientes',
      items: [
        { href: `${base}/calendario`, label: 'Calendário', icon: 'calendar' },
        { href: `${base}/reservas`, label: 'Reservas', icon: 'inbox', count: counts.pendingRequests },
        { href: `${base}/pedidos`, label: 'Pedidos de orçamento', icon: 'quote', count: counts.openQuotes },
        { href: `${base}/avaliacoes`, label: 'Avaliações', icon: 'star', count: counts.unansweredReviews },
      ],
    },
    {
      title: 'A sua página',
      items: [
        { href: `${base}/servicos`, label: 'Serviços e preços', icon: 'tag' },
        { href: `${base}/fotos`, label: 'Fotografias', icon: 'image' },
        ...(provider.supplierType === 'venue' ? [{ href: `${base}/espacos`, label: 'Espaços', icon: 'pin' }] : []),
        // Opening hours shape time-slot offerings (slice 59a); a venue with
        // only whole-date spaces has none to shape.
        ...(provider.supplierType !== 'venue' || provider.timeSlotServiceCount > 0
          ? [{ href: `${base}/horario`, label: 'Horário e ausências', icon: 'clock' }] : []),
        { href: `${base}/documentos`, label: 'Documentos', icon: 'file' },
        { href: `${base}/cancelamento`, label: 'Cancelamento', icon: 'policy' },
        { href: `${base}/dados`, label: 'Dados do negócio', icon: 'cog' },
      ],
    },
    {
      title: 'Conta',
      items: [
        // ?todos: /painel sends a single-business owner straight here (43c).
        { href: '/painel?todos=1', label: 'Os meus negócios', icon: 'store' },
        { href: '/conta', label: 'A minha conta', icon: 'user' },
      ],
    },
  ]

  return (
    <DashShell
      groups={groups}
      title={provider.name}
      primary={listingHidden
        ? { href: `${base}#moderacao`, label: 'Página escondida', icon: 'eye' }
        : provider.isPublished
          ? { href: `/fornecedor/${provider.slug}`, label: 'Ver a minha página', icon: 'eye' }
          : { href: `${base}#publicar`, label: 'Publicar o negócio', icon: 'check' }}
      account={{
        name: profile.fullName?.trim() || profile.email,
        roleLabel: `${ROLE_LABEL[profile.role] ?? profile.role} · ${provider.name}`,
        unread,
        href: '/conta/perfil',
      }}
    >
      {children}
    </DashShell>
  )
}
