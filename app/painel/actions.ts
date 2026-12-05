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
  })
  if (!result.ok) {
    const erro = result.reason === 'category_unavailable' ? 'categoryId'
      : result.reason === 'terms_required' ? 'condicoes' : 'nome'
    redirect(`/registar-negocio?erro=${erro}`)
  }
  redirect(`/painel/${result.providerId}?novo=1`)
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
    redirect(`/painel/${providerId}?erro=${String(parsed.error.issues[0]?.path[0] ?? 'dados')}`)
  }
  const result = await updateProvider(profile.id, providerId, parsed.data)
  if (result === 'ok') {
    const areas = formData.getAll('serviceArea').map(String).filter(isUuid).slice(0, 60)
    await setServiceAreas(profile.id, providerId, areas)
  }
  if (result === 'category_mode') redirect(`/painel/${providerId}?erro=categoria_tipo#perfil`)
  if (result === 'category_unavailable') redirect(`/painel/${providerId}?erro=categoria_indisponivel#perfil`)
  redirect(`/painel/${providerId}?guardado=1`)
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

export async function doAddService(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  const parsed = serviceFields(formData)
  if (!parsed.success) {
    redirect(`/painel/${providerId}?erro=servico_${String(parsed.error.issues[0]?.path[0] ?? 'dados')}#servicos`)
  }
  const added = await addService(profile.id, providerId, parsed.data)
  if (added === 'category_unavailable') redirect(`/painel/${providerId}?erro=categoria_indisponivel#servicos`)
  if (added === 'unit_unavailable') redirect(`/painel/${providerId}?erro=servico_priceUnit#servicos`)
  redirect(`/painel/${providerId}?guardado=1#servicos`)
}

export async function doUpdateService(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  const serviceId = String(formData.get('serviceId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  if (!isUuid(serviceId)) redirect(`/painel/${providerId}?erro=dados#servicos`)
  const parsed = serviceFields(formData)
  if (!parsed.success) {
    // Reopen the same service's form, so the error sits next to it.
    redirect(`/painel/${providerId}?erro=servico_${String(parsed.error.issues[0]?.path[0] ?? 'dados')}&editar=${serviceId}#servico-${serviceId}`)
  }
  const ok = await updateService(profile.id, providerId, serviceId, parsed.data)
  if (ok === 'category_unavailable') {
    redirect(`/painel/${providerId}?erro=categoria_indisponivel&editar=${serviceId}#servico-${serviceId}`)
  }
  if (ok === 'unit_unavailable') {
    redirect(`/painel/${providerId}?erro=servico_priceUnit&editar=${serviceId}#servico-${serviceId}`)
  }
  redirect(`/painel/${providerId}?${ok ? 'guardado=1' : 'erro=dados'}#servico-${serviceId}`)
}

export async function doRemoveService(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  const serviceId = String(formData.get('serviceId') ?? '')
  if (isUuid(serviceId)) await removeService(profile.id, serviceId)
  redirect(`/painel/${providerId}#servicos`)
}

export async function doAddResource(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  const parsed = resourceInput.safeParse({
    name: str(formData, 'name') ?? '',
    capacity: str(formData, 'capacity'),
  })
  if (!parsed.success) redirect(`/painel/${providerId}?erro=espaco#espacos`)
  const resourceId = await addResource(profile.id, providerId, parsed.data)
  if (resourceId) await setResourceAmenities(profile.id, providerId, resourceId, amenityIds(formData))
  redirect(`/painel/${providerId}?guardado=1#espacos`)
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
  if (!parsed.success || parsed.data.capacity === undefined) redirect(`/painel/${providerId}?erro=espaco#espacos`)
  await updateResource(profile.id, providerId, resourceId, parsed.data)
  await setResourceAmenities(profile.id, providerId, resourceId, amenityIds(formData))
  redirect(`/painel/${providerId}?guardado=1#espacos`)
}

export async function doRemoveResource(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  const resourceId = String(formData.get('resourceId') ?? '')
  if (!isUuid(providerId) || !isUuid(resourceId)) redirect('/painel')
  const result = await removeResource(profile.id, providerId, resourceId)
  redirect(result === 'removed'
    ? `/painel/${providerId}?guardado=1#espacos`
    : `/painel/${providerId}?erro=ultimo_espaco#espacos`)
}

export async function doSubmitForVerification(formData: FormData): Promise<void> {
  const profile = await requireProfile()
  const providerId = String(formData.get('providerId') ?? '')
  if (!isUuid(providerId)) redirect('/painel')
  // Every required document sent (slice 46): a submission the reviewer
  // can only reject for "documentos insuficientes" wastes both sides' days.
  const items = await providerChecklist(profile.id, providerId)
  if (!items) redirect('/painel')
  if (outstanding(items).length > 0) redirect(`/painel/${providerId}?erro=documentos_em_falta#verificacao`)
  const result = await submitForVerification(profile.id, providerId)
  redirect(
    result === 'no_documents'
      ? `/painel/${providerId}?erro=sem_documentos#verificacao`
      : `/painel/${providerId}?submetido=1`,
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
  redirect(`/painel/${providerId}?${ok ? 'guardado=1' : 'erro=documento_decidido'}#verificacao`)
}
