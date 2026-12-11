import { describe, expect, it } from 'vitest'
import {
  REASONS_FOR, REASON_LABEL, REPORT_RULES, TARGET_PARAM, parseReportForm, reasonLabel,
  renderReportConfirmation, reportHref, targetFromParam, type ReportTarget,
} from '@/lib/report-labels'

const ID = '50000000-0000-0000-0000-000000000001'

describe('report labels (slice 58)', () => {
  it('labels every reason the database accepts (0007), in Portuguese', () => {
    const dbReasons = ['fake_listing', 'misleading_photos', 'fake_review', 'no_show', 'offensive', 'wrong_info', 'other']
    expect(Object.keys(REASON_LABEL).sort()).toEqual([...dbReasons].sort())
    expect(REASON_LABEL.wrong_info).toBe('Informação incorrecta')
    expect(reasonLabel('something_new')).toBe('something_new')
  })

  it('offers only known reasons for each target, and "other" for every one', () => {
    for (const [target, reasons] of Object.entries(REASONS_FOR)) {
      expect(reasons.length, target).toBeGreaterThan(0)
      expect(reasons).toContain('other')
      for (const r of reasons) expect(REASON_LABEL).toHaveProperty(r)
    }
  })

  it('maps URL names to target types and back', () => {
    for (const target of Object.keys(TARGET_PARAM) as ReportTarget[]) {
      expect(targetFromParam(TARGET_PARAM[target])).toBe(target)
    }
    expect(targetFromParam('provider')).toBeNull()
    expect(targetFromParam(undefined)).toBeNull()
    expect(reportHref('review', ID)).toBe(`/denunciar?tipo=avaliacao&id=${ID}`)
  })
})

describe('parseReportForm', () => {
  const ok = { tipo: 'fornecedor', id: ID, motivo: 'fake_listing', detalhe: '  Fotos de outro salão.  ' }

  it('accepts an account report and trims the detail', () => {
    const r = parseReportForm(ok, false)
    expect(r).toEqual({ ok: true, form: { target: 'provider', targetId: ID, reason: 'fake_listing', detail: 'Fotos de outro salão.', email: null } })
  })

  it('needs an email from a visitor, lower-cased', () => {
    expect(parseReportForm(ok, true)).toEqual({ ok: false, error: 'email' })
    expect(parseReportForm({ ...ok, email: 'nao-e-email' }, true)).toEqual({ ok: false, error: 'email' })
    const r = parseReportForm({ ...ok, email: ' Visita@Exemplo.AO ' }, true)
    expect(r.ok && r.form.email).toBe('visita@exemplo.ao')
  })

  it('refuses a reason that does not belong to the target', () => {
    expect(parseReportForm({ ...ok, motivo: 'no_show' }, false)).toEqual({ ok: false, error: 'motivo' })
    expect(parseReportForm({ ...ok, motivo: undefined }, false)).toEqual({ ok: false, error: 'motivo' })
  })

  it(`refuses detail over ${REPORT_RULES.detailMax} characters, and treats blank detail as none`, () => {
    expect(parseReportForm({ ...ok, detalhe: 'x'.repeat(REPORT_RULES.detailMax + 1) }, false))
      .toEqual({ ok: false, error: 'detalhe' })
    const exact = parseReportForm({ ...ok, detalhe: 'x'.repeat(REPORT_RULES.detailMax) }, false)
    expect(exact.ok).toBe(true)
    const blank = parseReportForm({ ...ok, detalhe: '   ' }, false)
    expect(blank.ok && blank.form.detail).toBeNull()
  })

  it('treats a broken target as a broken link, and a booking as an account-only target', () => {
    expect(parseReportForm({ ...ok, id: 'x' }, false)).toEqual({ ok: false, error: 'alvo' })
    expect(parseReportForm({ ...ok, tipo: 'perfil' }, false)).toEqual({ ok: false, error: 'alvo' })
    const booking = { tipo: 'reserva', id: ID, motivo: 'no_show' }
    expect(parseReportForm({ ...booking, email: 'v@exemplo.ao' }, true)).toEqual({ ok: false, error: 'alvo' })
    expect(parseReportForm(booking, false).ok).toBe(true)
  })
})

describe('the confirmation email', () => {
  it('carries the link, its validity, what it is about and why the email is used', () => {
    const mail = renderReportConfirmation('https://ngueza.com/denunciar/confirmar?token=abc', 'o fornecedor Salão Horizonte')
    expect(mail.subject).toBe('Confirme a sua denúncia — NGUEZA')
    expect(mail.text).toContain('https://ngueza.com/denunciar/confirmar?token=abc')
    expect(mail.text).toContain('o fornecedor Salão Horizonte')
    expect(mail.text).toContain(`${REPORT_RULES.confirmHours} horas`)
    expect(mail.text).toContain('apenas para confirmar e acompanhar a denúncia')
    expect(mail.text).not.toMatch(/NGEZA/)
  })
})
