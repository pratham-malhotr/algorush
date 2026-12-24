import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { BinanceTestnetError } from '@/lib/exchanges/binanceSpot'
import { isSameOriginExchangeRequest } from '@/lib/exchanges/sameOrigin'
import { answerTestnet } from '@/lib/exchanges/testnetRequest'
import { requireUser } from '@/lib/server/auth'
import { keyVaultConfigured } from '@/lib/server/keyVault'
import { wakePaperWorker } from '@/lib/server/paperWorker'
import { limited, limits } from '@/lib/server/rateLimit'
import { listServerRuns, startServerRun, stopServerRun } from '@/lib/server/testnetRuns'

export const maxDuration = 30

const headers = { 'Cache-Control': 'no-store' }
const input = z.strictObject({
  id: z.uuid(), paperStrategyId: z.uuid(), allocation: z.number().min(1).max(100),
  /** The user agreed to have this key stored. */
  storeKey: z.literal(true),
})

export async function GET(request: NextRequest) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const session = await requireUser(request)
  if ('denied' in session) return session.denied
  return Response.json({ available: keyVaultConfigured(), runs: await listServerRuns(session.user.id) }, { headers })
}

/** Stores the connected testnet key, encrypted, and copies the strategy's trades until the run is stopped. */
export function POST(request: NextRequest) {
  return answerTestnet(request, {
    input, limit: limits.credentials,
    invalid: 'Choose a running paper strategy and agree to store the testnet key.',
    failure: 'The testnet run could not be started.',
  }, async (credentials, { id, paperStrategyId, allocation }, owner) => {
    if (!owner) throw new BinanceTestnetError('Sign in to keep a testnet strategy running.', 401)
    const run = await startServerRun(owner, credentials, { accountId: id, paperStrategyId, allocation })
    wakePaperWorker()
    return run
  })
}

export async function DELETE(request: NextRequest) {
  const denied = await limited(request, limits.write)
  if (denied) return denied
  if (!isSameOriginExchangeRequest(request)) return Response.json({ error: 'Forbidden' }, { status: 403, headers })
  const session = await requireUser(request)
  if ('denied' in session) return session.denied
  const id = z.uuid().safeParse(request.nextUrl.searchParams.get('id'))
  if (!id.success) return Response.json({ error: 'Choose a testnet run.' }, { status: 400, headers })
  const stopped = await stopServerRun(session.user.id, id.data, request.nextUrl.searchParams.get('forget') === '1')
  wakePaperWorker()
  return stopped ? Response.json({ success: true }, { headers }) : Response.json({ error: 'This run has already ended.' }, { status: 404, headers })
}
