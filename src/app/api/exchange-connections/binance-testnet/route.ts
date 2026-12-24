import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { validateBinanceSpotTestOrder } from '@/lib/exchanges/binanceSpot'
import { answerTestnet } from '@/lib/exchanges/testnetRequest'
import { limits } from '@/lib/server/rateLimit'

const input = z.strictObject({ id: z.uuid(), symbol: z.string().trim().min(1).max(25) })

/** Asks Binance to validate a sample order. Nothing is placed. */
export function POST(request: NextRequest) {
  return answerTestnet(request, {
    input, limit: limits.credentials,
    invalid: 'Choose a connected Binance Spot Testnet account and a pair.',
    failure: 'The Binance Spot Testnet check could not be completed.',
  }, async (credentials, { symbol }) => ({
    status: 'validated', executed: false, ...await validateBinanceSpotTestOrder(credentials, symbol, request.signal),
  }))
}
