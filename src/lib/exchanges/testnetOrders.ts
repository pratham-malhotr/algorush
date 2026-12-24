import { createHash } from 'node:crypto'
import { z } from 'zod'
import { BinanceTestnetError, requestTestnet, signBinanceSpot } from './binanceSpot'
import type { ExchangeCredentials } from './connectionTypes'
import { maxEntryAge, maxTestnetOrderValue } from './testnetLimits'
import { floorTo, fromUnits, isDecimal, smallest, toUnits } from './testnetDecimal'

const recvWindow = 5_000
const none = BigInt(0)

const amount = z.string().refine(isDecimal)
const orderResponse = z.object({
  symbol: z.string(), orderId: z.number().int(), clientOrderId: z.string(), side: z.enum(['BUY', 'SELL']), status: z.string(),
  executedQty: amount, cummulativeQuoteQty: z.string(),
  fills: z.array(z.object({ qty: amount, commission: amount, commissionAsset: z.string() })).optional(),
})
const tradesResponse = z.array(z.object({ orderId: z.number().int(), qty: amount, commission: amount, commissionAsset: z.string() }))
const accountResponse = z.object({ balances: z.array(z.object({ asset: z.string(), free: amount, locked: amount })) })
const clockResponse = z.object({ serverTime: z.number().int().positive() })
const pairResponse = z.object({
  symbols: z.array(z.object({
    symbol: z.string(), status: z.string(), baseAsset: z.string(), quoteAsset: z.string(),
    quoteAssetPrecision: z.number().int().min(0).max(18), orderTypes: z.array(z.string()),
    isSpotTradingAllowed: z.boolean(), quoteOrderQtyMarketAllowed: z.boolean(),
    filters: z.array(z.looseObject({ filterType: z.string() })),
  })),
})

type ExchangeOrder = z.infer<typeof orderResponse>

export interface TestnetPair {
  symbol: string
  baseAsset: string
  quoteAsset: string
  quoteStep: bigint
  /** Quantity steps from LOT_SIZE and MARKET_LOT_SIZE. */
  steps: bigint[]
  minQuantity: bigint
  maxQuantity?: bigint
  minNotional: bigint
  maxNotional?: bigint
}

interface OrderKey { runId: string; fillId: string; leg?: number }
export type TestnetOrder = OrderKey & { symbol: string } & (
  | { side: 'BUY'; quoteQty: string; filledAt: number; allowNew: boolean }
  | { side: 'SELL'; quantity: string; entryFillId: string }
)

export type TestnetSkip = 'stale' | 'halted' | 'too_small' | 'rejected' | 'lost'
export type TestnetResult =
  | { status: 'skipped'; kind: TestnetSkip; reason: string }
  | {
    status: 'done'; side: 'BUY' | 'SELL'; clientOrderId: string; baseAsset: string; quoteAsset: string
    executedQty: string
    /** Bought quantity after a fee taken in the base asset. For a sale, the quantity that left the account. */
    netQty: string
    quoteQty: string
    /** False when part of a sale is still to be sold. */
    complete: boolean
  }

const skipped = (kind: TestnetSkip, reason: string): TestnetResult => ({ status: 'skipped', kind, reason })
const invalid = () => new BinanceTestnetError('Binance Spot Testnet returned an unexpected response.', 503, { unconfirmed: true })

/** The same paper fill always gives the same order id, so a repeated request can be recognised. */
export function testnetOrderId({ runId, fillId, leg = 0 }: OrderKey) {
  return 'at-' + createHash('sha256').update(JSON.stringify([runId, fillId, leg])).digest('base64url').slice(0, 32)
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) throw invalid()
  return result.data
}

export async function readTestnetPair(symbol: string, signal: AbortSignal = AbortSignal.timeout(8_000)): Promise<TestnetPair> {
  const info = parse(pairResponse, await requestTestnet('/api/v3/exchangeInfo?' + new URLSearchParams({ symbol }), signal))
  const pair = info.symbols.find(item => item.symbol === symbol)
  if (!pair || pair.status !== 'TRADING' || !pair.isSpotTradingAllowed || !pair.quoteOrderQtyMarketAllowed || !pair.orderTypes.includes('MARKET')) {
    throw new BinanceTestnetError('This pair does not accept market orders on Binance Spot Testnet right now.')
  }
  const units = (value: unknown) => typeof value === 'string' && isDecimal(value) ? toUnits(value) : none
  const lots = pair.filters.filter(({ filterType }) => filterType === 'LOT_SIZE' || filterType === 'MARKET_LOT_SIZE')
  const minimums = pair.filters.filter(filter => (filter.filterType === 'MIN_NOTIONAL' && filter.applyToMarket) || (filter.filterType === 'NOTIONAL' && filter.applyMinToMarket))
  const maximums = lots.map(filter => units(filter.maxQty)).filter(value => value > none)
  const caps = pair.filters.filter(filter => filter.filterType === 'NOTIONAL' && filter.applyMaxToMarket).map(filter => units(filter.maxNotional)).filter(value => value > none)
  const largest = (values: bigint[]) => values.reduce((most, value) => value > most ? value : most, none)
  return {
    symbol, baseAsset: pair.baseAsset, quoteAsset: pair.quoteAsset,
    quoteStep: BigInt(10) ** BigInt(18 - pair.quoteAssetPrecision),
    steps: lots.map(filter => units(filter.stepSize)).sort((a, b) => a > b ? -1 : 1),
    minQuantity: largest(lots.map(filter => units(filter.minQty))),
    maxQuantity: maximums.length ? smallest(maximums[0], ...maximums) : undefined,
    minNotional: largest(minimums.map(filter => units(filter.minNotional))),
    maxNotional: caps.length ? smallest(caps[0], ...caps) : undefined,
  }
}

