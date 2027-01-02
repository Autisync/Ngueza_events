import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { adminProfile } from '../../guard'
import { queueCounts } from '@/lib/admin'
import { currentUser } from '@/lib/auth'
import { DRAFT_BODY_MAX, DRAFT_TITLE_MAX, legalAdminDocument } from '@/lib/legal'
import { findPlaceholders } from '@/lib/legal-markdown'
import {
  effectiveFrom, isLegalKind, LEGAL_DOC, legalDate, luandaLatest, luandaToday, VERSION_LABEL,
} from '@/lib/legal-docs'
import { doPublishLegal, doReviewLegalPublication, doSaveLegalDraft } from '../../legal-actions'
import { LegalMarkdown } from '@/app/LegalMarkdown'
import { Chrome } from '../../Chrome'
import styles from '../../admin.module.css'
import legal from '../../../shared.module.css'

export const metadata: Metadata = { title: 'Documento legal', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  longo: `O título vai até ${DRAFT_TITLE_MAX} caracteres e o texto até ${DRAFT_BODY_MAX.toLocaleString('pt-PT')}.`,
  versao: 'Indique a versão: até 40 letras, números, espaços, pontos ou hífens, a começar por letra ou número. Por exemplo, 2027-01.',
  'versao-usada': 'Já existe uma versão com esse nome neste documento. Escolha outro.',
  data: 'Indique a data de entrada em vigor.',
  passado: 'A data de entrada em vigor não pode ser anterior a hoje.',
  longe: 'A data de entrada em vigor tem de ser no máximo daqui a um ano.',
  'mesmo-momento': 'Já existe uma versão deste documento a entrar em vigor nesse dia. Escolha outra data.',
  alterado: 'O rascunho foi alterado desde a revisão. Reveja o texto de novo antes de publicar.',
  'mfa-rascunho': 'Guardar o rascunho exige uma sessão verificada com o código da aplicação de autenticação.',
  marcadores: 'O rascunho ainda tem campos por preencher, entre parênteses rectos. Preencha-os e guarde antes de publicar.',
  vazio: 'O rascunho não tem título ou texto. Escreva-o e guarde antes de publicar.',
  mfa: 'Publicar exige uma sessão verificada com o código da aplicação de autenticação.',
}

type Flags = {
  erro?: string; guardado?: string; ver?: string; versao?: string; data?: string
  publicar?: string; publicado?: string; historico?: string
}

/**
 * One legal document (slice 41b): edit the draft, preview it rendered,
 * publish it as a new version, and read every version published before.
 * Server-rendered forms only; the page ships no JavaScript of its own.
 */
