import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { SESSION_LIST_LIMIT, mySessions } from '@/lib/sessions'
import { describeSeconds, limitsFor } from '@/lib/session-policy'
import { activityLabel, deviceLabel, formatSessionTime, maskIp } from '@/lib/session-labels'
import { Icon } from '@/app/SiteHeader'
import { Card, Grid, PageHead, Pill, dash } from '@/app/dash/parts'
import { doEndAllSessions, doEndOtherSessions, doEndSession } from './actions'

export const metadata: Metadata = { title: 'Sessões e dispositivos', robots: { index: false } }
export const dynamic = 'force-dynamic'

/**
 * The devices signed in to this account (slice 40b), and a way to sign
 * any of them out. Server-rendered, no client JavaScript: every button is
 * a form posting to a server action.
 */
export default async function Sessoes({
  searchParams,
}: { searchParams: Promise<{ feito?: string; n?: string; erro?: string }> }) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/conta/sessoes')
  const flags = await searchParams
  const sessions = await mySessions(profile)
  const others = sessions.filter((s) => !s.isCurrent)
  // The list stops at SESSION_LIST_LIMIT; "ending the others" ends them
  // all, so past it no exact number is promised.
  const capped = sessions.length >= SESSION_LIST_LIMIT
  const limits = limitsFor(profile.role)
  const now = new Date()
  const n = Number.parseInt(flags.n ?? '', 10) || 0

  const done =
    flags.feito === 'uma' ? 'Sessão terminada. Esse dispositivo terá de entrar novamente.'
    : flags.feito === 'outras'
      ? n === 0 ? 'Não havia outras sessões abertas.'
        : n === 1 ? 'Terminámos 1 sessão noutro dispositivo.'
        : `Terminámos ${n} sessões noutros dispositivos.`
    : null

  return (
    <>
      <PageHead
        title="Sessões e dispositivos"
        sub="Os dispositivos com sessão iniciada na sua conta. Se não reconhecer algum, termine essa sessão e altere a palavra-passe."
        crumb={{ href: '/conta/perfil', label: 'Perfil e segurança' }}
      />

      {done ? <p className={`${dash.alert} ${dash.alertOk}`} role="status">{done}</p> : null}
      {flags.erro ? (
        <p className={dash.alert} role="alert">Não foi possível terminar essa sessão. Pode já ter terminado.</p>
      ) : null}

      <Grid kind="one">
        <Card title="Sessões activas" count={capped ? `${SESSION_LIST_LIMIT}+` : sessions.length}
              note={`Por segurança, uma sessão termina ao fim de ${describeSeconds(limits.idleSeconds)} sem actividade e, em qualquer caso, ${describeSeconds(limits.absoluteSeconds)} depois de entrar.`}>
          <ul className={dash.rows}>
            {sessions.map((s) => {
              const ip = maskIp(s.ip)
              return (
                <li className={dash.row} key={s.id}>
                  <span className={dash.deviceTile} aria-hidden="true">
                    <Icon name="device" size={20} />
                  </span>
                  <span className={dash.rowMain}>
                    <span className={dash.rowTitle}>
                      {deviceLabel(s.userAgent)}{' '}
                      {s.isCurrent ? <Pill tone="info">Esta sessão</Pill> : null}
                    </span>
                    <span className={dash.rowMeta}>
                      {s.isCurrent ? 'Activa agora' : `Última actividade ${activityLabel(s.lastActiveAt, now)}`}
                      {ip ? ` · IP ${ip}` : ''}
                    </span>
                    <span className={dash.rowMeta}>Entrou a {formatSessionTime(s.createdAt)}</span>
                  </span>
                  <span className={dash.rowSide}>
                    {s.isCurrent ? (
                      <form action="/sair" method="post">
                        <button className={`${dash.btn} ${dash.btnGhost} ${dash.btnSm}`} type="submit">Sair</button>
                      </form>
                    ) : (
                      <form action={doEndSession}>
                        <input type="hidden" name="session" value={s.id} />
                        <button className={`${dash.btn} ${dash.btnGhost} ${dash.btnSm}`} type="submit"
                                aria-label={`Terminar a sessão em ${deviceLabel(s.userAgent)}`}>Terminar</button>
                      </form>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        </Card>
      </Grid>

      <Grid kind="halves">
        <Card title="Terminar as outras sessões"
              note="Fica com a sessão aberta neste dispositivo. Os outros terão de entrar novamente.">
          <form action={doEndOtherSessions}>
            <button className={`${dash.btn} ${dash.btnGhost}`} type="submit" disabled={others.length === 0}>
              {others.length === 0 ? 'Não há outras sessões'
                : capped ? 'Terminar todas as outras sessões'
                : others.length === 1 ? 'Terminar a outra sessão' : `Terminar as outras ${others.length} sessões`}
            </button>
          </form>
        </Card>
        <Card title="Terminar todas as sessões"
              note="Inclui esta: terá de entrar novamente neste dispositivo também.">
          <form action={doEndAllSessions}>
            <button className={`${dash.btn} ${dash.btnDanger}`} type="submit">Terminar todas</button>
          </form>
        </Card>
      </Grid>
    </>
  )
}
