import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { BinanceTestnetError, validateBinanceSpotTestOrder } from '@/lib/exchanges/binanceSpot'
import { isSameOriginExchangeRequest } from '@/lib/exchanges/sameOrigin'
import { exchangeCookiePrefix, openConnection } from '@/lib/exchanges/session'
import { currentUserId } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { limited, limits } from '@/lib/server/rateLimit'

const preflightInput = z.strictObject({ id: z.uuid(), symbol: z.string().trim().min(1).max(25) })

function response(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: NextRequest) {
  const denied = await limited(request, limits.credentials)
  if (denied) return denied
  if (!isSameOriginExchangeRequest(request)) return response({ error: 'Run the check from the strategy builder.' }, 403)
  const parsed = preflightInput.safeParse(await readJson(request))
  if (!parsed.success) return response({ error: 'Choose a connected Binance Spot Testnet account and a pair.' }, 400)

  const name = exchangeCookiePrefix + parsed.data.id
  const cookie = request.cookies.get(name)
  let owner: string | null
  try {
    owner = await currentUserId(request)
  } catch {
    return response({ error: 'Your session could not be checked. Try again shortly.' }, 503)
  }
  const session = cookie && openConnection(name, cookie.value, owner)
  if (!session) return response({ error: 'The account session expired. Connect it again.' }, 404)
  if (session.account.exchangeId !== 'binance' || !session.account.isTestnet || !session.credentials.isTestnet) {
    return response({ error: 'Choose a Binance Spot Testnet account.' }, 422)
  }

  try {
    const order = await validateBinanceSpotTestOrder(session.credentials, parsed.data.symbol, request.signal)
    return response({ status: 'validated', executed: false, ...order })
  } catch (error) {
    if (error instanceof BinanceTestnetError) return response({ error: error.message }, error.status)
    return response({ error: 'The Binance Spot Testnet check could not be completed.' }, 503)
  }
}
