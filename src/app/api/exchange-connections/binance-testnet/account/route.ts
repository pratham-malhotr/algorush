import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { fromUnits } from '@/lib/exchanges/testnetDecimal'
import { minimumEntry, readTestnetPair, testnetClient } from '@/lib/exchanges/testnetOrders'
import { answerTestnet } from '@/lib/exchanges/testnetRequest'
import { limits } from '@/lib/server/rateLimit'

const input = z.strictObject({ id: z.uuid(), symbol: z.string().regex(/^[A-Z0-9]{1,15}(?:USDT|USDC|FDUSD)$/) })

/** Reads the balance a run can spend and the smallest entry the pair allows. */
export function POST(request: NextRequest) {
  return answerTestnet(request, {
    input, limit: limits.credentials,
    invalid: 'Choose a connected Binance Spot Testnet account and a USDT, USDC or FDUSD pair.',
    failure: 'The testnet balance could not be read.',
  }, async (credentials, { symbol }) => {
    const pair = await readTestnetPair(symbol)
    const { baseAsset, quoteAsset } = pair
    return { symbol, baseAsset, quoteAsset, freeQuote: await testnetClient(credentials).freeBalance(quoteAsset), minimumEntry: fromUnits(minimumEntry(pair)) }
  })
}
