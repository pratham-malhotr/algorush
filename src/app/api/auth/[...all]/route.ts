import { authConfigured, confirmationIsCurrent, discardUnconfirmedAccount, getAuth } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { emailConfigured, reserveEmail } from '@/lib/server/email'
import { clientAddress, consume, limited, limits, tooMany } from '@/lib/server/rateLimit'

const unavailable = () => Response.json({ error: 'Accounts are not configured.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: Request) {
  if (!authConfigured()) return unavailable()
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const url = new URL(request.url)
  if (/\/verify-email\/*$/.test(url.pathname) && !await confirmationIsCurrent(url)) {
    return new Response(null, { status: 302, headers: { Location: '/login?confirmed=expired', 'Cache-Control': 'no-store' } })
  }
  return getAuth().handler(request)
}

export async function POST(request: Request) {
  if (!authConfigured()) return unavailable()
  const denied = await limited(request, limits.credentials)
  if (denied) return denied
  // The body is read once and only that copy is forwarded, so the limiter and the handler always see the same email.
  const body = await readJson(request, 16_384)
  const path = new URL(request.url).pathname.replace(/\/+$/, '')
  if (/\/sign-(?:in|up)\/email$/.test(path) && typeof body?.email !== 'string') {
    return Response.json({ error: 'Send a JSON body with an email and password.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }
  if (typeof body?.email === 'string') {
    const email = body.email.trim().toLowerCase()
    // The strict limit is per address, so a stranger who knows an email cannot lock its owner out.
    // The wide one only stops guessing spread over many addresses.
    for (const [rule, subject] of [[limits.account, `${email} ${clientAddress(request)}`], [limits.accountTotal, email]] as const) {
      const { allowed, retryAfter } = await consume(rule, subject)
      if (!allowed) return tooMany(retryAfter)
    }
  }
  if (emailConfigured() && /\/(?:sign-up\/email|request-password-reset|send-verification-email)$/.test(path)) {
    const refused = await reserveEmail(request)
    if (refused) return refused
    if (path.endsWith('/sign-up/email') && typeof body?.email === 'string') await discardUnconfirmedAccount(body.email.trim().toLowerCase())
  }
  const headers = new Headers(request.headers)
  headers.set('content-type', 'application/json')
  headers.delete('content-length')
  headers.delete('transfer-encoding')
  return getAuth().handler(new Request(request.url, { method: 'POST', headers, body: JSON.stringify(body ?? {}) }))
}
