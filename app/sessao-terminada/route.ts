import { NextResponse } from 'next/server'
import { currentUser } from '@/lib/auth'
import { safeNext } from '@/lib/safe'

export const dynamic = 'force-dynamic'

/**
 * Where a page sends a request whose session has ended (slice 40b). A page
 * cannot change cookies while it renders, so lib/auth.ts redirects here,
 * and this clears them and goes back to the page, query included. A public
 * page (a search, a listing) then shows as it would to a visitor, filters
 * kept; a signed-in-only page sends the person on to /entrar itself, which
 * says the session expired (the ngz_expired cookie set here).
 *
 * A GET is safe here, unlike /sair: it signs nobody out. currentUser()
 * asks the database first, and only a session that is already over has
 * its cookies cleared; a live one is sent straight back where it was.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const next = safeNext(new URL(request.url).searchParams.get('next'))
  // Clears the cookies itself when the session is over (route handlers
  // may change them).
  await currentUser()
  return NextResponse.redirect(new URL(next, request.url), 303)
}
