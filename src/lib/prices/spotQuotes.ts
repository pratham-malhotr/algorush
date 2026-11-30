import { getBinanceSpotData } from './binanceSpot'
import { isFreshQuote, normalizeMarketSymbol, type MarketQuote, type SpotVenue } from './marketQuote'

type JsonObject = Record<string, unknown>
type QuoteFields = [symbol: unknown, price: unknown, change: unknown, high: unknown, low: unknown, volume: unknown, turnover: unknown, asOf: unknown]

export function jsonObject(value: unknown): JsonObject {
  return value && typeof value === 'object' ? value as JsonObject : {}
}

export function jsonRows(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map(jsonObject) : []
}

export async function readPublicJson(url: string): Promise<unknown> {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(4_000) })
  if (!response.ok) throw new Error(`Market data returned HTTP ${response.status}`)
  return response.json()
}

export function parseSpotQuote(fields: QuoteFields, source: SpotVenue): MarketQuote | undefined {
  const [pair, ...values] = fields
  const symbol = typeof pair === 'string' ? normalizeMarketSymbol(pair) : undefined
  if (!symbol || values.some(value => (typeof value !== 'number' && typeof value !== 'string') || value === '')) return
  const [price, change24h, high24h, low24h, volume24h, quoteVolume, asOf] = values.map(Number)
  if (![price, change24h, high24h, low24h, volume24h, quoteVolume, asOf].every(Number.isFinite) ||
      low24h <= 0 || high24h < low24h || price < low24h || price > high24h || volume24h <= 0 || quoteVolume <= 0) return
  const quote = { symbol, price, change24h, high24h, low24h, volume24h, quoteVolume, source, asOf }
  return isFreshQuote(quote) ? quote : undefined
}

async function binanceQuotes(): Promise<QuoteFields[]> {
  return jsonRows(await getBinanceSpotData('ticker/24hr', { type: 'MINI' }))
    .filter(row => Number(row.count) > 0).map(row => [
      row.symbol, row.lastPrice, (Number(row.lastPrice) / Number(row.openPrice) - 1) * 100,
      row.highPrice, row.lowPrice, row.volume, row.quoteVolume, row.closeTime,
    ])
}

async function lbankQuotes(): Promise<QuoteFields[]> {
  const response = jsonObject(await readPublicJson('https://api.lbank.info/v2/ticker.do?symbol=all'))
  return jsonRows(response.data).map(row => {
    const ticker = jsonObject(row.ticker)
    return [row.symbol, ticker.latest, ticker.change, ticker.high, ticker.low, ticker.vol, ticker.turnover, row.timestamp]
  })
}

async function kucoinQuotes(): Promise<QuoteFields[]> {
  const response = jsonObject(await readPublicJson('https://api.kucoin.com/api/v1/market/allTickers'))
  const data = jsonObject(response.data)
  return jsonRows(data.ticker).map(row => [
    row.symbol, row.last, Number(row.changeRate) * 100, row.high, row.low, row.vol, row.volValue, data.time,
  ])
}

async function gateQuotes(): Promise<QuoteFields[]> {
  const rows = jsonRows(await readPublicJson('https://api.gateio.ws/api/v4/spot/tickers'))
  // Gate's ticker has no exchange timestamp. Record when the uncached response arrived.
  const receivedAt = Date.now()
  return rows.map(row => [
    row.currency_pair, row.last, row.change_percentage, row.high_24h, row.low_24h,
    row.base_volume, row.quote_volume, receivedAt,
  ])
}

async function okxQuotes(): Promise<QuoteFields[]> {
  const response = jsonObject(await readPublicJson('https://www.okx.com/api/v5/market/tickers?instType=SPOT'))
  return jsonRows(response.data).map(row => [
    row.instId, row.last, (Number(row.last) / Number(row.open24h) - 1) * 100,
    row.high24h, row.low24h, row.vol24h, row.volCcy24h, row.ts,
  ])
}

async function bybitQuotes(): Promise<QuoteFields[]> {
  const response = jsonObject(await readPublicJson('https://api.bybit.com/v5/market/tickers?category=spot'))
  return jsonRows(jsonObject(response.result).list).map(row => [
    row.symbol, row.lastPrice, Number(row.price24hPcnt) * 100,
    row.highPrice24h, row.lowPrice24h, row.volume24h, row.turnover24h, response.time,
  ])
}

const feeds = {
  binance_spot: binanceQuotes,
  lbank_spot: lbankQuotes,
  kucoin_spot: kucoinQuotes,
  gate_spot: gateQuotes,
  okx_spot: okxQuotes,
  bybit_spot: bybitQuotes,
} satisfies Record<SpotVenue, () => Promise<QuoteFields[]>>

type Snapshot = Map<string, MarketQuote>
const cache = new Map<SpotVenue, { expires: number; request: Promise<Snapshot> }>()

function getVenueSnapshot(source: SpotVenue): Promise<Snapshot> {
  const now = Date.now()
  const cached = cache.get(source)
  if (cached && cached.expires > now) return cached.request
  const request = feeds[source]().then(rows => {
    const result: Snapshot = new Map()
    for (const row of rows) {
      const quote = parseSpotQuote(row, source)
      if (quote) result.set(quote.symbol, quote)
    }
    return result
  }).catch(() => new Map<string, MarketQuote>())
  cache.set(source, { expires: now + (source === 'binance_spot' ? 5_000 : 8_000), request })
  return request
}

export async function getSpotQuotes(symbols: string[]): Promise<Record<string, MarketQuote>> {
  const [primary, ...backup] = Object.keys(feeds) as SpotVenue[]
  const result: Record<string, MarketQuote> = {}
  function merge(snapshot: Snapshot) {
    for (const symbol of symbols) {
      const quote = snapshot.get(symbol)
      if (quote && !result[symbol] && isFreshQuote(quote)) result[symbol] = quote
    }
  }
  merge(await getVenueSnapshot(primary))
  if (Object.keys(result).length < new Set(symbols).size) {
    const snapshots = await Promise.all(backup.map(getVenueSnapshot))
    snapshots.forEach(merge)
  }
  return result
}
