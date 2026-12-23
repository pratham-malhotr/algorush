import { z } from 'zod'
import { isSameOriginRequest } from '@/lib/exchanges/sameOrigin'
import { requireUser } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { advancePaperAccount, deployPaperStrategy, haltPaperTrading, PaperError, tradePaper } from '@/lib/server/paper'
import { wakePaperWorker } from '@/lib/server/paperWorker'
import { limited, limits } from '@/lib/server/rateLimit'
import { boundedStrategy } from '@/lib/server/strategyInput'

const headers = { 'Cache-Control': 'no-store' }
const amount = z.number().positive().max(1e15)
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('deploy'), strategy: boundedStrategy }),
  z.strictObject({ action: z.literal('trade'), type: z.enum(['BUY', 'SELL']), symbol: z.string().max(30), qty: amount, price: amount }),
  z.strictObject({ action: z.literal('halt') }),
])

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const session = await requireUser(request)
  if ('denied' in session) return session.denied
  return Response.json(await advancePaperAccount(session.user.id), { headers })
}

export async function POST(request: Request) {
  const denied = await limited(request, limits.write)
  if (denied) return denied
  if (!isSameOriginRequest(request)) return Response.json({ error: 'Forbidden' }, { status: 403, headers })
  const session = await requireUser(request)
  if ('denied' in session) return session.denied
  const parsed = command.safeParse(await readJson(request))
  if (!parsed.success) return Response.json({ error: 'The paper trading request is not valid.' }, { status: 400, headers })
  const { data } = parsed
  const userId = session.user.id
  try {
    const result = data.action === 'deploy' ? await deployPaperStrategy(userId, data.strategy)
      : data.action === 'trade' ? await tradePaper(userId, data.type, data.symbol, data.qty, data.price)
      : await haltPaperTrading(userId)
    wakePaperWorker()
    return Response.json(result, { headers })
  } catch (error) {
    if (error instanceof PaperError) return Response.json({ error: error.message }, { status: 409, headers })
    throw error
  }
}
