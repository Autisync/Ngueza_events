'use server'

import { redirect } from 'next/navigation'
import { isUuid } from '@/lib/safe'
import { requireProfile } from '@/lib/auth'
import {
  addResource, addService, createProvider, providerInput, removeResource, resourceInput,
  updateResource,
  serviceInput, removeService, setServiceAreas, submitForVerification, updateProvider, updateService,
} from '@/lib/onboarding'
import { movePhoto, removePhoto, setCover, updateCaption } from '@/lib/photos'
import { setResourceAmenities } from '@/lib/amenities'
import { providerChecklist, withdrawDocument } from '@/lib/documents'
import { outstanding } from '@/lib/document-checklist'
import { serviceTermsInput, type ServiceTerms } from '@/lib/schedule-input'
import { parseOffers } from '@/lib/registration-input'

/** Ticked amenity ids from the space form; anything not a uuid is dropped. */
const amenityIds = (f: FormData) => f.getAll('amenity').map(String).filter(isUuid).slice(0, 50)
import { mediaStore } from '@/lib/media'

/** Plain server actions, so every screen works without JavaScript. */

const str = (f: FormData, k: string) => {
  const v = String(f.get(k) ?? '').trim()
  return v === '' ? undefined : v
}

export async function doRegisterBusiness(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const parsed = providerInput.safeParse({
    name: str(formData, 'name') ?? '',
    description: str(formData, 'description'),
    categoryId: str(formData, 'categoryId') ?? '',
    locationId: str(formData, 'locationId') ?? '',
    addressLine: str(formData, 'addressLine'),
    phone: str(formData, 'phone'),
    whatsapp: str(formData, 'whatsapp'),
    website: str(formData, 'website'),
    yearsActiveDeclared: str(formData, 'yearsActiveDeclared'),
  })
  if (!parsed.success) {
    redirect(`/registar-negocio?erro=${String(parsed.error.issues[0]?.path[0] ?? 'dados')}`)
  }

  const result = await createProvider(profile.id, parsed.data, {
    acceptsSupplierTerms: formData.get('aceitoCondicoes') === 'on',
    // «O que oferece?» (slice 59d): the answers, and «Onde atende».
    offers: parseOffers(formData.getAll('offers')),
    serviceAreaIds: formData.getAll('serviceArea').map(String).filter(isUuid).slice(0, 60),
  })
  if (!result.ok) {
    const erro = result.reason === 'offer' ? result.field
      : result.reason === 'category_unavailable' ? 'categoryId'
      : result.reason === 'category_mode' ? 'categoria_tipo'
      : result.reason === 'terms_required' ? 'condicoes' : 'nome'
    redirect(`/registar-negocio?erro=${erro}`)
  }
  redirect(`/painel/${result.providerId}?novo=1${result.prefilledHours ? '&horario=1' : ''}`)
}

export async function doUpdateBusiness(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  const parsed = providerInput.safeParse({
    name: str(formData, 'name') ?? '',
    description: str(formData, 'description'),
    categoryId: str(formData, 'categoryId') ?? '',
    locationId: str(formData, 'locationId') ?? '',
    addressLine: str(formData, 'addressLine'),
    addressVisibility: str(formData, 'addressVisibility'),
    phone: str(formData, 'phone'),
    whatsapp: str(formData, 'whatsapp'),
    website: str(formData, 'website'),
    yearsActiveDeclared: str(formData, 'yearsActiveDeclared'),
  })
  if (!parsed.success) {
    redirect(`/painel/${providerId}/dados?erro=${String(parsed.error.issues[0]?.path[0] ?? 'dados')}`)
  }
  const result = await updateProvider(profile.id, providerId, parsed.data)
  if (result === 'ok') {
    const areas = formData.getAll('serviceArea').map(String).filter(isUuid).slice(0, 60)
    await setServiceAreas(profile.id, providerId, areas)
  }
  if (result === 'category_mode') redirect(`/painel/${providerId}/dados?erro=categoria_tipo`)
  if (result === 'category_unavailable') redirect(`/painel/${providerId}/dados?erro=categoria_indisponivel`)
  redirect(`/painel/${providerId}/dados?guardado=1`)
}

