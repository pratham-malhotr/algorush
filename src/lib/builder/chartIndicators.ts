import { indicatorSeries, type CandleSeries, type OHLCV } from '@/lib/backtester/engine'
import { intervalMs, strategyConditions } from '@/lib/paper/market'
import type { Indicator, StrategyDSL } from '@/lib/types/strategy'
import { indicatorLabel } from './strategyGraph'

export type StrategyLine = {
  key: string
  label: string
  /** Lines on the price scale are drawn over the candles. The others get a pane of their own. */
  pane: 'price' | 'own'
  values: (number | null)[]
}

const priceScale = /^(?:SMA|EMA|WMA|HMA|DEMA|TEMA|VWAP|SESSION_VWAP|HIGHEST|LOWEST|SUPERTREND|PSAR|(?:BOLLINGER|KELTNER)_(?:UPPER|MIDDLE|LOWER)|DONCHIAN_.*|ICHIMOKU_.*|CHANDELIER_.*)$/

/** Every indicator that the strategy's rules read, with the value each one had when the candle closed. */
export function strategyLines(strategy: StrategyDSL, bars: OHLCV[], series: CandleSeries): StrategyLine[] {
  const base = strategy.timeframe ?? '15m'
  const operands = new Map<string, Indicator>()
  for (const { left, right } of strategyConditions(strategy)) {
    for (const operand of [left, right]) {
      if (typeof operand !== 'object' || operand.type === 'PRICE' || operand.type.startsWith('TIME_SINCE_')) continue
      operands.set(indicatorLabel(operand, base), operand)
    }
  }
  return [...operands].flatMap(([label, operand], index) => {
    const frame = operand.timeframe ?? base
    const source = frame === base ? bars : series[frame]
    if (!source?.length) return []
    const readings = indicatorSeries(operand, source)
    let closed = -1
    const values = bars.map(bar => {
      const at = bar.timestamp + intervalMs[base]
      while (closed + 1 < source.length && source[closed + 1].timestamp + intervalMs[frame] <= at) closed++
      const value = readings[closed]
      return Number.isFinite(value) ? value : null
    })
    return [{ key: `line${index}`, label, pane: priceScale.test(operand.type) ? 'price' as const : 'own' as const, values }]
  })
}
