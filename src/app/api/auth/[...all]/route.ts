import { z } from 'zod'
import { isSameOriginRequest } from '@/lib/exchanges/sameOrigin'
import { authConfigured, discardUnconfirmedAccount, getAuth } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { allowEmailRequest, emailConfigured } from '@/lib/server/email'
import { clientAddress, consume, limited, limits, tooMany } from '@/lib/server/rateLimit'

const signUp = z.object({ name: z.string().trim().min(1).max(80), email: z.email().max(254), password: z.string().min(12).max(128) })
const unavailable = () => Response.json({ error: 'Accounts are not configured.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: Request) {
  if (!authConfigured()) return unavailable()
  const denied = await limited(request, limits.market)
  if (denied) return denied
  // Confirming needs the password as well, so it happens on /confirm-email and never by opening a link.
  if (/\/verify-email\/*$/.test(new URL(request.url).pathname)) {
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
  const kind = path.endsWith('/request-password-reset') ? 'reset' : /\/(?:sign-up\/email|send-verification-email)$/.test(path) ? 'confirm' : undefined
  if (kind && emailConfigured()) {
    // Everything is checked before anything is counted or replaced, so a request that would fail changes nothing.
    if (!isSameOriginRequest(request)) return Response.json({ error: 'Forbidden' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
    const registration = path.endsWith('/sign-up/email') ? signUp.safeParse(body) : undefined
    if (registration && !registration.success) return Response.json({ error: 'Enter your name, a valid email and a password of 12 to 128 characters.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
    const refused = await allowEmailRequest(request, kind)
    if (refused) return refused
    if (registration) await discardUnconfirmedAccount(registration.data.email.toLowerCase())
  }
  const headers = new Headers(request.headers)
  headers.set('content-type', 'application/json')
  headers.delete('content-length')
  headers.delete('transfer-encoding')
  return getAuth().handler(new Request(request.url, { method: 'POST', headers, body: JSON.stringify(body ?? {}) }))
}
