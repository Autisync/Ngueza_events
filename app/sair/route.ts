import { NextResponse } from 'next/server'
import { signOutHere } from '@/lib/auth'
import { isSameOriginRequest } from '@/lib/safe'

export const dynamic = 'force-dynamic'

/** POST only: a GET would let any page or image tag sign a person out.
 *  And only from NGUEZA's own pages (slice e11): a route handler gets no
 *  Origin check from Next, so another site's auto-submitting form could
 *  clear a person's session in the middle of a booking. */
export async function POST(request: Request): Promise<NextResponse> {
  if (!isSameOriginRequest(request)) return NextResponse.redirect(new URL('/', request.url), 303)
  await signOutHere()
  return NextResponse.redirect(new URL('/', request.url), 303)
}
