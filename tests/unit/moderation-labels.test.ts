import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  APPEAL_PATH, HIDDEN_KIND, HIDDEN_WHAT, RESOLVE_NOTICE, RESOLVE_OUTCOMES,
  hidePath, hideChoice, hiddenExplanation, isHideable, isResolveOutcome, renderHideMail,
} from '@/lib/moderation-labels'
import { notificationPath, render } from '@/lib/notify'
import { REASON_LABEL } from '@/lib/report-labels'

/**
 * Slice 58c: the words and the small rules around hiding reported
 * content. The database (0066) decides; this names it.
 */

const MIGRATION = readFileSync('supabase/migrations/0066_moderation_hide.sql', 'utf8')

beforeEach(() => {
  delete process.env.NEXT_PUBLIC_SITE_URL
  delete process.env.VERCEL_URL
  delete process.env.VERCEL_PROJECT_PRODUCTION_URL
})

describe('the choice an administrator makes', () => {
  it('hides only a listing, a review or a photograph', () => {
    expect(['provider', 'review', 'media'].every(isHideable)).toBe(true)
    expect(isHideable('booking')).toBe(false)
    expect(isHideable('anything')).toBe(false)
  })

  it('reads hide or keep only for an upheld report of something hideable', () => {
    expect(hideChoice('upheld', 'review', 'esconder')).toBe(true)
    expect(hideChoice('upheld', 'media', 'manter')).toBe(false)
    expect(hideChoice('upheld', 'provider', null)).toBeNull()
    expect(hideChoice('upheld', 'provider', 'sim')).toBeNull()
    // A tampered field on a booking or a dismissal hides nothing.
    expect(hideChoice('upheld', 'booking', 'esconder')).toBeNull()
    expect(hideChoice('dismissed', 'review', 'esconder')).toBeNull()
  })

  it('has a message for every answer resolve_report() gives', () => {
    for (const outcome of RESOLVE_OUTCOMES) {
      expect(RESOLVE_NOTICE[outcome]).toMatch(/\S/)
      expect(MIGRATION).toContain(`'${outcome}'`)
    }
    expect(isResolveOutcome('hidden')).toBe(true)
    expect(isResolveOutcome('upheld')).toBe(false)
    expect(isResolveOutcome(undefined)).toBe(false)
  })
})

describe('what the owner is told', () => {
  it('names the reason category, in Portuguese, for every target', () => {
    for (const target of ['provider', 'review', 'media'] as const) {
      for (const [reason, label] of Object.entries(REASON_LABEL)) {
        const { title, body } = hiddenExplanation(target, reason)
        expect(title).toMatch(/escondid/)
        expect(body).toContain(`Motivo: ${label}.`)
      }
      expect(HIDDEN_WHAT[target]).toMatch(/\S/)
      expect(HIDDEN_KIND[target]).toMatch(/\S/)
    }
  })

  it('says, for a hidden listing, that bookings already made go on', () => {
    expect(hiddenExplanation('provider', 'wrong_info').body).toContain('As reservas já feitas continuam')
    // An offer from a hidden listing cannot be accepted (0066): the copy
    // must not promise the parceiro otherwise.
    expect(hiddenExplanation('provider', 'wrong_info').body).not.toContain('propostas já feitas continuam')
    expect(hiddenExplanation('provider', 'wrong_info').body).toContain('só podem ser aceites quando a página voltar a estar visível')
  })

  it('uses «parceiro», never «fornecedor», and never NGEZA', () => {
    const all = (['provider', 'review', 'media'] as const)
      .flatMap((t) => Object.values(hiddenExplanation(t, 'other')))
      .concat(Object.values(RESOLVE_NOTICE), Object.values(HIDDEN_WHAT), Object.values(HIDDEN_KIND))
      .join('\n')
    expect(all).not.toMatch(/fornecedor/i)
    expect(all).not.toMatch(/NGEZA/)
  })
})

describe('where the notification opens', () => {
  it('the painel for a listing, the photos for a photograph, the booking for a review', () => {
    expect(hidePath({ target_type: 'provider', provider_id: 'p1' })).toBe('/painel/p1#moderacao')
    expect(hidePath({ target_type: 'media', provider_id: 'p1' })).toBe('/painel/p1/fotos')
    expect(hidePath({ target_type: 'review', provider_id: 'p1', booking_id: 'b1' })).toBe('/reservas/b1#avaliacao')
    expect(hidePath({ target_type: 'review', provider_id: 'p1', booking_id: null })).toBeNull()
    expect(hidePath({ target_type: 'booking' })).toBeNull()
    // notify.ts gives the inbox the same answer.
    expect(notificationPath('content_hidden', { target_type: 'media', provider_id: 'p1' })).toBe('/painel/p1/fotos')
    expect(notificationPath('content_restored', { target_type: 'review', booking_id: 'b1' })).toBe('/reservas/b1#avaliacao')
  })
})

describe('the emails (content_hidden, content_restored)', () => {
  const context = {
    hide_id: 'h1', target_type: 'media', reason: 'misleading_photos',
    provider_id: 'p1', provider_name: 'Salão Horizonte', provider_slug: 'salao-horizonte', booking_id: null,
  }

  it('renders through notify.render, with the reason, the link and a way to appeal', () => {
    const mail = render('content_hidden', context)
    expect(mail.subject).toBe('Salão Horizonte: fotografia escondida do público')
    expect(mail.text).toContain('Motivo: Fotografias enganosas.')
    expect(mail.text).toContain('http://localhost:3000/painel/p1/fotos')
    expect(mail.text).toContain(`http://localhost:3000${APPEAL_PATH}`)
    expect(mail.text).toContain('Não divulgamos quem fez a denúncia.')
  })

  it('tells a review\'s author, who is not a supplier', () => {
    const mail = render('content_hidden', { ...context, target_type: 'review', reason: 'offensive', booking_id: 'b1' })
    expect(mail.subject).toBe('A sua avaliação está escondida — Salão Horizonte')
    expect(mail.text).toContain('Conteúdo ofensivo')
    expect(mail.text).toContain('/reservas/b1#avaliacao')
  })

  it('says a restored listing is visible again', () => {
    const mail = render('content_restored', { ...context, target_type: 'provider' })
    expect(mail.subject).toBe('Salão Horizonte está visível de novo')
    expect(mail.text).toContain('/painel/p1#moderacao')
    expect(mail.text).not.toContain('Motivo')
  })

  it('carries nothing about the reporter: the context has no such field to render', () => {
    const mail = renderHideMail('content_hidden', context, null, '/ajuda')
    expect(mail.text).not.toMatch(/@|denunciante/i)
  })

  it('matches the outbox kinds the migration adds', () => {
    expect(MIGRATION).toMatch(/array\['content_hidden', 'content_restored'\]/)
  })
})