/** The same fields for adding and editing a service. */
const serviceFields = (formData: FormData) => serviceInput.safeParse({
    name: str(formData, 'name') ?? '',
    description: str(formData, 'description'),
    categoryId: str(formData, 'categoryId') ?? '',
    priceMode: str(formData, 'priceMode') ?? 'on_request',
    price: str(formData, 'price'),
    priceMax: str(formData, 'priceMax'),
    priceUnit: str(formData, 'priceUnit') ?? 'event',
    minCapacity: str(formData, 'minCapacity'),
    maxCapacity: str(formData, 'maxCapacity'),
  })

/**
 * The appointment terms (slice 59a), only when the form showed them
 * (`terms=1`, a time-slot offering). Absent: undefined, and the service's
 * terms are left as they are. Invalid: the field the error names.
 */
function serviceTerms(formData: FormData): { ok: true; terms?: ServiceTerms } | { ok: false; field: string } {
  if (formData.get('terms') !== '1') return { ok: true }
  const parsed = serviceTermsInput.safeParse({
    durationMinutes: str(formData, 'durationMinutes'),
    bufferMinutes: str(formData, 'bufferMinutes'),
    noticeMinutes: str(formData, 'noticeMinutes'),
    slotStepMinutes: str(formData, 'slotStepMinutes'),
    servicePlace: str(formData, 'servicePlace'),
  })
  if (!parsed.success) return { ok: false, field: String(parsed.error.issues[0]?.path[0] ?? 'dados') }
  return { ok: true, terms: parsed.data }
}

const SERVICE_REFUSAL_ERROR = {
  category_unavailable: 'categoria_indisponivel',
  unit_unavailable: 'servico_priceUnit',
  home_visits_closed: 'servico_servicePlace',
} as const

export async function doAddService(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  const parsed = serviceFields(formData)
  if (!parsed.success) {
    redirect(`/painel/${providerId}/servicos?erro=servico_${String(parsed.error.issues[0]?.path[0] ?? 'dados')}`)
  }
  const terms = serviceTerms(formData)
  if (!terms.ok) redirect(`/painel/${providerId}/servicos?erro=servico_${terms.field}`)
  const added = await addService(profile.id, providerId, parsed.data, terms.terms)
  if (added !== 'ok') redirect(`/painel/${providerId}/servicos?erro=${SERVICE_REFUSAL_ERROR[added]}`)
  redirect(`/painel/${providerId}/servicos?guardado=1`)
}

