import type { Metadata } from 'next'
import { BackLink } from '@/app/dash/parts'
import { notFound, redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { coverImageUrl } from '@/lib/media'
import { photoGround } from '@/lib/photo-colour'
import { ownedProvider } from '@/lib/painel'
import { MAX_CAPTION, MAX_PHOTOS, ownedPhotos } from '@/lib/photos'
import { doMovePhoto, doRemovePhoto, doSetCover, doUpdateCaption } from '../../actions'
import { PhotoUpload } from './PhotoUpload'
import { APPEAL_PATH, hiddenExplanation } from '@/lib/moderation-labels'
import styles from '../../painel.module.css'

export const metadata: Metadata = { title: 'Fotografias', robots: { index: false } }
export const dynamic = 'force-dynamic'

const DONE: Record<string, string> = {
  capa: 'Capa alterada. É a primeira fotografia que os clientes vêem.',
  descricao: 'Descrição guardada.',
  removida: 'Fotografia removida.',
}

export default async function Fotografias({
  params, searchParams,
}: {
  params: Promise<{ providerId: string }>
  searchParams: Promise<{ feito?: string; erro?: string }>
}) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/painel')

  const { providerId } = await params
  const provider = await ownedProvider(profile.id, providerId)
  if (!provider) notFound()

  const [photos, flags] = await Promise.all([ownedPhotos(profile.id, providerId), searchParams])
  const remaining = MAX_PHOTOS - photos.length
  // The cover is always first; arrows move a photo among the rest.
  const lastIndex = photos.length - 1

  return (
    <main>
      <section className={styles.top}>
        <div className={styles.wrap}>
          <BackLink href={`/painel/${providerId}`} label={provider.name} />
          <h1 className={styles.title}>Fotografias</h1>
          <p className={styles.sub}>
            {photos.length === 0
              ? 'Os clientes escolhem primeiro com os olhos.'
              : `${photos.length} de ${MAX_PHOTOS}`}
          </p>
        </div>
      </section>

      <div className={styles.wrap}>
        {flags.feito && DONE[flags.feito] ? (
          <p className={`${styles.alert} ${styles.ok}`} role="status">{DONE[flags.feito]}</p>
        ) : null}
        {flags.erro ? (
          <p className={styles.alert} role="alert">
            Não foi possível fazer essa alteração. Actualize a página e tente novamente.
          </p>
        ) : null}

        <div className={styles.card}>
          <h2>Adicionar</h2>
          <p className={styles.note}>
            Mostre o que o cliente vai encontrar. Num espaço: a entrada, a sala montada, a zona
            exterior, o estacionamento. Num serviço: trabalhos que já fez, a equipa, o equipamento.
            Fotografias com luz natural e na horizontal resultam melhor.
          </p>
          <PhotoUpload providerId={providerId} remaining={remaining} />
        </div>

        <div className={styles.card}>
          <h2>As suas fotografias</h2>
          <p className={styles.note}>
            A capa aparece nos resultados de procura e no topo da sua página. As restantes
            aparecem pela ordem abaixo.
          </p>

          {photos.length === 0 ? (
            <p className={styles.empty}>
              Ainda não tem fotografias. Sem elas, o seu perfil aparece nos resultados de procura
              num cartão pequeno, só com o ícone da categoria, e não entra nos destaques da página
              inicial.
            </p>
          ) : (
            <ol className={styles.photos}>
              {photos.map((photo, i) => {
                const src = coverImageUrl(photo.externalId, 'card')
                return (
                  <li className={styles.photo} id={`foto-${photo.id}`} key={photo.id}>
                    {/* The colour read at upload (slice 79): what clients see while it loads. */}
                    <div className={`${styles.photoFrame} ${photo.hiddenReason ? styles.photoHidden : ''}`}
                         style={photoGround(photo.dominantColour)}>
                      {src ? (
                        // eslint-disable-next-line @next/next/no-img-element -- a signed imgproxy URL, not a static asset next/image can optimise
                        <img src={src} alt={photo.altText ?? `Fotografia ${i + 1}`} loading={i < 4 ? 'eager' : 'lazy'} />
                      ) : (
                        <span>Pré-visualização indisponível</span>
                      )}
                      {photo.isCover ? <span className={styles.badge}>Capa</span> : null}
                      {photo.hiddenReason ? <span className={`${styles.badge} ${styles.badgeHidden}`}>Escondida</span> : null}
                      <span className={styles.position}>{i + 1}</span>
                    </div>

                    <div className={styles.photoBody}>
                      {photo.hiddenReason ? (
                        <p className={styles.hiddenNote} role="note">
                          <strong>{hiddenExplanation('media', photo.hiddenReason).title}</strong>
                          {hiddenExplanation('media', photo.hiddenReason).body}{' '}
                          <a href={APPEAL_PATH}>Pedir nova análise</a>
                        </p>
                      ) : null}
                      <form action={doUpdateCaption}>
                        <input type="hidden" name="providerId" value={providerId} />
                        <input type="hidden" name="mediaId" value={photo.id} />
                        <label className={styles.field}>
                          <span className={styles.label}>Descrição</span>
                          <input className={styles.input} name="altText" maxLength={MAX_CAPTION}
                                 defaultValue={photo.altText ?? ''}
                                 placeholder="Ex.: entrada principal à noite" />
                        </label>
                        <button className={styles.mini} type="submit">Guardar descrição</button>
                      </form>

                      <div className={styles.tools} style={{ marginTop: 10 }}>
                        {/* A hidden photograph cannot be the cover (0066). */}
                        {photo.isCover || photo.hiddenReason ? null : (
                          <>
                            <form action={doSetCover}>
                              <input type="hidden" name="providerId" value={providerId} />
                              <input type="hidden" name="mediaId" value={photo.id} />
                              <button className={styles.mini} type="submit">Tornar capa</button>
                            </form>
                            <form action={doMovePhoto}>
                              <input type="hidden" name="providerId" value={providerId} />
                              <input type="hidden" name="mediaId" value={photo.id} />
                              <input type="hidden" name="direction" value="up" />
                              {/* The photo right after the cover cannot pass it. */}
                              <button className={styles.mini} type="submit" disabled={i <= 1}
                                      aria-label={`Mover fotografia ${i + 1} para trás`}>
                                ← Antes
                              </button>
                            </form>
                            <form action={doMovePhoto}>
                              <input type="hidden" name="providerId" value={providerId} />
                              <input type="hidden" name="mediaId" value={photo.id} />
                              <input type="hidden" name="direction" value="down" />
                              <button className={styles.mini} type="submit" disabled={i === lastIndex}
                                      aria-label={`Mover fotografia ${i + 1} para a frente`}>
                                Depois →
                              </button>
                            </form>
                          </>
                        )}
                        {/* Removing is permanent, so it takes two taps — without JavaScript. */}
                        <details className={styles.confirm}>
                          <summary className={`${styles.mini} ${styles.danger}`}>Remover</summary>
                          <form action={doRemovePhoto}>
                            <input type="hidden" name="providerId" value={providerId} />
                            <input type="hidden" name="mediaId" value={photo.id} />
                            <button className={`${styles.mini} ${styles.danger}`} type="submit">
                              Confirmar: remover
                            </button>
                          </form>
                        </details>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      </div>
    </main>
  )
}
