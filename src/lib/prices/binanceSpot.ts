import type { OHLCV } from '@/lib/backtester/engine'
import { hasCurrentCandles, intervalMs, isFreshTrade, latestCloseTime, type MarketTrade } from '@/lib/paper/market'
import type { Timeframe } from '@/lib/types/strategy'

const baseUrl = 'https://data-api.binance.vision/api/v3/'
const spotSymbolPattern = /^[A-Z0-9]{1,15}\/[A-Z0-9]{2,8}$/

export function isSpotSymbol(symbol: string): boolean {
  return spotSymbolPattern.test(symbol)
}

export async function getBinanceSpotData(path: string, params: Record<string, string>): Promise<unknown> {
  const url = new URL(path, baseUrl)
  url.search = new URLSearchParams(params).toString()
  const read = () => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5_000) })
  // One dropped connection or server error should not reach the user. A refusal, such as a rate limit, is not repeated.
  const response = await read().then(first => first.status >= 500 ? read() : first, read)
  if (!response.ok) throw new Error(`Binance Spot returned HTTP ${response.status}`)
  return response.json()
}

const tradeRequests = new Map<string, { expires: number; value: Promise<MarketTrade> }>()

export function getLatestSpotTrade(symbol: string): Promise<MarketTrade> {
  const now = Date.now()
  const cached = tradeRequests.get(symbol)
  if (cached && cached.expires > now) return cached.value

  const value = (async () => {
    const data = await getBinanceSpotData('trades', { symbol: symbol.replace('/', ''), limit: '1' })
    const row = Array.isArray(data) ? data[0] : undefined
    const trade = { id: Number(row?.id), price: Number(row?.price), timestamp: Number(row?.time) }
    if (!isFreshTrade(trade, Date.now())) throw new Error('No recent Binance trade')
    return trade
  })()
  if (tradeRequests.size >= 100) tradeRequests.clear()
  tradeRequests.set(symbol, { expires: now + 2_000, value })
  return value
}

const candleRequests = new Map<string, { closeTime: number; value: Promise<OHLCV[]> }>()

export function getClosedSpotCandles(symbol: string, timeframe: Timeframe, limit: number, before?: number): Promise<OHLCV[]> {
  const closeTime = before ?? latestCloseTime(timeframe, Date.now())
  const key = `${symbol}:${timeframe}:${limit}:${before ?? 'latest'}`
  const cached = candleRequests.get(key)
  if (cached?.closeTime === closeTime) return cached.value

  const value = (async () => {
    const data = await getBinanceSpotData('klines', {
      symbol: symbol.replace('/', ''), interval: timeframe, endTime: String(closeTime - 1), limit: String(limit),
    })
    if (!Array.isArray(data)) throw new Error('Invalid Binance candle response')
    const candles: OHLCV[] = data.map(row => {
      if (!Array.isArray(row)) throw new Error('Invalid Binance candle')
      const [timestamp, open, high, low, close, volume, closedAt] = row.slice(0, 7).map(Number)
      if (![timestamp, open, high, low, close, volume, closedAt].every(Number.isFinite) ||
          Math.min(open, high, low, close) <= 0 || volume < 0 ||
          high < Math.max(open, close) || low > Math.min(open, close) ||
          closedAt !== timestamp + intervalMs[timeframe] - 1 || closedAt >= closeTime) {
        throw new Error('Invalid Binance candle values')
      }
      return { timestamp, date: new Date(timestamp).toISOString().slice(0, 16).replace('T', ' '), open, high, low, close, volume }
    })
    if (!hasCurrentCandles(candles, timeframe, closeTime)) {
      if (before !== undefined && (candles.length === 0 ||
          (candles.length === 1 && candles[0].timestamp === closeTime - intervalMs[timeframe]))) return candles
      throw new Error('Binance closed candle history is incomplete')
    }
    return candles
  })()
  if (candleRequests.size >= 150) candleRequests.clear()
  candleRequests.set(key, { closeTime, value })
  void value.catch(() => {
    if (candleRequests.get(key)?.value === value) candleRequests.delete(key)
  })
  return value
}

export async function getBinanceStrategyCandles(symbol: string, timeframe: Timeframe, limit: number): Promise<OHLCV[]> {
  if (limit <= 1000) return getClosedSpotCandles(symbol, timeframe, limit)

  const boundary = latestCloseTime(timeframe, Date.now())
  const earlier = boundary - 1000 * intervalMs[timeframe]
  const [prior, recent] = await Promise.all([
    getClosedSpotCandles(symbol, timeframe, Math.max(2, limit - 1000), earlier),
    getClosedSpotCandles(symbol, timeframe, 1000, boundary),
  ])
  const history = [...prior, ...recent].slice(-limit)
  if (!hasCurrentCandles(history, timeframe, boundary)) throw new Error('Binance strategy candle history is incomplete')
  return history
}
