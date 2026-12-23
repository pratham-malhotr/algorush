import { authConfigured, getAuth } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { consume, limited, limits, tooMany } from '@/lib/server/rateLimit'

const unavailable = () => Response.json({ error: 'Accounts are not configured.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: Request) {
  if (!authConfigured()) return unavailable()
  return await limited(request, limits.market) ?? getAuth().handler(request)
}

export async function POST(request: Request) {
  if (!authConfigured()) return unavailable()
  const denied = await limited(request, limits.credentials)
  if (denied) return denied
  if (Number(request.headers.get('content-length')) > 16_384) return Response.json({ error: 'Request too large.' }, { status: 413 })
  // Guessing one account's password from many addresses is limited too.
  const body = await readJson(request.clone(), 16_384)
  if (typeof body?.email === 'string') {
    const { allowed, retryAfter } = await consume(limits.account, body.email.trim().toLowerCase())
    if (!allowed) return tooMany(retryAfter)
  }
  return getAuth().handler(request)
}
