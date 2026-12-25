import { readFileSync } from 'node:fs'
import type { PersonaName } from './personas'

/** Fixed ports, so the config and the workers agree without passing them
 *  around; overridable when something else on the machine holds them. */
export const E2E_PORT = Number(process.env.E2E_PORT || 3173)
export const E2E_AUTH_PORT = Number(process.env.E2E_AUTH_PORT || 54398)

/** Where global-setup leaves this run's state for the workers. */
export const STATE_ENV = 'NGUEZA_E2E_STATE'

export interface RunState {
  baseURL: string
  tokens: Record<PersonaName, string>
  stateDir: string
}

export function runState(): RunState {
  const file = process.env[STATE_ENV]
  if (!file) throw new Error(`${STATE_ENV} is not set: run the suite with npm run test:e2e`)
  return JSON.parse(readFileSync(file, 'utf8')) as RunState
}
