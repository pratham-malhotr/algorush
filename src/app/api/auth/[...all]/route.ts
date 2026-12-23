import { authConfigured, getAuth } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { clientAddress, consume, limited, limits, tooMany } from '@/lib/server/rateLimit'

const unavailable = () => Response.json({ error: 'Accounts are not configured.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: Request) {
  if (!authConfigured()) return unavailable()
  return await limited(request, limits.market) ?? getAuth().handler(request)
}

export async function POST(request: Request) {
  if (!authConfigured()) return unavailable()
  const denied = await limited(request, limits.credentials)
  if (denied) return denied
  // The body is read once and only that copy is forwarded, so the limiter and the handler always see the same email.
  const body = await readJson(request, 16_384)
  if (/\/sign-(?:in|up)\/email\/*$/.test(new URL(request.url).pathname) && typeof body?.email !== 'string') {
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
  const headers = new Headers(request.headers)
  headers.set('content-type', 'application/json')
  headers.delete('content-length')
  headers.delete('transfer-encoding')
  return getAuth().handler(new Request(request.url, { method: 'POST', headers, body: JSON.stringify(body ?? {}) }))
}
