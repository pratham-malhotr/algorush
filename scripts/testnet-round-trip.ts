import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { BinanceTestnetError } from '../src/lib/exchanges/binanceSpot'
import type { ExchangeCredentials } from '../src/lib/exchanges/connectionTypes'
import { fromUnits } from '../src/lib/exchanges/testnetDecimal'
import { retryDelay } from '../src/lib/exchanges/testnetLimits'
import { executeTestnetOrder, minimumEntry, readTestnetPair, testnetClient, testnetOrderId, type TestnetOrder, type TestnetResult } from '../src/lib/exchanges/testnetOrders'
import { exchangeVerificationFailure, verifyExchangeAccount } from '../src/lib/exchanges/verifyAccount'

/** Repeats an unconfirmed order with the same id. The exchange is asked about it first, so it cannot be sent twice. */
async function confirmed(credentials: ExchangeCredentials, order: TestnetOrder, delay: number): Promise<TestnetResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await executeTestnetOrder(credentials, order)
    } catch (error) {
      if (attempt === 5 || !(error instanceof BinanceTestnetError) || !error.failure.unconfirmed) throw error
      console.log(`${error.message} Asking again in ${delay / 1_000}s.`)
      await wait(delay)
    }
  }
}

function filled(result: TestnetResult) {
  if (result.status === 'skipped') throw new BinanceTestnetError(result.reason)
  if (Number(result.executedQty) === 0) throw new BinanceTestnetError('The testnet order book was empty, so nothing was filled. Try another pair.')
  return result
}

export async function roundTrip(credentials: ExchangeCredentials, symbol: string, log: (line: string) => void, delay = retryDelay) {
  await verifyExchangeAccount('binance', credentials)
  log('1. Signed account read passed.')

  const pair = await readTestnetPair(symbol)
  const runId = randomUUID()
  const quoteQty = fromUnits(minimumEntry(pair))
  const bought = filled(await confirmed(credentials, { side: 'BUY', runId, fillId: 'entry', symbol, quoteQty, filledAt: await testnetClient(credentials).now(), allowNew: true }, delay))
  log(`2. Bought ${bought.executedQty} ${pair.baseAsset} for ${bought.quoteQty} ${pair.quoteAsset}. ${bought.netQty} after fees.`)

  const found = await testnetClient(credentials).find(symbol, testnetOrderId({ runId, fillId: 'entry' }))
  if (found?.executedQty === undefined || Number(found.executedQty) !== Number(bought.executedQty)) throw new BinanceTestnetError('The filled order could not be confirmed by its client order id.')
  log(`3. Confirmed by client order id ${bought.clientOrderId}: ${found.status}.`)

  const sold = filled(await confirmed(credentials, { side: 'SELL', runId, fillId: 'exit', leg: 0, symbol, quantity: bought.netQty, entryFillId: 'entry' }, delay))
  log(`4. Sold ${sold.executedQty} ${pair.baseAsset} for ${sold.quoteQty} ${pair.quoteAsset}.${sold.complete ? '' : ' Part of the order found no buyer, so some is left.'}`)
  const difference = Number(sold.quoteQty) - Number(bought.quoteQty)
  log(`5. Testnet result: ${difference.toFixed(8)} ${pair.quoteAsset}, before any fee charged in ${pair.quoteAsset}.`)
  return { bought, sold }
}

async function main() {
  const apiKey = process.env.BINANCE_TESTNET_API_KEY?.trim()
  const apiSecret = process.env.BINANCE_TESTNET_API_SECRET?.trim()
  if (!apiKey || !apiSecret) {
    console.error(`No order was sent. This check needs a Binance Spot Testnet key:
  1. Open https://testnet.binance.vision, sign in with GitHub and generate an HMAC-SHA-256 key.
  2. Run: BINANCE_TESTNET_API_KEY=... BINANCE_TESTNET_API_SECRET=... node --import tsx scripts/testnet-round-trip.ts [BTCUSDT]
Never use a key from your real Binance account.`)
    process.exitCode = 1
    return
  }
  await roundTrip({ apiKey, apiSecret, isTestnet: true }, (process.argv[2] ?? 'BTCUSDT').replace('/', '').toUpperCase(), console.log)
}

if (process.argv[1]?.endsWith('testnet-round-trip.ts')) {
  main().catch(error => {
    console.error(error instanceof BinanceTestnetError ? error.message : exchangeVerificationFailure(error).error)
    process.exitCode = 1
  })
}