export default async function DocumentoLegal({
  params, searchParams,
}: { params: Promise<{ kind: string }>; searchParams: Promise<Flags> }) {
  const profile = await adminProfile()
  const { kind } = await params
  if (!isLegalKind(kind)) notFound()
  const flags = await searchParams
  const [counts, { draft, history, opened }, user] = await Promise.all([
    queueCounts(profile.id), legalAdminDocument(profile.id, kind, flags.historico?.slice(0, 40)), currentUser(),
  ])
  const doc = LEGAL_DOC[kind]
  const placeholders = findPlaceholders(`${draft.title}\n${draft.body}`)
  const empty = draft.title.trim() === '' || draft.body.trim() === ''
  const current = history.find((v) => !v.upcoming) ?? null
  const sameAsCurrent = !!current && current.fingerprint !== null && current.fingerprint === draft.fingerprint
  const verified = user?.aal === 'aal2'

  // The confirmation step re-reads the form's values from the address.
  const version = (flags.versao ?? '').slice(0, 40)
  const date = (flags.data ?? '').slice(0, 10)
  const effective = flags.publicar === 'confirmar' && VERSION_LABEL.test(version) ? effectiveFrom(date) : 'invalid'
  const confirming = effective !== 'invalid' && effective !== 'past' && effective !== 'too_far'
  const publishError = !!flags.erro && !['longo', 'mfa-rascunho'].includes(flags.erro)
  const errorAlert = (
    <p className={styles.alert} role="alert" style={{ background: 'var(--erro-fundo)', color: 'var(--erro)' }}>
      {(flags.erro && ERRORS[flags.erro]) ?? 'Verifique os dados introduzidos.'}
    </p>
  )

  return (
    <main>
      <Chrome title={doc.label} active="legal" counts={counts} />
      <div className={styles.wrap}>
        <p style={{ margin: '0 0 14px' }}><a href="/admin/legal">← Documentos legais</a></p>
        {flags.guardado ? <p className={styles.alert} role="status">Rascunho guardado.</p> : null}
        {flags.publicado ? (
          <p className={styles.alert} role="status">
            Versão {flags.publicado.slice(0, 40)} publicada. <a href={doc.href}>Ver a página pública</a>.
          </p>
        ) : null}
        {flags.erro && !publishError ? errorAlert : null}

        <div className={styles.card}>
          <h2>Rascunho</h2>
          <p className={styles.note}>
            {draft.updatedAt
              ? `Guardado a ${draft.updatedAt.toLocaleString('pt-PT', { timeZone: 'Africa/Luanda' })}${draft.updatedBy ? ` por ${draft.updatedBy}` : ''}.`
              : 'Ainda não guardado.'}{' '}
            O rascunho só é visto pelos administradores. Pré-visualizar guarda-o e mostra-o como vai ficar publicado.
          </p>
          {!verified ? (
            <p className={styles.empty}>
              Guardar o rascunho exige uma sessão verificada com o código da aplicação de autenticação.{' '}
              <a href={`/conta/seguranca?next=${encodeURIComponent(`/admin/legal/${kind}`)}`}>Verificar esta sessão</a>
            </p>
          ) : null}
          {placeholders.length > 0 ? (
            <>
              <p className={styles.note} style={{ margin: '0 0 6px', fontWeight: 700 }}>
                {placeholders.length === 1 ? 'Falta preencher 1 campo:' : `Faltam preencher ${placeholders.length} campos:`}
              </p>
              <ul className={styles.warnList}>
                {placeholders.map((p) => <li key={p}>{p}</li>)}
              </ul>
            </>
          ) : null}
          <form action={doSaveLegalDraft}>
            <input type="hidden" name="kind" value={kind} />
            <label className={styles.field}>
              <span className={styles.label}>Título</span>
              <input className={styles.input} name="titulo" maxLength={DRAFT_TITLE_MAX} defaultValue={draft.title || doc.label} />
            </label>
            <label className={styles.field}>
              <span className={styles.label}>Texto</span>
              <textarea className={styles.area} name="texto" maxLength={DRAFT_BODY_MAX} defaultValue={draft.body}
                        spellCheck lang="pt-AO" />
            </label>
            <details style={{ margin: '0 0 14px', fontSize: 'var(--texto-sm)' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Como formatar o texto</summary>
              <ul style={{ margin: '8px 0 0', paddingLeft: '1.2em', lineHeight: 1.6 }}>
                <li><code>## Título de secção</code> e <code>### Subtítulo</code>, numa linha própria.</li>
                <li>Uma linha em branco separa parágrafos.</li>
                <li><code>- item</code> para uma lista; <code>1. item</code> para uma lista numerada.</li>
                <li><code>**texto**</code> para negrito.</li>
                <li><code>[texto](/termos)</code> para uma ligação: só endereços do site (a começar por /),
                  <code>https://</code> ou <code>mailto:</code>.</li>
                <li>Tabela: <code>| Coluna | Coluna |</code>, depois <code>| --- | --- |</code>, depois uma linha por fila.</li>
                <li>O que estiver <code>[EM MAIÚSCULAS ENTRE PARÊNTESES RECTOS]</code> conta como campo por
                  preencher e impede a publicação.</li>
              </ul>
            </details>
            <div className={styles.actions}>
              <button className={styles.submit} type="submit" name="accao" value="guardar" disabled={!verified}>
                Guardar rascunho
              </button>
              <button className={`${styles.btn} ${styles.mute}`} type="submit" name="accao" value="previsualizar"
                      disabled={!verified}>
                Pré-visualizar
              </button>
            </div>
          </form>
        </div>

        {flags.ver === 'previsualizar' ? (
          <div className={styles.card} id="previsualizacao">
            <h2>Pré-visualização</h2>
            <p className={styles.note}>O rascunho guardado, como ficará na página {doc.href}.</p>
            {empty ? (
              <p className={styles.empty}>O rascunho está vazio.</p>
            ) : (
              <div className={`${legal.doc} ${styles.preview}`}>
                <h1 className={legal.title}>{draft.title}</h1>
                <p className={legal.version}>Versão (a definir ao publicar) · em vigor desde (data de publicação)</p>
                <LegalMarkdown source={draft.body} classes={{ lead: legal.lead, tableWrap: legal.tableWrap }} />
              </div>
            )}
          </div>
        ) : null}

        <div className={styles.card} id="publicar">
          <h2>Publicar</h2>
          {/* The publish steps land on #publicar, so their errors show here. */}
          {publishError ? errorAlert : null}
          <p className={styles.note}>
            Publica o rascunho guardado como uma versão nova. Depois de publicada, uma versão não pode ser
            alterada nem apagada: é o texto que cada pessoa aceitou. Uma versão com data futura também não
            pode ser retirada; só é substituída por outra versão com uma data posterior. Publique só depois da
            revisão do responsável da NGUEZA e de um jurista.
          </p>
          {!verified ? (
            <p className={styles.empty}>
              Publicar exige uma sessão verificada com o código da aplicação de autenticação.{' '}
              <a href={`/conta/seguranca?next=${encodeURIComponent(`/admin/legal/${kind}#publicar`)}`}>Verificar esta sessão</a>
            </p>
          ) : empty ? (
            <p className={styles.empty}>Escreva e guarde o título e o texto antes de publicar.</p>
          ) : placeholders.length > 0 ? (
            <p className={styles.empty}>Preencha os campos indicados acima e guarde o rascunho antes de publicar.</p>
          ) : confirming ? (
            <form action={doPublishLegal}>
              <input type="hidden" name="kind" value={kind} />
              <input type="hidden" name="versao" value={version} />
              <input type="hidden" name="data" value={date} />
              {/* The text below, and only it, is what Confirmar publishes: a
                  draft saved after this page was shown is refused (0061). */}
              <input type="hidden" name="impressao" value={draft.fingerprint ?? ''} />
              <p className={styles.note} style={{ color: 'var(--tinta)' }}>
                Vai publicar <strong>{draft.title}</strong>, versão <strong>{version}</strong>,{' '}
                {effective === null
                  ? <>em vigor <strong>imediatamente</strong></>
                  : <>em vigor a partir de <strong>{legalDate(effective as Date)}</strong> (00:00, hora de Luanda)</>}.
                {' '}A partir desse momento, quem aceitar este documento aceita esta versão.
              </p>
              {sameAsCurrent ? (
                <p className={styles.note}>O texto é igual ao da versão em vigor ({current!.version}).</p>
              ) : null}
              <p className={styles.note}>
                Leia o texto que vai ser publicado. Se o rascunho for alterado antes de confirmar, a publicação é
                recusada.
              </p>
              <div className={`${legal.doc} ${styles.preview}`} style={{ margin: '0 0 14px' }}>
                <h1 className={legal.title}>{draft.title}</h1>
                <LegalMarkdown source={draft.body} classes={{ lead: legal.lead, tableWrap: legal.tableWrap }} />
              </div>
              <div className={styles.actions}>
                <button className={`${styles.btn} ${styles.go}`} type="submit">Confirmar e publicar</button>
                <a className={`${styles.btn} ${styles.mute}`} href={`/admin/legal/${kind}#publicar`}>Cancelar</a>
              </div>
            </form>
          ) : (
            <form action={doReviewLegalPublication}>
              <input type="hidden" name="kind" value={kind} />
              {sameAsCurrent ? (
                <p className={styles.note}>O rascunho é igual à versão em vigor ({current!.version}).</p>
              ) : null}
              <div className={styles.two}>
                <label className={styles.field}>
                  <span className={styles.label}>Versão</span>
                  <input className={styles.input} name="versao" required maxLength={40} placeholder="2027-01"
                         defaultValue={version} />
                </label>
                <label className={styles.field}>
                  <span className={styles.label}>Entra em vigor a</span>
                  <input className={styles.input} name="data" type="date" required min={luandaToday()} max={luandaLatest()}
                         defaultValue={date || luandaToday()} />
                </label>
              </div>
              <button className={styles.submit} type="submit">Rever antes de publicar</button>
            </form>
          )}
        </div>

        <div className={styles.card} id="versoes">
          <h2>Versões publicadas</h2>
          {history.length === 0 ? (
            <p className={styles.empty}>Nenhuma versão publicada.</p>
          ) : (
            history.map((v) => (
              <div key={v.id} className={styles.doc}>
                <span>
                  <strong>Versão {v.version}</strong>
                  <span className={styles.meta}>
                    {v.upcoming ? 'Entra em vigor a ' : v.id === current?.id ? 'Em vigor desde ' : 'Publicada a '}
                    {legalDate(v.publishedAt)}
                    {v.publishedByEmail ? ` · por ${v.publishedByEmail}` : ''}
                    {!v.hasText ? ' · sem texto' : ''}
                  </span>
                </span>
                {v.hasText ? (
                  <a href={`/admin/legal/${kind}?historico=${encodeURIComponent(v.version)}#versao`}>Ver texto</a>
                ) : null}
              </div>
            ))
          )}
          {opened && opened.body !== null ? (
            <div id="versao" className={`${legal.doc} ${styles.preview}`} style={{ marginTop: 14 }}>
              <h1 className={legal.title}>{opened.title}</h1>
              <p className={legal.version}>Versão {opened.version} · {legalDate(opened.publishedAt)}</p>
              <LegalMarkdown source={opened.body} classes={{ lead: legal.lead, tableWrap: legal.tableWrap }} />
            </div>
          ) : null}
        </div>
      </div>
    </main>
  )
}
