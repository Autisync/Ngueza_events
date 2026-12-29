'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { dominantColour } from '@/lib/photo-colour'
import styles from '../../painel.module.css'

/**
 * Listing photographs go browser → presigned URL → media bucket (§40);
 * the application server never handles the bytes.
 *
 * Every photograph is re-drawn through a canvas before it leaves the
 * phone, for two reasons:
 *
 *  - Metadata. A canvas carries pixels only, so EXIF — GPS coordinates,
 *    camera serial, the time the photo was taken — never reaches our
 *    storage. A supplier photographing their venue from home will not
 *    think about that; the upload has to.
 *  - Data. A phone photograph is 3–8 MB and most suppliers upload on
 *    mobile data they pay for. The biggest variant imgproxy serves is
 *    2048px, so scaling to 2560px loses nothing a client would see.
 *
 * If the browser cannot decode the file, the original is sent as-is; the
 * media bucket is private and imgproxy strips metadata on delivery, so
 * that fallback is never public either.
 *
 * The same canvas gives the photograph's dominant colour (slice 79,
 * 0076): a 32×32 copy is counted in the browser and the colour goes to
 * the server beside the object key, so pages can paint it before the
 * image arrives. The server still never sees a pixel. No colour when the
 * file could not be decoded; pages then use the plain ground.
 */

const ACCEPT = 'image/jpeg,image/png,image/webp,image/avif'
const ALLOWED = new Set(ACCEPT.split(','))
const MAX_BYTES = 20 * 1024 * 1024
const MAX_EDGE = 2560

/** The most common colour of a canvas, from a 32×32 copy (lib/photo-colour.ts). */
function colourOf(source: HTMLCanvasElement): string | null {
  const small = document.createElement('canvas')
  small.width = small.height = 32
  const ctx = small.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, 32, 32)
  try {
    return dominantColour(ctx.getImageData(0, 0, 32, 32).data)
  } catch {
    return null
  }
}

type Prepared = { body: Blob; colour: string | null }

/** Re-encodes to a JPEG without metadata, at most MAX_EDGE on the long
 *  side, and reads its dominant colour on the way. */
async function prepare(file: File): Promise<Prepared> {
  const raw = { body: file, colour: null }
  if (typeof createImageBitmap !== 'function') return raw
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    return raw
  }
  const longEdge = Math.max(bitmap.width, bitmap.height)
  const scale = Math.min(1, MAX_EDGE / longEdge)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    bitmap.close()
    return raw
  }
  // JPEG has no transparency; a PNG's clear areas would otherwise turn black.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const colour = colourOf(canvas)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  // Always the re-encoded copy, even when it is a little larger: the
  // point is as much what it leaves out as how big it is.
  return { body: blob ?? file, colour }
}

type Failure = { name: string; reason: string }

const REASON: Record<string, string> = {
  type: 'formato não aceite (use JPG, PNG, WEBP ou AVIF)',
  too_big: 'maior do que 20 MB',
  limit: 'já tem o máximo de 30 fotografias',
  unavailable: 'o armazenamento de fotografias não está disponível agora',
  network: 'a ligação falhou',
  failed: 'o envio falhou',
}

export function PhotoUpload({ providerId, remaining }: { providerId: string; remaining: number }) {
  const router = useRouter()
  const [progress, setProgress] = useState<string | null>(null)
  const [failures, setFailures] = useState<Failure[]>([])
  const [note, setNote] = useState<string | null>(null)

  async function uploadOne(file: File): Promise<string | null> {
    if (!ALLOWED.has(file.type)) return 'type'
    const { body, colour } = await prepare(file)
    if (body.size > MAX_BYTES) return 'too_big'

    const presign = await fetch('/api/painel/foto?passo=presign', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providerId, contentType: body.type, byteSize: body.size }),
    })
    if (!presign.ok) {
      const { error } = await presign.json().catch(() => ({ error: 'failed' }))
      return REASON[error] ? error : 'failed'
    }
    const { url, objectId, headers } = await presign.json()

    const put = await fetch(url, { method: 'PUT', headers, body })
    if (!put.ok) return 'failed'

    const record = await fetch('/api/painel/foto', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providerId, externalId: objectId, dominantColour: colour ?? undefined }),
    })
    if (!record.ok) {
      const { error } = await record.json().catch(() => ({ error: 'failed' }))
      return error === 'limit' ? 'limit' : 'failed'
    }
    return null
  }

  async function onChange(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const picked = Array.from(input.files ?? [])
    input.value = ''
    if (picked.length === 0) return

    const files = picked.slice(0, Math.max(0, remaining))
    setFailures([])
    setNote(picked.length > files.length
      ? `Só cabem mais ${remaining} — enviámos as primeiras ${files.length}.`
      : null)

    const failed: Failure[] = []
    let sent = 0
    for (const [i, file] of files.entries()) {
      setProgress(`A enviar ${i + 1} de ${files.length}…`)
      let reason: string | null
      try {
        reason = await uploadOne(file)
      } catch {
        reason = 'network'
      }
      if (reason) failed.push({ name: file.name, reason: REASON[reason] ?? REASON.failed! })
      else sent += 1
      if (reason === 'limit' || reason === 'unavailable') break
    }
    setProgress(null)
    setFailures(failed)
    if (sent > 0) router.refresh()
  }

  const busy = progress !== null
  const full = remaining <= 0

  return (
    <div>
      <label className={`${styles.submit} ${styles.upload} ${full || busy ? styles.disabled : ''}`}
             style={{ cursor: full || busy ? 'not-allowed' : 'pointer' }}
             aria-disabled={full || busy}>
        {busy ? progress : full ? 'Limite de 30 fotografias' : 'Adicionar fotografias'}
        <input type="file" accept={ACCEPT} multiple disabled={full || busy}
               onChange={onChange}
               style={{ position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' }} />
      </label>
      <p className={styles.hint} style={{ marginTop: 8 }}>
        JPG, PNG, WEBP ou AVIF. Pode escolher várias de uma vez. As fotografias são preparadas no
        seu telemóvel antes do envio: ficam mais leves, e a localização e outros dados da câmara
        são retirados.
      </p>

      <p aria-live="polite" className={styles.hint} style={{ margin: 0 }}>{note}</p>
      {failures.length > 0 ? (
        <div role="alert" className={styles.alert} style={{ marginTop: 10 }}>
          {failures.length === 1 ? 'Uma fotografia não foi enviada:' : `${failures.length} fotografias não foram enviadas:`}
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {failures.map((f, i) => <li key={i}>{f.name} — {f.reason}</li>)}
          </ul>
        </div>
      ) : null}

      <noscript>
        <p className={styles.alert} style={{ marginTop: 12 }}>
          O envio de fotografias precisa de JavaScript activado. Se não conseguir, escreva para
          suporte@ngueza.co.ao e tratamos disto consigo.
        </p>
      </noscript>
    </div>
  )
}
