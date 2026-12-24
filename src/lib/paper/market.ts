import type { OHLCV } from '@/lib/backtester/engine'
import type { Condition, StrategyDSL, Timeframe } from '@/lib/types/strategy'

export const intervalMs: Record<Timeframe, number> = {
  '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000,
  '1h': 3_600_000, '2h': 7_200_000, '4h': 14_400_000, '1d': 86_400_000, '1w': 604_800_000,
}

export const MAX_TRADE_AGE_MS = 15_000

export interface MarketTrade {
  id: number
  price: number
  timestamp: number
}

export function isFreshTrade(trade: MarketTrade, now: number): boolean {
  return Number.isSafeInteger(trade.id) && Number.isFinite(trade.price) && trade.price > 0 &&
    Number.isSafeInteger(trade.timestamp) && trade.timestamp <= now + 1_000 &&
    now - trade.timestamp <= MAX_TRADE_AGE_MS
}

export function latestCloseTime(timeframe: Timeframe, timestamp: number): number {
  // Binance weeks start on Monday at 00:00 UTC.
  const anchor = timeframe === '1w' ? 4 * intervalMs['1d'] : 0
  return Math.floor((timestamp - anchor) / intervalMs[timeframe]) * intervalMs[timeframe] + anchor
}

/** Every entry and exit rule, for both directions. */
export function strategyConditions({ entryConditions, exitConditions = [], oppositeSide }: StrategyDSL): Condition[] {
  return [...entryConditions, ...exitConditions, ...(oppositeSide?.entryConditions ?? []), ...(oppositeSide?.exitConditions ?? [])]
}

export function strategyTimeframes(strategy: StrategyDSL): Timeframe[] {
  const timeframes = new Set<Timeframe>([strategy.timeframe ?? '15m'])
  for (const condition of strategyConditions(strategy)) {
    if (condition.left.timeframe) timeframes.add(condition.left.timeframe)
    if (typeof condition.right === 'object' && condition.right.timeframe) timeframes.add(condition.right.timeframe)
  }
  return [...timeframes]
}

export function hasCurrentCandles(candles: OHLCV[], timeframe: Timeframe, timestamp: number): boolean {
  const duration = intervalMs[timeframe]
  return candles.length >= 2 &&
    candles.at(-1)?.timestamp === latestCloseTime(timeframe, timestamp) - duration &&
    candles.every((bar, i) => i === 0 || bar.timestamp - candles[i - 1].timestamp === duration)
}
