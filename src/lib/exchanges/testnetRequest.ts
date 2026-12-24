import { NextRequest, NextResponse } from 'next/server'
import type { z } from 'zod'
import { currentUserId } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { limited, type RateLimit } from '@/lib/server/rateLimit'
import { BinanceTestnetError } from './binanceSpot'
import type { ExchangeCredentials } from './connectionTypes'
import { isSameOriginExchangeRequest } from './sameOrigin'
import { exchangeCookiePrefix, openConnection } from './session'

function response(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

interface Rules<T> { limit: RateLimit; input: z.ZodType<T>; invalid: string; failure: string }

/** Checks a testnet request, opens the caller's own testnet connection and turns failures into plain answers. */
export async function answerTestnet<T extends { id: string }>(
  request: NextRequest, { limit, input, invalid, failure }: Rules<T>,
  work: (credentials: ExchangeCredentials, data: T, owner: string | null) => Promise<object>,
) {
  const denied = await limited(request, limit)
  if (denied) return denied
  if (!isSameOriginExchangeRequest(request)) return response({ error: 'Open the strategy builder in AlgoText to use the testnet.' }, 403)
  const parsed = input.safeParse(await readJson(request, 4_096))
  if (!parsed.success) return response({ error: invalid }, 400)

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
    return response(await work(session.credentials, parsed.data, owner))
  } catch (error) {
    if (error instanceof BinanceTestnetError) return response({ error: error.message }, error.status)
    return response({ error: failure }, 503)
  }
}
