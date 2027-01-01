import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { recentRuns } from '@/lib/jobs'
import { switches } from '@/lib/switches'
import { siteHealth } from '@/lib/health'
import { CHECK_LABEL } from '@/lib/health-labels'
import { doSetSwitch } from '../actions'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Estado do site', robots: { index: false } }
export const dynamic = 'force-dynamic'

const SWITCH_LABEL: Record<string, { title: string; effect: string }> = {
  bookings_paused: {
    title: 'Suspender novos pedidos de reserva',
    effect: 'Ninguém consegue pedir uma reserva nova. As existentes continuam: aceitar, pagar, confirmar, cancelar. Os parceiros continuam a poder bloquear datas.',
  },
  signups_paused: {
    title: 'Suspender a criação de contas',
    effect: 'A página «Criar conta» mostra o aviso e não cria contas. Quem já tem conta continua a entrar.',
  },
  // Slice 59a: unlike the two above, «ligado» ALLOWS something.
  home_visits_open: {
    title: 'Permitir serviços em casa do cliente',
    effect: 'Ligado, os parceiros podem marcar um serviço como «Em casa do cliente». Desligado, ninguém o escolhe de novo; os que já o têm mantêm-no. Só ligar depois de publicada a actualização da Política de Privacidade sobre as moradas dos clientes.',
  },
}

/**
 * Is the site working, and the switches for when it is not (slice 92; both
 * were on /admin until then). /admin shows a red bar leading here when a
 * check fails or something is suspended.
 */
export default async function Estado() {
  const profile = await adminProfile()
  const [counts, health, runs, flips] = await Promise.all([
    queueCounts(profile.id), siteHealth(), recentRuns(profile.id, 6), switches(),
  ])
  const failed = health.filter((h) => !h.healthy).length

  return (
    <main>
      <Chrome title="Estado do site" active="estado" counts={counts} />
      <div className={styles.wrap}>
        {/* Slice 34: if the cron container stops, held dates are never
            released and no email goes out: said here, and on /admin. */}
        <div className={styles.card}>
          <h2>Tarefas agendadas e páginas públicas</h2>
          <p className={styles.note}>
            {failed === 0 ? 'Está tudo a funcionar. ' : `${failed} ${failed === 1 ? 'verificação falhou' : 'verificações falharam'}. `}
            O mesmo estado que <a href="/api/saude">/api/saude</a> mostra ao serviço de monitorização, com até
            45 segundos de atraso.
          </p>
          {[...health].sort((a, b) => Number(a.healthy) - Number(b.healthy)).map((h) => (
            <div className={styles.check} key={h.check}>
              <span>{CHECK_LABEL[h.check] ?? h.check}</span>
              <span className={h.healthy ? styles.good : styles.wrong}>{h.healthy ? 'OK' : 'Atenção'}</span>
              <small>{h.detail}</small>
            </div>
          ))}
          {runs.filter((r) => r.ok === false).slice(0, 3).map((r) => (
            <div className={styles.audit} key={r.startedAt}>
              <b>{CHECK_LABEL[r.job] ?? r.job}</b> falhou: {r.error}
              <p className={styles.when}>{new Date(r.startedAt).toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}</p>
            </div>
          ))}
        </div>

        {/* Slice 37: stop the bleeding in seconds, not a deploy. See
            docs/runbooks.md for when to use each. */}
        <div className={styles.card} id="interruptores">
          <h2>Interruptores de emergência</h2>
          <p className={styles.note}>
            Para incidentes: uma vaga de burlas, um erro a duplicar reservas. Cada alteração fica no
            registo, com o seu nome. Ver <code>docs/runbooks.md</code>.
          </p>
          {flips.map((s) => {
            // home_visits_open allows something while on; the others stop something.
            const allows = s.key === 'home_visits_open'
            return (
            <form action={doSetSwitch} key={s.key} style={{ borderTop: '1px solid var(--linha)', padding: '16px 0' }}>
              <input type="hidden" name="key" value={s.key} />
              <input type="hidden" name="on" value={s.isOn ? '0' : '1'} />
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' }}>
                <strong>{SWITCH_LABEL[s.key]?.title ?? s.key}</strong>
                <span style={{ fontWeight: 700, color: allows ? (s.isOn ? 'var(--bom)' : 'var(--tinta-3)') : (s.isOn ? 'var(--erro)' : 'var(--bom)') }}>
                  {allows
                    ? (s.isOn ? 'Ligado: permitido' : 'Desligado: fechado')
                    : (s.isOn ? 'Ligado: suspenso' : 'Desligado: normal')}
                </span>
              </div>
              <p className={styles.note} style={{ margin: '6px 0 8px' }}>{SWITCH_LABEL[s.key]?.effect}</p>
              {s.isOn || allows ? null : (
                <label className={styles.field} style={{ maxWidth: 560 }}>
                  <span className={styles.label}>Mensagem ao público (opcional)</span>
                  <input className={styles.input} name="message" maxLength={300} style={{ marginBottom: 0 }} />
                </label>
              )}
              <button className={`${styles.btn} ${s.isOn ? '' : styles.mute}`} type="submit">
                {allows ? (s.isOn ? 'Fechar' : 'Permitir') : (s.isOn ? 'Retomar' : 'Suspender')}
              </button>
            </form>
            )
          })}
        </div>
      </div>
    </main>
  )
}
