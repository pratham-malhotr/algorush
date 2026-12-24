import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { normalizeMarketSymbol } from '../prices/marketQuote'
import type { ExchangeCredentials } from './connectionTypes'

export const binanceSpotTestnet = 'https://testnet.binance.vision'

export function signBinanceSpot(params: URLSearchParams, secret: string) {
  const query = params.toString()
  return `${query}&signature=${createHmac('sha256', secret).update(query).digest('hex')}`
}

interface BinanceFailure {
  code?: number
  /** The exchange may have carried out the request even though no usable answer arrived. */
  unconfirmed?: boolean
  detail?: 'insufficient-balance' | 'duplicate' | 'notional' | 'filter'
}

export class BinanceTestnetError extends Error {
  constructor(message: string, readonly status = 422, readonly failure: BinanceFailure = {}) {
    super(message)
  }
}

const emptyResponse = z.strictObject({})
const errorResponse = z.object({ code: z.number().negative(), msg: z.string().optional() })
const unconfirmedCodes = new Set([-1000, -1001, -1006, -1007])
const clockResponse = z.object({ serverTime: z.int().positive() })
const spotSymbol = z.object({
  symbol: z.string(),
  status: z.string(),
  quoteAsset: z.string(),
  quoteAssetPrecision: z.int().min(0).max(18),
  orderTypes: z.array(z.string()),
  isSpotTradingAllowed: z.boolean(),
  quoteOrderQtyMarketAllowed: z.boolean(),
  filters: z.array(z.object({
    filterType: z.string(),
    minNotional: z.string().optional(),
    maxNotional: z.string().optional(),
    applyToMarket: z.boolean().optional(),
    applyMinToMarket: z.boolean().optional(),
    applyMaxToMarket: z.boolean().optional(),
  })),
})
const exchangeInfoResponse = z.object({ symbols: z.array(spotSymbol) })

/** Names a known refusal. The exchange's own text is never passed on. */
function failureDetail(message = ''): BinanceFailure['detail'] {
  if (/insufficient balance/i.test(message)) return 'insufficient-balance'
  if (/duplicate order/i.test(message)) return 'duplicate'
  if (/filter failure: (min_)?notional/i.test(message)) return 'notional'
  if (/filter failure/i.test(message)) return 'filter'
}

/** Every testnet request goes through here, so no other host can be reached. */
export async function requestTestnet(path: string, signal: AbortSignal, options?: RequestInit) {
  const url = new URL(path, binanceSpotTestnet)
  if (url.origin !== binanceSpotTestnet) throw new BinanceTestnetError('Only Binance Spot Testnet can be used here.')
  let response: Response
  try {
    response = await fetch(url.href, { ...options, signal, cache: 'no-store', redirect: 'error' })
  } catch {
    throw new BinanceTestnetError('Binance Spot Testnet could not be reached.', 503, { unconfirmed: true })
  }

  if (response.status === 451 || response.status >= 500) {
    throw new BinanceTestnetError('Binance Spot Testnet is unavailable from this server.', 503, { unconfirmed: response.status !== 451 })
  }
  if (response.status === 429 || response.status === 418) {
    throw new BinanceTestnetError('Binance Spot Testnet is rate-limiting requests.', 429)
  }

  const data: unknown = await response.json().catch(() => null)
  const error = errorResponse.safeParse(data)
  if (!response.ok || error.success) {
    const code = error.data?.code
    const failure = { code, unconfirmed: code !== undefined && unconfirmedCodes.has(code), detail: failureDetail(error.data?.msg) }
    switch (code) {
      case -1121:
        throw new BinanceTestnetError('This pair is unavailable on Binance Spot Testnet.', 422, failure)
      case -1022:
      case -2014:
      case -2015:
        throw new BinanceTestnetError('Binance Spot Testnet rejected the API key or signature. Check the testnet HMAC key, trading permission and IP allowlist.', 422, failure)
      case -1021:
        throw new BinanceTestnetError('Binance Spot Testnet rejected the request timestamp. Run the check again.', 422, failure)
      case -2010:
        throw new BinanceTestnetError(failure.detail === 'insufficient-balance'
          ? 'The testnet account does not have enough balance for this order.'
          : 'Binance Spot Testnet refused the order.', 422, failure)
      default:
        throw new BinanceTestnetError('Binance Spot Testnet rejected the order or pair parameters.', 422, failure)
    }
  }
  return data
}

