import { allowlistPolicy, authRoutes, createGate, domainPolicy, firstMatch, type Gate } from '@open-athena/auth'
import { d1Allowlist, d1AuditQuery, d1AuditSink, d1GrantStore, d1ProfileStore, d1RequestStore } from '@open-athena/auth/d1'
import { GOOGLE, googleOneTapNonce, googleOneTapVerify, oidcCallback, oidcStart } from '@open-athena/auth/oidc'
import type { SiteEnv } from './index'

export function gateFor(env: SiteEnv): Gate | null {
  if (!env.AUTH_DB || !env.SESSION_SECRET) return null
  return createGate({ store: d1GrantStore(env.AUTH_DB), secret: env.SESSION_SECRET,
    cookieName: '__Host-emoji_auth', adminEmails: JSON.parse(env.ADMIN_EMAILS ?? '[]'),
    requests: d1RequestStore(env.AUTH_DB), profiles: d1ProfileStore(env.AUTH_DB), audit: d1AuditSink(env.AUTH_DB),
    policy: firstMatch(domainPolicy(JSON.parse(env.AUTH_DOMAINS ?? '[]'), ['internal']), allowlistPolicy(d1Allowlist(env.AUTH_DB))),
  })
}

export async function handleAuth(request: Request, env: SiteEnv, gate: Gate): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname
  const allowedOrigins: string[] = JSON.parse(env.AUTH_ORIGINS ?? '[]')
  if (path.startsWith('/api/auth/google') && !allowedOrigins.includes(url.origin)) {
    return Response.json({ error: 'unregistered auth origin' }, { status: 400 })
  }
  if (env.GOOGLE_CLIENT_ID) {
    if (path === '/api/auth/google/onetap/nonce') return googleOneTapNonce({ gate })()
    if (path === '/api/auth/google/onetap') return googleOneTapVerify({ gate, clientId: env.GOOGLE_CLIENT_ID, provider: GOOGLE })({ request })
    if (env.GOOGLE_CLIENT_SECRET) {
      const cfg = { gate, clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET,
        redirectUri: `${url.origin}/api/auth/google/callback`, provider: GOOGLE }
      if (path === '/api/auth/google') return oidcStart(cfg)({ request })
      if (path === '/api/auth/google/callback') return oidcCallback(cfg)({ request })
    }
  }
  return await authRoutes(gate, { allowlist: d1Allowlist(env.AUTH_DB), audit: d1AuditQuery(env.AUTH_DB) })(request)
    ?? Response.json({ error: 'not found' }, { status: 404 })
}
