import { NextResponse } from 'next/server'
import { startGoogleSignIn } from '@/lib/auth'
import { siteUrl } from '@/lib/env'
import { safeNext } from '@/lib/safe'

export const dynamic = 'force-dynamic'

/**
 * "Continuar com Google" starts here (slice e11): a random state goes into
 * an httpOnly cookie and into redirect_to, and /api/auth/callback stores
 * the session only when the two match. A link carrying somebody else's
 * tokens never began here, so it signs nobody in.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const next = safeNext(new URL(request.url).searchParams.get('next'))
  const url = await startGoogleSignIn(siteUrl(), next)
  if (!url) return NextResponse.redirect(new URL(`/entrar?next=${encodeURIComponent(next)}`, request.url), 303)
  return NextResponse.redirect(url, 303)
}
