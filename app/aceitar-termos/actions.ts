'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { claimsOf } from '@/lib/db'
import { currentProfile, pendingAcceptance } from '@/lib/auth'
import { acceptSignupTerms } from '@/lib/legal'
import { isUuid } from '@/lib/safe'
import { acceptanceNext, acceptancePath } from '@/lib/signup-acceptance'

/**
 * The screen's one action (slice 41c). The box covers exactly what the
 * page asked for; the database records it for the signed-in person only,
 * at the versions the page linked to (accept_signup_terms, 0065).
 */
export async function doAcceptSignupTerms(formData: FormData): Promise<void> {
  const next = acceptanceNext(formData.get('next'))
  const again = (erro: string): never => {
    const back = acceptancePath(next)
    redirect(`${back}${back.includes('?') ? '&' : '?'}erro=${erro}`)
  }

  const pending = await pendingAcceptance()
  if (!pending) {
    // Accepted already (another tab), or the session ended meanwhile.
    if (await currentProfile()) redirect(next)
    redirect(`/entrar?next=${encodeURIComponent(next)}`)
  }
  if (formData.get('aceito') !== 'on') again('aceitar')

  const documents = formData.getAll('documento').map(String).filter(isUuid).slice(0, 4)
  const outcome = await acceptSignupTerms(
    claimsOf(pending.profile), documents, pending.missing.includes('age'),
  ).catch((e) => {
    console.error('signup acceptance', e)
    return 'failed' as const
  })
  if (outcome === 'stale') again('alterado')
  if (outcome !== 'ok') again('falhou')
  // The header, in the root layout, still shows the account as pending:
  // render the layout again with the page it goes to.
  revalidatePath('/', 'layout')
  redirect(next)
}
