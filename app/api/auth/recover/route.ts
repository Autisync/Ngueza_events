import { NextResponse } from 'next/server'
import { holdRecoverySession, verifyAccessToken } from '@/lib/auth'
import { isSameOriginRequest } from '@/lib/safe'

export const dynamic = 'force-dynamic'

/**
 * Holds a recovery token pair from the URL fragment, verified, for the
 * new-password form.
 *
 * Not as the session (slice e11): a link carrying someone else's recovery
 * tokens must not silently sign the visitor in as them. The pair waits in
 * two short cookies; the page names the account it is for (the email in
 * this response), and only setting a new password for it makes it the
 * session (app/auth-actions.ts doUpdatePassword).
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

  const user = await verifyAccessToken(accessToken)
  if (!user) return NextResponse.json({ error: 'invalid token' }, { status: 401 })

  await holdRecoverySession({ accessToken, refreshToken, expiresAt: user.expiresAt })
  return NextResponse.json({ email: user.email })
}