function probeNotional(pair: z.infer<typeof spotSymbol>) {
  let minimum = 0
  let maximum = Infinity
  for (const filter of pair.filters) {
    if ((filter.filterType === 'MIN_NOTIONAL' && filter.applyToMarket) || (filter.filterType === 'NOTIONAL' && filter.applyMinToMarket)) {
      minimum = Math.max(minimum, Number(filter.minNotional) || 0)
    }
    if (filter.filterType === 'NOTIONAL' && filter.applyMaxToMarket) {
      maximum = Math.min(maximum, Number(filter.maxNotional) || Infinity)
    }
  }

  const precision = pair.quoteAssetPrecision
  const scale = 10 ** precision
  const budget = Math.min(maximum, minimum ? minimum * 1.25 : 1)
  const quoteOrderQty = (Math.floor(budget * scale) / scale).toFixed(precision).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
  if (!(Number(quoteOrderQty) > 0 && Number(quoteOrderQty) >= minimum)) {
    throw new BinanceTestnetError('Binance Spot Testnet returned incompatible market order filters.', 503)
  }
  return quoteOrderQty
}

export async function pingBinanceSpotTestnet() {
  const result = await requestTestnet('/api/v3/ping', AbortSignal.timeout(8_000))
  if (!emptyResponse.safeParse(result).success) throw new BinanceTestnetError('Binance Spot Testnet returned an invalid ping response.', 503)
}

export async function validateBinanceSpotTestOrder(credentials: ExchangeCredentials, inputSymbol: string, signal?: AbortSignal) {
  if (!credentials.isTestnet) throw new BinanceTestnetError('Connect a Binance Spot Testnet key to validate an order.')
  const symbol = normalizeMarketSymbol(inputSymbol)?.replace('/', '')
  if (!symbol) throw new BinanceTestnetError('Choose a valid Binance Spot pair.')
  const timeout = AbortSignal.timeout(8_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  const info = await requestTestnet('/api/v3/exchangeInfo?' + new URLSearchParams({ symbol }), deadline)
  const parsedInfo = exchangeInfoResponse.safeParse(info)
  if (!parsedInfo.success) throw new BinanceTestnetError('Binance Spot Testnet returned invalid pair information.', 503)
  const pair = parsedInfo.data.symbols.find(item => item.symbol === symbol)
  if (!pair || pair.status !== 'TRADING' || !pair.isSpotTradingAllowed || !pair.quoteOrderQtyMarketAllowed || !pair.orderTypes.includes('MARKET')) {
    throw new BinanceTestnetError('This pair does not support market orders by quote value on Binance Spot Testnet.')
  }

  const quoteOrderQty = probeNotional(pair)
  const clock = clockResponse.safeParse(await requestTestnet('/api/v3/time', deadline))
  if (!clock.success) {
    throw new BinanceTestnetError('Binance Spot Testnet returned an invalid server timestamp.', 503)
  }
  const params = new URLSearchParams({ symbol, side: 'BUY', type: 'MARKET', quoteOrderQty, timestamp: String(clock.data.serverTime), recvWindow: '5000' })
  const result = await requestTestnet('/api/v3/order/test', deadline, {
    method: 'POST',
    headers: { 'X-MBX-APIKEY': credentials.apiKey, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: signBinanceSpot(params, credentials.apiSecret),
  })
  if (!emptyResponse.safeParse(result).success) {
    throw new BinanceTestnetError('Binance Spot Testnet returned an unexpected order validation response.', 503)
  }
  return { symbol, quoteOrderQty, quoteAsset: pair.quoteAsset }
}
