import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext } from '@playwright/test'
import type { PersonaName } from './personas'
import { runState } from './run'

/**
 * Signs a browser context in as a seeded persona: the token global-setup
 * minted for this run, as the `ngz_at` cookie lib/auth.ts reads. No
 * password, no Supabase, no refresh token (so proxy.ts never tries to
 * refresh against an auth server that is not there).
 */
export async function signInAs(context: BrowserContext, who: PersonaName): Promise<void> {
  await signInWith(context, runState().tokens[who])
}

/** The same with a token of the run's own people (appointment-rows.ts). A
 *  second sign-in on one context replaces the first. */
export async function signInWith(context: BrowserContext, token: string): Promise<void> {
  const { baseURL } = runState()
  await context.addCookies([{
    name: 'ngz_at', value: token, url: baseURL, httpOnly: true, sameSite: 'Lax',
  }])
}

/** Rows the setup project made through the app, for the signed-in tests. */
export interface SuiteData {
  /** João's request to Salão Horizonte, still waiting for an answer. */
  pendingBookingId: string
  pendingDate: string
  /** One of João's projectos. */
  projectId: string
}

const dataFile = () => join(runState().stateDir, 'data.json')

export function saveSuiteData(data: SuiteData): void {
  writeFileSync(dataFile(), JSON.stringify(data))
}

export function suiteData(): SuiteData {
  const file = dataFile()
  if (!existsSync(file)) throw new Error('no suite data: the setup project did not run (signed-in tests depend on it)')
  return JSON.parse(readFileSync(file, 'utf8')) as SuiteData
}
