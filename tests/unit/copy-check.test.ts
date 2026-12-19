import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { CONSENT_TEXT } from '@/lib/newsletter'

/**
 * Slice 43b: scripts/check-copy.mjs, the CI step that keeps «fornecedor»
 * and ngueza.com out of user-facing copy. Run here against the real tree
 * (so a regression fails the unit gate too, not only CI) and against
 * fixtures that pin what it allows and what it catches.
 */

const run = (...args: string[]) =>
  spawnSync(process.execPath, ['scripts/check-copy.mjs', ...args], { encoding: 'utf8' })

const dir = mkdtempSync(join(tmpdir(), 'ngz-copy-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function fixture(name: string, body: string): string {
  const path = join(dir, name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, body)
  return path
}

describe('copy check', () => {
  it('passes on the tree as committed', () => {
    const out = run()
    expect(out.stderr).toBe('')
    expect(out.status).toBe(0)
  })

  it('catches «fornecedor» in copy, in any case and number', () => {
    const file = fixture('bad/page.tsx', [
      "export const title = 'Painel do fornecedor'",
      '<h2>Fornecedores verificados</h2>',
      "const msg = `O ${'x'} FORNECEDOR confirma`",
    ].join('\n'))
    const out = run(file)
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('page.tsx:1:')
    expect(out.stderr).toContain('page.tsx:2:')
    expect(out.stderr).toContain('page.tsx:3:')
  })

  it('catches the old domain', () => {
    const out = run(fixture('mail.ts', "const from = 'reservas@ngueza.com'\n"))
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('ngueza.co.ao, not ngueza.com')
    expect(run(fixture('mail-ok.ts', "const from = 'no-reply@ngueza.co.ao'\n")).status).toBe(0)
  })

  it('allows routes, identifiers, legal titles, comments and marked keys', () => {
    const file = fixture('ok/page.tsx', [
      "redirect(`/fornecedor/${slug}#reservar`)",
      '<a href="/admin/fornecedores">Parceiros</a>',
      '<a href="/condicoes-fornecedores">Condições para fornecedores</a>',
      "label: 'Condições para Fornecedores',",
      'export default async function ReservasFornecedor() {}',
      'export default async function Fornecedores() {}',
      '<Chrome title="Parceiros" active="fornecedores" />',
      'const href = `/ajuda?assunto=fornecedor#contacto`',
      '// The supplier (fornecedor) dashboard.',
      ' * fornecedor, in a doc comment',
      "  fornecedor: 'Sou parceiro', // copy-allow: a stored key",
      '  // copy-allow-next-line: consent wording',
      "  'Aceito receber novidades sobre fornecedores.'",
    ].join('\n'))
    const out = run(file)
    expect(out.stderr).toBe('')
    expect(out.status).toBe(0)
  })

  it('does not let a route hide copy on the same line', () => {
    const out = run(fixture('mixed.tsx', '<a href="/fornecedor/x">Ver o fornecedor</a>\n'))
    expect(out.status).toBe(1)
  })

  it('a mark covers only its own line, or the next one', () => {
    const out = run(fixture('marks.ts', [
      '// copy-allow-next-line: one line only',
      "'fornecedor um'",
      "'fornecedor dois'",
    ].join('\n')))
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('marks.ts:3:')
    expect(out.stderr).not.toContain('marks.ts:2:')
  })
})

describe('legal wording the sweep must not touch', () => {
  it('keeps the newsletter consent text as subscribers accepted it', () => {
    // A new consent text is the owner's to write (plan §8), and is never
    // applied to existing subscribers; the sweep marks it instead.
    expect(CONSENT_TEXT).toBe(
      'Aceito receber novidades da NGUEZA sobre fornecedores e datas disponíveis. ' +
      'Posso cancelar a qualquer momento.')
  })
})
