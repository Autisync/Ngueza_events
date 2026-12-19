import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mailer, type MailKind } from '@/lib/email'

/**
 * Slice 43b: one email domain. Every sender the code falls back to is on
 * ngueza.co.ao, the domain the owner verifies in Resend
 * (docs/email-domain.md). The local outbox records the From the real
 * transports would use, so it is checked there.
 */

const KEYS = ['EMAIL_FROM_TRANSACTIONAL', 'EMAIL_FROM_MARKETING', 'SMTP_HOST', 'RESEND_API_KEY', 'MAIL_OUTBOX']
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
let dir = ''

beforeEach(() => {
  for (const k of KEYS) delete process.env[k]
  dir = mkdtempSync(join(tmpdir(), 'ngz-mail-'))
  process.env.MAIL_OUTBOX = join(dir, 'mail.jsonl')
})

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  rmSync(dir, { recursive: true, force: true })
})

async function sentFrom(kind: MailKind): Promise<string> {
  await mailer().send({ to: 'ana@exemplo.ao', subject: 'Teste', text: 'Olá', kind })
  const lines = readFileSync(process.env.MAIL_OUTBOX!, 'utf8').trim().split('\n')
  return JSON.parse(lines[lines.length - 1]!).from
}

describe('mail senders', () => {
  it('default to ngueza.co.ao, booking mail from no-reply@', async () => {
    expect(await sentFrom('transactional')).toBe('NGUEZA <no-reply@ngueza.co.ao>')
    expect(await sentFrom('marketing')).toBe('NGUEZA <novidades@ngueza.co.ao>')
  })

  it('keep marketing on its own address, apart from booking mail', async () => {
    expect(await sentFrom('marketing')).not.toBe(await sentFrom('transactional'))
  })

  it('take each address from the environment, and a blank one as unset', async () => {
    process.env.EMAIL_FROM_TRANSACTIONAL = 'reservas@ngueza.co.ao'
    process.env.EMAIL_FROM_MARKETING = '  '
    expect(await sentFrom('transactional')).toBe('reservas@ngueza.co.ao')
    expect(await sentFrom('marketing')).toBe('NGUEZA <novidades@ngueza.co.ao>')
  })
})