/** Entries are at least twice the exchange minimum, so a losing position can still be sold. */
export const minimumEntry = (pair: TestnetPair) => pair.minNotional * BigInt(2)

/** A signed client for one short task. Timestamps follow the exchange's clock. */
export function testnetClient({ apiKey, apiSecret, isTestnet }: ExchangeCredentials, signal: AbortSignal = AbortSignal.timeout(10_000)) {
  if (isTestnet !== true) throw new BinanceTestnetError('Only Binance Spot Testnet keys can place orders here.')
  const headers = { 'X-MBX-APIKEY': apiKey }
  let clock: Promise<number> | undefined

  const clockOffset = (limit: AbortSignal) => clock ??= requestTestnet('/api/v3/time', limit)
    .then(data => parse(clockResponse, data).serverTime - Date.now())

  async function signed(method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string>, limit = signal) {
    const offset = await clockOffset(limit)
    if (method === 'POST') signal.throwIfAborted() // Too late to start an order.
    const query = signBinanceSpot(new URLSearchParams({ ...params, timestamp: String(Date.now() + offset), recvWindow: String(recvWindow) }), apiSecret)
    return method === 'POST'
      ? requestTestnet(path, AbortSignal.timeout(8_000), { method, headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' }, body: query })
      : requestTestnet(`${path}?${query}`, limit, { method, headers })
  }

  async function order(method: 'GET' | 'DELETE', symbol: string, clientOrderId: string, limit?: AbortSignal) {
    try {
      return parse(orderResponse, await signed(method, '/api/v3/order', { symbol, origClientOrderId: clientOrderId }, limit))
    } catch (error) {
      if (error instanceof BinanceTestnetError && (error.failure.code === -2013 || error.failure.code === -2011)) return
      throw error
    }
  }

  return {
    now: async () => Date.now() + await clockOffset(signal),
    find: (symbol: string, clientOrderId: string, limit?: AbortSignal) => order('GET', symbol, clientOrderId, limit),
    cancel: (symbol: string, clientOrderId: string) => order('DELETE', symbol, clientOrderId),
    placeMarket: async (symbol: string, side: 'BUY' | 'SELL', size: { quoteOrderQty: string } | { quantity: string }, newClientOrderId: string) =>
      parse(orderResponse, await signed('POST', '/api/v3/order', { symbol, side, type: 'MARKET', ...size, newClientOrderId, newOrderRespType: 'FULL' })),
    trades: async (symbol: string, orderId: number) =>
      parse(tradesResponse, await signed('GET', '/api/v3/myTrades', { symbol, orderId: String(orderId), limit: '1000' })).filter(trade => trade.orderId === orderId),
    freeBalance: async (asset: string) => {
      const { balances } = parse(accountResponse, await signed('GET', '/api/v3/account', { omitZeroBalances: 'true' }))
      return balances.find(balance => balance.asset === asset)?.free ?? '0'
    },
  }
}

type Client = ReturnType<typeof testnetClient>

/** Finishes reading an order the exchange has accepted: nothing left open, and fees known. */
async function settle(client: Client, found: ExchangeOrder, pair: TestnetPair, side: 'BUY' | 'SELL') {
  let order = found
  if (['NEW', 'PARTIALLY_FILLED', 'PENDING_NEW'].includes(order.status)) {
    await client.cancel(order.symbol, order.clientOrderId)
    order = await client.find(order.symbol, found.clientOrderId) ?? order
    if (['NEW', 'PARTIALLY_FILLED', 'PENDING_NEW'].includes(order.status)) throw invalid()
  }
  if (order.side !== side) throw invalid()
  const executed = toUnits(order.executedQty)
  const fills = order.fills ?? (executed > none ? await client.trades(order.symbol, order.orderId) : [])
  if (fills.reduce((total, fill) => total + toUnits(fill.qty), none) !== executed) throw invalid()
  const fee = fills.reduce((total, fill) => fill.commissionAsset === pair.baseAsset ? total + toUnits(fill.commission) : total, none)
  const net = side === 'BUY' ? executed - fee : executed + fee
  return {
    status: 'done' as const, side, clientOrderId: found.clientOrderId, baseAsset: pair.baseAsset, quoteAsset: pair.quoteAsset,
    executedQty: fromUnits(executed), netQty: fromUnits(net), quoteQty: order.cummulativeQuoteQty,
    complete: side === 'BUY' || (order.status === 'FILLED' && (pair.maxQuantity === undefined || executed < pair.steps.reduce(floorTo, pair.maxQuantity))),
  }
}

/** Sends an order once. If no clear answer comes back, asks the exchange about it and never sends it again. */
async function submit(client: Client, pair: TestnetPair, side: 'BUY' | 'SELL', size: { quoteOrderQty: string } | { quantity: string }, id: string) {
  try {
    return await client.placeMarket(pair.symbol, side, size, id)
  } catch (error) {
    if (!(error instanceof BinanceTestnetError) || !(error.failure.unconfirmed || error.failure.detail === 'duplicate')) throw error
    const order = await client.find(pair.symbol, id, AbortSignal.timeout(5_000)).catch(() => undefined)
    if (order) return order
    throw new BinanceTestnetError('Binance Spot Testnet did not confirm the order. It will be looked up before anything else is sent.', 503, { unconfirmed: true })
  }
}

const running = new Map<string, Promise<unknown>>()

/** Requests for one order wait for each other. */
async function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const turn = (running.get(key) ?? Promise.resolve()).then(work, work)
  running.set(key, turn)
  try {
    return await turn
  } finally {
    if (running.get(key) === turn) running.delete(key)
  }
}

async function buy(client: Client, order: Extract<TestnetOrder, { side: 'BUY' }>, id: string): Promise<TestnetResult> {
  const pair = await readTestnetPair(order.symbol)
  const wanted = smallest(toUnits(order.quoteQty), toUnits(String(maxTestnetOrderValue)), pair.maxNotional ?? toUnits(order.quoteQty))
  const spend = floorTo(wanted, pair.quoteStep)
  if (spend <= none || spend < minimumEntry(pair)) {
    return skipped('too_small', `The scaled order is below ${fromUnits(minimumEntry(pair))} ${pair.quoteAsset}, twice the Binance minimum, so it was not sent.`)
  }
  // Checked last, so a slow request cannot turn a fresh entry into a late one.
  if (await client.now() - order.filledAt > maxEntryAge) return skipped('stale', 'The paper entry was too old to copy, so no testnet order was sent.')
  try {
    return await settle(client, await submit(client, pair, 'BUY', { quoteOrderQty: fromUnits(spend) }, id), pair, 'BUY')
  } catch (error) {
    if (!(error instanceof BinanceTestnetError) || (error.failure.code !== -2010 && error.failure.code !== -1013)) throw error
    return skipped('rejected', error.failure.detail === 'insufficient-balance'
      ? `The testnet account does not have enough ${pair.quoteAsset} for this entry.`
      : 'Binance Spot Testnet refused this entry.')
  }
}

async function sell(client: Client, order: Extract<TestnetOrder, { side: 'SELL' }>, id: string): Promise<TestnetResult> {
  // The purchase itself proves how much of the balance belongs to this run.
  const purchase = await client.find(order.symbol, testnetOrderId({ runId: order.runId, fillId: order.entryFillId }))
  if (!purchase || purchase.side !== 'BUY') {
    return skipped('lost', 'This testnet account has no record of the purchase, so nothing was sold. Binance resets the testnet from time to time, or a different account is connected.')
  }
  const pair = await readTestnetPair(order.symbol)
  const bought = await settle(client, purchase, pair, 'BUY')
  const owned = smallest(toUnits(order.quantity), toUnits(bought.netQty), toUnits(await client.freeBalance(pair.baseAsset)))
  const quantity = pair.steps.reduce(floorTo, smallest(owned, pair.maxQuantity ?? owned))
  const tooSmall = skipped('too_small', `The ${pair.baseAsset} left from this run is below the Binance minimum order, so it was not sold.`)
  if (quantity <= none || quantity < pair.minQuantity) return tooSmall
  try {
    return await settle(client, await submit(client, pair, 'SELL', { quantity: fromUnits(quantity) }, id), pair, 'SELL')
  } catch (error) {
    if (error instanceof BinanceTestnetError && error.failure.detail === 'notional') return tooSmall
    throw error
  }
}

/**
 * Carries out one order for one paper fill. Binance accepts a client order id again once the first order has filled,
 * so the exchange is always asked for the order before it is sent.
 */
export async function executeTestnetOrder(credentials: ExchangeCredentials, order: TestnetOrder): Promise<TestnetResult> {
  const id = testnetOrderId(order)
  return oneAtATime(id, async () => {
    const client = testnetClient(credentials)
    const existing = await client.find(order.symbol, id)
    if (existing) return settle(client, existing, await readTestnetPair(order.symbol), order.side)
    if (order.side === 'SELL') return sell(client, order, id)
    if (!order.allowNew) return skipped('halted', 'Trading is halted, so no testnet order was sent.')
    return buy(client, order, id)
  })
}
