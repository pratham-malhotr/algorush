import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { isDecimal, toUnits } from '@/lib/exchanges/testnetDecimal'
import { maxTestnetOrderValue } from '@/lib/exchanges/testnetLimits'
import { executeTestnetOrder } from '@/lib/exchanges/testnetOrders'
import { answerTestnet } from '@/lib/exchanges/testnetRequest'
import { databaseConfigured } from '@/lib/server/db'
import { tradingHalted } from '@/lib/server/strategies'

export const maxDuration = 60

const amount = z.string().max(50).refine(value => isDecimal(value) && toUnits(value) > BigInt(0))
const fill = z.string().regex(/^[\w:-]{1,80}$/)
const order = {
  id: z.uuid(), runId: z.uuid(), fillId: fill,
  symbol: z.string().regex(/^[A-Z0-9]{1,15}(?:USDT|USDC|FDUSD)$/),
}
const input = z.discriminatedUnion('side', [
  z.strictObject({
    ...order, side: z.literal('BUY'), filledAt: z.int().positive(), allowNew: z.boolean(),
    quoteQty: amount.refine(value => isDecimal(value) && toUnits(value) <= toUnits(String(maxTestnetOrderValue))),
  }),
  z.strictObject({ ...order, side: z.literal('SELL'), leg: z.int().min(0).max(999), quantity: amount, entryFillId: fill }),
])

/** Copies one paper fill to Binance Spot Testnet. Repeating the request returns the same order. */
export function POST(request: NextRequest) {
  return answerTestnet(request, {
    input, limit: { name: 'testnet-orders', limit: 60, windowMs: 60_000 },
    invalid: `Send a valid testnet order of at most ${maxTestnetOrderValue.toLocaleString('en-US')} in value.`,
    failure: 'The testnet order could not be completed. It will be looked up before anything else is sent.',
  }, async (credentials, data) => {
    if (data.side === 'SELL') return executeTestnetOrder(credentials, data)
    // The platform-wide switch stops new purchases. Selling what a run already holds stays possible.
    const halted = databaseConfigured() && await tradingHalted()
    return executeTestnetOrder(credentials, { ...data, allowNew: data.allowNew && !halted })
  })
}
