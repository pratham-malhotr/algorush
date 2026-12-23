import type { CandleSeries, OHLCV } from '@/lib/backtester/engine'
import type { Timeframe } from '@/lib/types/strategy'
import { isFreshTrade, latestCloseTime, intervalMs, type MarketTrade } from './market'

export async function readPaperMarket(
  symbol: string,
  frames: Map<Timeframe, number>,
  current: CandleSeries,
  previous?: MarketTrade,
): Promise<{ trade: MarketTrade; candles: CandleSeries } | undefined> {
  const signal = AbortSignal.timeout(8_000)
  const endpoint = '/api/paper-market?'
  const market = await fetch(endpoint + new URLSearchParams({ symbol }), { signal, cache: 'no-store' })
  if (!market.ok) return
  const { trade } = await market.json() as { trade?: MarketTrade }
  if (!trade || !isFreshTrade(trade, Date.now()) || trade.id === previous?.id) return

  const entries = await Promise.allSettled([...frames].map(async ([interval, warmup]) => {
    const boundary = latestCloseTime(interval, trade.timestamp)
    if (current[interval]?.at(-1)?.timestamp === boundary - intervalMs[interval] && current[interval]!.length >= warmup) return
    const limit = String(Math.min(1_000, Math.max(60, warmup)))
    const response = await fetch(endpoint + new URLSearchParams({ symbol, interval, limit }), { signal, cache: 'no-store' })
    if (!response.ok) return
    const { candles } = await response.json() as { candles?: OHLCV[] }
    return candles ? [interval, candles] as const : undefined
  }))
  const candles = Object.fromEntries(entries.flatMap(entry => entry.status === 'fulfilled' && entry.value ? [entry.value] : []))
  return { trade, candles }
}
