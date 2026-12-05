import { NextResponse } from 'next/server'
import { currentUser } from '@/lib/auth'
import { safeNext } from '@/lib/safe'

export const dynamic = 'force-dynamic'

/**
 * Where a page sends a request whose session has ended (slice 40b). A page
 * cannot change cookies while it renders, so lib/auth.ts redirects here,
 * and this clears them and continues to /entrar, which says the session
 * expired.
 *
 * A GET is safe here, unlike /sair: it signs nobody out. currentUser()
 * asks the database first, and only a session that is already over has
 * its cookies cleared; a live one is sent straight back where it was.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const next = safeNext(new URL(request.url).searchParams.get('next'))
  // Clears the cookies itself when the session is over (route handlers
  // may change them).
  const user = await currentUser()
  const to = user ? next : `/entrar?next=${encodeURIComponent(next)}`
  return NextResponse.redirect(new URL(to, request.url), 303)
}
