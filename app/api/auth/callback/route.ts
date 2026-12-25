import { NextResponse } from 'next/server'
import { needsSignupAcceptance, storeSession, takeOAuthState, verifyAccessToken } from '@/lib/auth'
import { acceptancePath } from '@/lib/signup-acceptance'
import { isSameOriginRequest } from '@/lib/safe'

export const dynamic = 'force-dynamic'

/**
 * Exchanges an OAuth session from the URL fragment for a session cookie.
 * Same shape as /api/auth/recover — different name because a password
 * recovery link and an OAuth sign-in are different events, even though
 * both hand this app a fragment-delivered token pair to verify and store.
 *
 * The token is verified here before anything is stored — the client
 * hands it over, so it is not trusted just because it arrived. And only a
 * flow this browser began is completed (slice e11): the state from
 * redirect_to must match the cookie /auth/google/iniciar set, or a link
 * carrying someone else's tokens would sign the visitor in as them.
 */
export async function POST(request: Request): Promise<NextResponse> {
  if (!isSameOriginRequest(request) || !request.headers.get('content-type')?.includes('application/json')) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  const body = await request.json().catch(() => null)
  const accessToken = typeof body?.accessToken === 'string' ? body.accessToken : ''
  const refreshToken = typeof body?.refreshToken === 'string' ? body.refreshToken : ''
  if (!accessToken || !refreshToken) {
    return NextResponse.json({ error: 'missing tokens' }, { status: 400 })
  }

  if (!(await takeOAuthState(body?.state))) {
    return NextResponse.json({ error: 'not started here' }, { status: 403 })
  }

  const user = await verifyAccessToken(accessToken)
  if (!user) return NextResponse.json({ error: 'invalid token' }, { status: 401 })

  await storeSession({ accessToken, refreshToken, expiresAt: user.expiresAt })
  // A Google account's first sign-in (or one from before slice 41c): the
  // one-time acceptance screen first, then where it was going. The
  // destination travels whole, fragment included, as the screen's `next`.
  const pending = await needsSignupAcceptance(user.id).catch((e) => {
    console.error('signup acceptance check', e)
    return false // the next page asks again (app/layout.tsx)
  })
  if (pending) return NextResponse.json({ next: acceptancePath(body?.next) })
  return new NextResponse(null, { status: 204 })
}
