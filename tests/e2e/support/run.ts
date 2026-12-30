import { readFileSync } from 'node:fs'
import type { PersonaName } from './personas'
import type { AppointmentRows } from './appointment-rows'
import type { QueueRows } from './queue-rows'

/**
 * Ports. E2E_PORT (the app) and E2E_AUTH_PORT (the JWKS stand-in) when the
 * caller sets them; otherwise global-setup takes free ones from the OS and
 * writes them back into process.env, so several worktrees can run
 * `npm run gates` at once without fighting over a fixed port (review of
 * 17e6b10). Workers inherit the runner's environment and load
 * playwright.config.ts after global-setup has run, so they see the ports.
 */
export const PORT_ENV = 'E2E_PORT'
export const AUTH_PORT_ENV = 'E2E_AUTH_PORT'

/** A port the caller asked for, or 0 (any free one). */
export function requestedPort(name: string, env: Record<string, string | undefined> = process.env): number {
  const raw = env[name]
  if (!raw) return 0
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name}=${raw} is not a port`)
  return port
}

/** Where global-setup leaves this run's state for the workers. */
export const STATE_ENV = 'NGUEZA_E2E_STATE'

export interface RunState {
  baseURL: string
  tokens: Record<PersonaName, string>
  stateDir: string
  /** What global-setup put in the administrator's queues. */
  queues: QueueRows
  /** The parceiros that book by time (slice 81), a set per viewport width. */
  appointments: AppointmentRows
}

export function runState(): RunState {
  const file = process.env[STATE_ENV]
  if (!file) throw new Error(`${STATE_ENV} is not set: run the suite with npm run test:e2e`)
  return JSON.parse(readFileSync(file, 'utf8')) as RunState
}
