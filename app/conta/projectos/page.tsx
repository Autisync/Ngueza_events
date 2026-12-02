import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { activeEventTypes, myPlans } from '@/lib/projects'
import { Icon } from '@/app/SiteHeader'
import { Card, Empty, Grid, PageHead, dash } from '@/app/dash/parts'
import { PlanCard } from './PlanCard'

export const metadata: Metadata = { title: 'Os meus projectos', robots: { index: false } }
export const dynamic = 'force-dynamic'

/** Every plan the client has, as cards (slice 50). */
export default async function Eventos({
  searchParams,
}: { searchParams: Promise<{ arquivados?: string; arquivado?: string }> }) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/conta/projectos')
  const { arquivados, arquivado } = await searchParams
  const archived = arquivados === '1'
  const [plans, types] = await Promise.all([
    myPlans(profile.id, { archived }),
    archived ? Promise.resolve([]) : activeEventTypes(),
  ])

  return (
    <>
      <PageHead
        title={archived ? 'Projectos arquivados' : 'Os meus projectos'}
        sub={archived
          ? 'Projectos que arquivou. Pode reabrir qualquer um.'
          : 'Cada projecto com a lista do que é preciso, quanto custa e até quando reservar.'}
        crumb={archived ? { href: '/conta/projectos', label: 'Os meus projectos' } : undefined}
        actions={archived ? undefined : (
          <>
            <a className={`${dash.btn} ${dash.btnGhost}`} href="/conta/projectos?arquivados=1">Arquivados</a>
            <a className={`${dash.btn} ${dash.btnPrimary}`} href="/conta/projectos/novo"><Icon name="plus" size={18} />Novo projecto</a>
          </>
        )}
      />

      {arquivado ? <p className={`${dash.alert} ${dash.alertOk}`} role="status">Projecto arquivado.</p> : null}

      {plans.length === 0 ? (
        <Grid kind="one">
          <Card>
            {archived ? (
              <Empty icon="party"><p style={{ margin: 0 }}>Nenhum projecto arquivado.</p></Empty>
            ) : (
              <Empty icon="party">
                <p style={{ margin: 0, maxWidth: '60ch' }}>
                  Escolha o que quer organizar e a NGUEZA prepara a lista do que é preciso: o local, a
                  comida, a música, as fotografias. Cada coisa com uma estimativa de custo e a data até
                  à qual a deve reservar.
                </p>
                <div className={dash.headActions}>
                  {types.map((t) => (
                    <a key={t.id} className={`${dash.btn} ${dash.btnGhost} ${dash.btnSm}`}
                       href={`/conta/projectos/novo?tipo=${t.slug}`}>{t.name}</a>
                  ))}
                </div>
              </Empty>
            )}
          </Card>
        </Grid>
      ) : (
        <div className={dash.events}>
          {plans.map((p) => <PlanCard key={p.id} plan={p} />)}
        </div>
      )}
    </>
  )
}
