import { z } from 'zod'
import { isSameOriginRequest } from '@/lib/exchanges/sameOrigin'
import { authConfigured, confirmEmail } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { clientAddress, consume, limited, limits, tooMany } from '@/lib/server/rateLimit'

const headers = { 'Cache-Control': 'no-store' }
const input = z.strictObject({ token: z.string().min(1).max(2_000), proof: z.string().min(1).max(100), password: z.string().min(1).max(128) })
const answers = {
  expired: 'This link is no longer valid. Sign up again to get a new one.',
  password: 'This is not the password from this sign-up. If you did not sign up yourself, close this page. Otherwise sign up again.',
}

/** Confirms an address for someone who has both the emailed link and the password chosen at sign-up. */
export async function POST(request: Request) {
  if (!authConfigured()) return Response.json({ error: 'Accounts are not configured.' }, { status: 503, headers })
  const denied = await limited(request, limits.credentials)
  if (denied) return denied
  if (!isSameOriginRequest(request)) return Response.json({ error: 'Open this page from the link in your email.' }, { status: 403, headers })
  const parsed = input.safeParse(await readJson(request, 4_096))
  if (!parsed.success) return Response.json({ error: 'Open this page from the link in your email and enter your password.' }, { status: 400, headers })
  const { allowed, retryAfter } = await consume(limits.account, `confirm ${parsed.data.proof} ${clientAddress(request)}`)
  if (!allowed) return tooMany(retryAfter)
  const result = await confirmEmail(parsed.data)
  return 'email' in result ? Response.json(result, { headers }) : Response.json({ error: answers[result.problem] }, { status: 400, headers })
}
