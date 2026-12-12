import type { Metadata } from 'next'
import { REPORT_RULES } from '@/lib/report-labels'
import { doConfirmReport } from '@/app/report-actions'
import styles from '../../shared.module.css'

export const metadata: Metadata = {
  title: 'Confirmar denúncia',
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

const OUTCOMES = ['confirmed', 'duplicate', 'expired', 'gone', 'unknown'] as const
type Outcome = (typeof OUTCOMES)[number]

const PAGES: Record<Outcome, { ok: boolean; title: string; body: string }> = {
  confirmed: {
    ok: true,
    title: 'Denúncia confirmada',
    body: 'Chegou à equipa da NGUEZA, que a vai analisar. O fornecedor não vê quem a fez.',
  },
  duplicate: {
    ok: true,
    title: 'Já denunciou este conteúdo',
    body: 'Já denunciou este conteúdo; está em análise.',
  },
  expired: {
    ok: false,
    title: 'Esta ligação expirou',
    body: `As ligações de confirmação valem ${REPORT_RULES.confirmHours} horas, e esta já passou o prazo. ` +
      'Se ainda quiser denunciar, volte à página e faça a denúncia de novo.',
  },
  gone: {
    ok: false,
    title: 'Este conteúdo já não está publicado',
    body: 'O que denunciou já não está visível na NGUEZA, por isso a denúncia não foi enviada.',
  },
  unknown: {
    ok: false,
    title: 'Ligação inválida',
    body: 'Esta ligação não é válida ou já expirou. Se ainda quiser denunciar, volte à página e ' +
      'faça a denúncia de novo.',
  },
}

/**
 * The link a visitor's report confirmation email carries (slice 58).
 * Opening it shows a button; pressing it confirms (doConfirmReport), so a
 * mail scanner that opens every link files nothing. Confirming twice
 * shows the same page.
 */
export default async function ConfirmarDenuncia({
  searchParams,
}: { searchParams: Promise<{ token?: string; r?: string }> }) {
  const { token = '', r } = await searchParams
  const result = (OUTCOMES as readonly string[]).includes(r ?? '') ? (r as Outcome) : null

  if (result === null) {
    return (
      <main className={styles.page}>
        <h1 className={styles.title}>Confirmar a denúncia</h1>
        <p className={styles.body}>
          Carregue no botão para enviar a sua denúncia à equipa da NGUEZA.
        </p>
        <form action={doConfirmReport}>
          <input type="hidden" name="token" value={token} />
          <button className={styles.button} type="submit">Confirmar denúncia</button>
        </form>
      </main>
    )
  }

  const page = PAGES[result]
  return (
    <main className={styles.page}>
      <div className={`${styles.icon} ${page.ok ? styles.iconOk : styles.iconWarn}`} aria-hidden="true">
        {page.ok ? '✓' : '!'}
      </div>
      <h1 className={styles.title}>{page.title}</h1>
      <p className={styles.body}>{page.body}</p>
      <a className={styles.back} href="/">← Página inicial</a>
    </main>
  )
}
