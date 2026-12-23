import type { OHLCV } from '@/lib/backtester/engine'
import { intervalMs, latestCloseTime } from '@/lib/paper/market'
import type { Timeframe } from '@/lib/types/strategy'
import { getClosedSpotCandles } from './binanceSpot'
import type { SpotVenue } from './marketQuote'
import { jsonObject, readPublicJson } from './spotQuotes'

const lbankIntervals: Partial<Record<Timeframe, string>> = {
  '1m': 'minute1', '5m': 'minute5', '15m': 'minute15', '30m': 'minute30',
  '1h': 'hour1', '4h': 'hour4', '1d': 'day1', '1w': 'week1',
}
const gateIntervals = new Set<Timeframe>(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'])

async function requestCandles(symbol: string, timeframe: Timeframe, limit: number, source: SpotVenue): Promise<OHLCV[]> {
  if (source === 'binance_spot') return getClosedSpotCandles(symbol, timeframe, limit)

  const closeTime = latestCloseTime(timeframe, Date.now())
  const end = Math.floor((closeTime - 1) / 1000)
  const start = Math.floor((closeTime - intervalMs[timeframe] * limit) / 1000)
  let rows: unknown
  if (source === 'lbank_spot') {
    const type = lbankIntervals[timeframe]
    if (!type) return []
    const params = new URLSearchParams({ symbol: symbol.toLowerCase().replace('/', '_'), type, time: String(start), size: String(limit + 1) })
    rows = jsonObject(await readPublicJson(`https://api.lbank.info/v2/kline.do?${params}`)).data
  } else if (source === 'kucoin_spot') {
    const kind = { m: 'min', h: 'hour', d: 'day', w: 'week' } as const
    const unit = timeframe.slice(-1) as keyof typeof kind
    const type = timeframe.slice(0, -1) + kind[unit]
    const params = new URLSearchParams({ symbol: symbol.replace('/', '-'), type, startAt: String(start), endAt: String(end) })
    rows = jsonObject(await readPublicJson(`https://api.kucoin.com/api/v1/market/candles?${params}`)).data
  } else if (source === 'okx_spot') {
    const bar = timeframe === '1d' ? '1Dutc' : timeframe === '1w' ? '1Wutc' : timeframe.replace('h', 'H')
    const params = new URLSearchParams({ instId: symbol.replace('/', '-'), bar, limit: String(Math.min(300, limit)) })
    rows = jsonObject(await readPublicJson(`https://www.okx.com/api/v5/market/candles?${params}`)).data
  } else if (source === 'bybit_spot') {
    const interval = timeframe === '1d' ? 'D' : timeframe === '1w' ? 'W' : String(intervalMs[timeframe] / 60_000)
    const params = new URLSearchParams({ category: 'spot', symbol: symbol.replace('/', ''), interval, limit: String(limit), end: String(closeTime - 1) })
    rows = jsonObject(jsonObject(await readPublicJson(`https://api.bybit.com/v5/market/kline?${params}`)).result).list
  } else {
    if (!gateIntervals.has(timeframe)) return []
    const params = new URLSearchParams({ currency_pair: symbol.replace('/', '_'), interval: timeframe, from: String(start), to: String(end) })
    rows = await readPublicJson(`https://api.gateio.ws/api/v4/spot/candlesticks?${params}`)
  }
  if (!Array.isArray(rows)) return []

  const durations = intervalMs[timeframe]
  const candles = new Map<number, OHLCV>()
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    const values = row.map(Number)
    const timestamp = values[0] * (source === 'okx_spot' || source === 'bybit_spot' ? 1 : 1000)
    let open: number, high: number, low: number, close: number, volume: number
    if (source === 'okx_spot' && row[8] !== '1') continue
    if (source === 'gate_spot') {
      if (row[7] !== 'true' && row[7] !== true) continue
      ;[close, high, low, open, volume] = values.slice(2, 7)
    } else if (source === 'kucoin_spot') {
      ;[open, close, high, low, volume] = values.slice(1, 6)
    } else {
      ;[open, high, low, close, volume] = values.slice(1, 6)
    }
    if (!Number.isSafeInteger(timestamp) || timestamp + durations > closeTime ||
        ![open, high, low, close, volume].every(Number.isFinite) || volume < 0 ||
        low <= 0 || low > Math.min(open, close) || high < Math.max(open, close)) continue
    candles.set(timestamp, { timestamp, date: new Date(timestamp).toISOString().slice(0, 16).replace('T', ' '), open, high, low, close, volume })
  }

  const result = [...candles.values()].sort((a, b) => a.timestamp - b.timestamp).slice(-limit)
  // Do not display a retired pair's old history as a currently updating chart.
  return (result.at(-1)?.timestamp ?? 0) + durations * 3 >= closeTime ? result : []
}

const cache = new Map<string, { until: number; data: Promise<OHLCV[]> }>()

export function getSpotCandles(symbol: string, timeframe: Timeframe, limit: number, source: SpotVenue) {
  if (source === 'binance_spot') return getClosedSpotCandles(symbol, timeframe, limit)
  const key = `${source}:${symbol}:${timeframe}:${limit}`
  const now = Date.now()
  const cached = cache.get(key)
  if (cached && cached.until > now) return cached.data
  const data = requestCandles(symbol, timeframe, limit, source)
  if (cache.size >= 150) cache.clear()
  cache.set(key, { until: now + 25_000, data })
  void data.catch(() => {
    if (cache.get(key)?.data === data) cache.delete(key)
  })
  return data
}
