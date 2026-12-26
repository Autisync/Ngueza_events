import { randomUUID } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose'

/**
 * The suite's stand-in for Supabase Auth's signing key (slice 73, decision
 * 8): an ES256 pair generated in memory for one run and never written
 * anywhere. lib/auth.ts verifies tokens against
 * `${NEXT_PUBLIC_SUPABASE_URL}/auth/v1/.well-known/jwks.json`, which the
 * suite serves from 127.0.0.1 with the public half.
 */
export interface RunKeys {
  jwks: { keys: JWK[] }
  mint(claims: { sub: string; email: string; sessionId: string; aal: 'aal1' | 'aal2' }): Promise<string>
}

export async function runKeys(authUrl: string): Promise<RunKeys> {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true })
  const kid = `e2e-${randomUUID()}`
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' }
  return {
    jwks: { keys: [jwk] },
    mint: ({ sub, email, sessionId, aal }) =>
      new SignJWT({ email, aal, session_id: sessionId, role: 'authenticated' })
        .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
        .setIssuer(`${authUrl}/auth/v1`)
        .setSubject(sub)
        .setAudience('authenticated')
        .setIssuedAt()
        // Long enough for one run, short enough to be useless afterwards;
        // the key pair dies with the run anyway.
        .setExpirationTime('2h')
        .sign(privateKey),
  }
}
