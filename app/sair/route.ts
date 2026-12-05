import { NextResponse } from 'next/server'
import { signOutHere } from '@/lib/auth'

export const dynamic = 'force-dynamic'

/** POST only: a GET would let any page or image tag sign a person out. */
export async function POST(request: Request): Promise<NextResponse> {
  await signOutHere()
  return NextResponse.redirect(new URL('/', request.url), 303)
}
