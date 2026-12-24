import { z } from 'zod'
import { isSameOriginRequest } from '@/lib/exchanges/sameOrigin'
import { requireUser } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { limited, limits } from '@/lib/server/rateLimit'
import { createStrategy, listStrategies, maxStrategies } from '@/lib/server/strategies'
import { boundedStrategy } from '@/lib/server/strategyInput'

const headers = { 'Cache-Control': 'no-store' }
const input = z.strictObject({ strategy: boundedStrategy })

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const session = await requireUser(request)
  if ('denied' in session) return session.denied
  return Response.json({ strategies: await listStrategies(session.user.id) }, { headers })
}

export async function POST(request: Request) {
  const denied = await limited(request, limits.write)
  if (denied) return denied
  if (!isSameOriginRequest(request)) return Response.json({ error: 'Forbidden' }, { status: 403, headers })
  const session = await requireUser(request)
  if ('denied' in session) return session.denied
  const parsed = input.safeParse(await readJson(request))
  if (!parsed.success) return Response.json({ error: 'Provide a valid strategy.' }, { status: 400, headers })
  const strategy = await createStrategy(session.user.id, parsed.data.strategy)
  if (!strategy) return Response.json({ error: `You can save up to ${maxStrategies} strategies.` }, { status: 409, headers })
  return Response.json({ strategy }, { status: 201, headers })
}