export async function doUpdateService(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  const serviceId = String(formData.get('serviceId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  if (!isUuid(serviceId)) redirect(`/painel/${providerId}/servicos?erro=dados`)
  const parsed = serviceFields(formData)
  if (!parsed.success) {
    // Reopen the same service's form, so the error sits next to it.
    redirect(`/painel/${providerId}/servicos?erro=servico_${String(parsed.error.issues[0]?.path[0] ?? 'dados')}&editar=${serviceId}#servico-${serviceId}`)
  }
  const terms = serviceTerms(formData)
  if (!terms.ok) redirect(`/painel/${providerId}/servicos?erro=servico_${terms.field}&editar=${serviceId}#servico-${serviceId}`)
  const ok = await updateService(profile.id, providerId, serviceId, parsed.data, terms.terms)
  if (typeof ok === 'string') {
    redirect(`/painel/${providerId}/servicos?erro=${SERVICE_REFUSAL_ERROR[ok]}&editar=${serviceId}#servico-${serviceId}`)
  }
  redirect(`/painel/${providerId}/servicos?${ok ? 'guardado=1' : 'erro=dados'}#servico-${serviceId}`)
}

export async function doRemoveService(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  const serviceId = String(formData.get('serviceId') ?? '')
  if (isUuid(serviceId)) await removeService(profile.id, serviceId)
  redirect(`/painel/${providerId}/servicos`)
}

export async function doAddResource(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  const parsed = resourceInput.safeParse({
    name: str(formData, 'name') ?? '',
    capacity: str(formData, 'capacity'),
  })
  if (!parsed.success) redirect(`/painel/${providerId}/espacos?erro=espaco`)
  const resourceId = await addResource(profile.id, providerId, parsed.data)
  if (resourceId) await setResourceAmenities(profile.id, providerId, resourceId, amenityIds(formData))
  redirect(`/painel/${providerId}/espacos?guardado=1`)
}

export async function doUpdateResource(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  const resourceId = String(formData.get('resourceId') ?? '')
  if (!isUuid(providerId) || !isUuid(resourceId)) redirect('/painel')
  const parsed = resourceInput.safeParse({
    name: str(formData, 'name') ?? '',
    capacity: str(formData, 'capacity'),
  })
  if (!parsed.success || parsed.data.capacity === undefined) redirect(`/painel/${providerId}/espacos?erro=espaco`)
  await updateResource(profile.id, providerId, resourceId, parsed.data)
  await setResourceAmenities(profile.id, providerId, resourceId, amenityIds(formData))
  redirect(`/painel/${providerId}/espacos?guardado=1`)
}

export async function doRemoveResource(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  const resourceId = String(formData.get('resourceId') ?? '')
  if (!isUuid(providerId) || !isUuid(resourceId)) redirect('/painel')
  const result = await removeResource(profile.id, providerId, resourceId)
  redirect(result === 'removed'
    ? `/painel/${providerId}/espacos?guardado=1`
    : `/painel/${providerId}/espacos?erro=ultimo_espaco`)
}

export async function doSubmitForVerification(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  // Every required document sent (slice 46): a submission the reviewer
  // can only reject for "documentos insuficientes" wastes both sides' days.
  const items = await providerChecklist(profile.id, providerId)
  if (!items) redirect('/painel')
  if (outstanding(items).length > 0) redirect(`/painel/${providerId}/documentos?erro=documentos_em_falta`)
  const result = await submitForVerification(profile.id, providerId)
  redirect(
    result === 'no_documents'
      ? `/painel/${providerId}/documentos?erro=sem_documentos`
      : `/painel/${providerId}/documentos?submetido=1`,
  )
}

// ---------------------------------------------------------------------
// Photographs (slice 27). Uploading needs JavaScript (the browser PUTs to
// storage); arranging what was uploaded does not.
// ---------------------------------------------------------------------

function photoTarget(formData: FormData): { providerId: string; mediaId: string } {
  const providerId = String(formData.get('providerId') ?? '')
  const mediaId = String(formData.get('mediaId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  if (!isUuid(mediaId)) redirect(`/painel/${providerId}/fotos?erro=dados`)
  return { providerId, mediaId }
}

export async function doSetCover(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const { providerId, mediaId } = photoTarget(formData)
  const ok = await setCover(profile.id, providerId, mediaId)
  redirect(`/painel/${providerId}/fotos?${ok ? 'feito=capa' : 'erro=dados'}`)
}

export async function doMovePhoto(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const { providerId, mediaId } = photoTarget(formData)
  const direction = formData.get('direction') === 'up' ? 'up' : 'down'
  await movePhoto(profile.id, providerId, mediaId, direction)
  redirect(`/painel/${providerId}/fotos#foto-${mediaId}`)
}

export async function doUpdateCaption(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const { providerId, mediaId } = photoTarget(formData)
  const ok = await updateCaption(profile.id, providerId, mediaId, String(formData.get('altText') ?? ''))
  redirect(`/painel/${providerId}/fotos?${ok ? 'feito=descricao' : 'erro=dados'}#foto-${mediaId}`)
}

export async function doRemovePhoto(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const { providerId, mediaId } = photoTarget(formData)
  const objectId = await removePhoto(profile.id, providerId, mediaId)
  if (!objectId) redirect(`/painel/${providerId}/fotos?erro=dados`)
  // A removed photograph should be gone, not merely unlisted: imgproxy
  // would keep serving it to anyone holding an old URL. Best effort: the
  // row is already gone, so the listing no longer shows it either way.
  try {
    const deleted = await mediaStore().deleteObject(objectId)
    if (!deleted) console.error(`photo ${objectId}: removed from listing, storage delete failed`)
  } catch (error) {
    console.error(`photo ${objectId}: removed from listing, storage not configured`, error)
  }
  redirect(`/painel/${providerId}/fotos?feito=removida`)
}

/** Withdraw a document sent by mistake, while it still awaits review. */
export async function doWithdrawDocument(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  const documentId = String(formData.get('documentId') ?? '')
  if (!isUuid(providerId) || !isUuid(documentId)) redirect('/painel')
  const ok = await withdrawDocument(profile.id, providerId, documentId)
  redirect(`/painel/${providerId}/documentos?${ok ? 'guardado=1' : 'erro=documento_decidido'}`)
}
