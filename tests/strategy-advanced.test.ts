import assert from 'node:assert/strict'
import test from 'node:test'
import { candleIndicators, createCandleEvaluator, createStrategyEvaluator, indicatorRequiredCandles, indicatorSeries, runLocalBacktest, strategyLookbackByTimeframe, type OHLCV } from '../src/lib/backtester/engine'
import { resolveRisk } from '../src/lib/backtester/execution'
import { applyMarketTrade, newPaperAccount, startStrategy, type PaperAccount } from '../src/lib/paper/account'
import { intervalMs, strategyTimeframes } from '../src/lib/paper/market'
import { paperStrategyError } from '../src/lib/paper/strategy'
import { auditCompiledStrategy, preservesStrategyConstraints } from '../src/lib/parser/strategyAudit'
import { boundedStrategy } from '../src/lib/server/strategyInput'
import type { Condition, Indicator, IndicatorType, StrategyDSL } from '../src/lib/types/strategy'

const midnight = Date.UTC(2026, 5, 15)
const quarter = intervalMs['15m']

function bar(index: number, open: number, high: number, low: number, close: number, volume = 50): OHLCV {
  const timestamp = midnight + index * quarter
  return { timestamp, date: new Date(timestamp).toISOString(), open, high, low, close, volume }
}
const flat = (index: number, close: number, spread = 1) => bar(index, close, close + spread, close - spread, close)

/** A gapless pseudo-random walk, the same on every run. */
function walk(count: number, step = 0.01): OHLCV[] {
  let seed = 7
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  let close = 100
  return Array.from({ length: count }, (_, i) => {
    const open = close
    close = open * (1 + (random() - 0.5) * 2 * step + Math.sin(i / 25) * step * 0.3)
    return bar(i, open, Math.max(open, close) * (1 + random() * step / 2), Math.min(open, close) * (1 - random() * step / 2), close, 10 + random() * 90)
  })
}

const rule = (left: Indicator, comparator: Condition['comparator'], right: Condition['right'], extra: Partial<Condition> = {}): Condition =>
  ({ id: `${left.type}-${comparator}`, left, comparator, right, ...extra })
const price: Indicator = { type: 'PRICE' }

function strategy(overrides: Partial<StrategyDSL> = {}): StrategyDSL {
  return {
    name: 'Test', description: '', instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }], timeframe: '15m',
    entryConditions: [rule(price, 'GREATER_THAN', 105)],
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'FIXED_USD', quantityValue: 1_000, leverage: 1 },
    riskParameters: {}, ...overrides,
  }
}
const simulate = (sample: StrategyDSL, bars: OHLCV[], slippage = 0) => runLocalBacktest(sample, bars, 10_000, 1, 0, slippage, 'Spot')

function near(actual: number, expected: number, message = '', tolerance = 1e-7) {
  if (Number.isNaN(expected)) return assert.ok(Number.isNaN(actual), `${message}: expected NaN, got ${actual}`)
  assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${message}: got ${actual}, expected ${expected}`)
}

// References written from the published definitions, one candle at a time, without the engine's helpers.
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const mean = (values: number[]) => sum(values) / values.length
const deviation = (values: number[]) => Math.sqrt(mean(values.map(value => (value - mean(values)) ** 2)))
const candles = walk(420)
const highs = candles.map(({ high }) => high), lows = candles.map(({ low }) => low)
const closes = candles.map(({ close }) => close), volumes = candles.map(({ volume }) => volume)
const typical = candles.map(({ high, low, close }) => (high + low + close) / 3)
const range = (i: number) => i ? Math.max(highs[i], closes[i - 1]) - Math.min(lows[i], closes[i - 1]) : highs[0] - lows[0]
const last = (values: number[], i: number, count: number) => values.slice(i - count + 1, i + 1)
function ema(values: number[], period: number): number[] {
  const first = values.findIndex(value => !Number.isNaN(value)) + period - 1
  const out: number[] = values.map(() => NaN)
  out[first] = mean(last(values, first, period))
  for (let i = first + 1; i < values.length; i++) out[i] = out[i - 1] + 2 / (period + 1) * (values[i] - out[i - 1])
  return out
}
function wilder(values: number[], first: number, period: number): number[] {
  const out: number[] = values.map(() => NaN)
  out[first + period - 1] = mean(values.slice(first, first + period))
  for (let i = first + period; i < values.length; i++) out[i] = out[i - 1] + (values[i] - out[i - 1]) / period
  return out
}
const atr = (period: number) => wilder(closes.map((_, i) => range(i)), 0, period)
function rsi(period: number): number[] {
  const change = closes.map((close, i) => i ? close - closes[i - 1] : 0)
  const up = wilder(change.map(value => Math.max(value, 0)), 1, period), down = wilder(change.map(value => Math.max(-value, 0)), 1, period)
  return up.map((gain, i) => 100 - 100 / (1 + gain / down[i]))
}
function directional(period: number) {
  const rise = highs.map((high, i) => i ? high - highs[i - 1] : 0), fall = lows.map((low, i) => i ? lows[i - 1] - low : 0)
  const up = wilder(rise.map((value, i) => value > fall[i] && value > 0 ? value : 0), 1, period)
  const down = wilder(fall.map((value, i) => value > rise[i] && value > 0 ? value : 0), 1, period)
  const ranges = wilder(closes.map((_, i) => range(i)), 1, period)
  const plus = up.map((value, i) => 100 * value / ranges[i]), minus = down.map((value, i) => 100 * value / ranges[i])
  return { plus, minus, adx: wilder(plus.map((value, i) => 100 * Math.abs(value - minus[i]) / (value + minus[i])), period, period) }
}
const at = (from: number, calculate: (i: number) => number) => closes.map((_, i) => i < from ? NaN : calculate(i))
const mid = (i: number, count: number) => (Math.max(...last(highs, i, count)) + Math.min(...last(lows, i, count))) / 2
const rank = (values: number[], i: number, count: number) => values.slice(i - count, i).filter(value => value <= values[i]).length / count * 100
const width = at(19, i => 4 * deviation(last(closes, i, 20)) / mean(last(closes, i, 20)) * 100)
const rsi14 = rsi(14)
const stochRsi = at(27, i => (rsi14[i] - Math.min(...last(rsi14, i, 14))) / (Math.max(...last(rsi14, i, 14)) - Math.min(...last(rsi14, i, 14))) * 100)
const ema1 = ema(closes, 10), ema2 = ema(ema1, 10), ema3 = ema(ema2, 10)
const macd = ema(closes, 12).map((value, i) => value - ema(closes, 26)[i])

/** Parabolic SAR as an explicit state machine over completed trends. */
function parabolic(step: number, max: number): number[] {
  const out = [NaN]
  let trend = highs[1] - highs[0] >= lows[0] - lows[1] ? 1 : -1
  let start = 1, sar = trend === 1 ? lows[0] : highs[0]
  for (let i = 1; i < closes.length; i++) {
    const series = trend === 1 ? highs : lows
    const seen = series.slice(start, i)
    if (i > start) {
      // The acceleration grows once for every new extreme since the trend began.
      const extremes = seen.filter((value, j) => j === 0 || seen.slice(0, j).every(earlier => (value - earlier) * trend > 0))
      const extreme = extremes.at(-1)!
      sar += Math.min(max, step * extremes.length) * (extreme - sar)
      sar = trend === 1 ? Math.min(sar, lows[i - 1], lows[i - 2] ?? Infinity) : Math.max(sar, highs[i - 1], highs[i - 2] ?? -Infinity)
    }
    if (trend === 1 ? lows[i] < sar : highs[i] > sar) {
      const extreme = seen.length ? (trend === 1 ? Math.max(...seen) : Math.min(...seen)) : series[i]
      sar = trend === 1 ? Math.max(extreme, highs[i], highs[i - 1]) : Math.min(extreme, lows[i], lows[i - 1])
      trend = -trend
      start = i
    }
    out.push(sar)
  }
  return out
}

const references: [Indicator, number[]][] = [
  [{ type: 'EMA', parameters: { period: 10 } }, ema1],
  [{ type: 'DEMA', parameters: { period: 10 } }, ema1.map((value, i) => 2 * value - ema2[i])],
  [{ type: 'TEMA', parameters: { period: 10 } }, ema1.map((value, i) => 3 * (value - ema2[i]) + ema3[i])],
  [{ type: 'RSI' }, rsi14],
  [{ type: 'ATR' }, atr(14)],
  [{ type: 'MACD' }, macd],
  [{ type: 'MACD_SIGNAL' }, ema(macd, 9)],
  [{ type: 'BOLLINGER_UPPER' }, at(19, i => mean(last(closes, i, 20)) + 2 * deviation(last(closes, i, 20)))],
  [{ type: 'BOLLINGER_WIDTH' }, width],
  [{ type: 'BOLLINGER_PERCENT_B', parameters: { period: 20, multiplier: 2.5 } }, at(19, i => 0.5 + (closes[i] - mean(last(closes, i, 20))) / (5 * deviation(last(closes, i, 20))))],
  [{ type: 'BOLLINGER_WIDTH_PERCENTILE' }, at(119, i => rank(width, i, 100))],
  [{ type: 'KELTNER_MIDDLE', parameters: { period: 20 } }, ema(closes, 20)],
  [{ type: 'KELTNER_UPPER', parameters: { period: 20, multiplier: 1.5 } }, ema(closes, 20).map((value, i) => value + 1.5 * atr(20)[i])],
  [{ type: 'DONCHIAN_HIGH', parameters: { period: 20 } }, at(20, i => Math.max(...last(highs, i - 1, 20)))],
  [{ type: 'DONCHIAN_MIDDLE', parameters: { period: 20 } }, at(20, i => mid(i - 1, 20))],
  [{ type: 'HIGHEST', parameters: { period: 20 } }, at(19, i => Math.max(...last(highs, i, 20)))],
  [{ type: 'HIGHEST', source: 'close', parameters: { period: 5 } }, at(4, i => Math.max(...last(closes, i, 5)))],
  [{ type: 'LOWEST', parameters: { period: 20 } }, at(19, i => Math.min(...last(lows, i, 20)))],
  [{ type: 'ICHIMOKU_SENKOU_A' }, at(51, i => (mid(i - 26, 9) + mid(i - 26, 26)) / 2)],
  [{ type: 'ICHIMOKU_SENKOU_B' }, at(77, i => mid(i - 26, 52))],
  [{ type: 'PLUS_DI' }, directional(14).plus],
  [{ type: 'MINUS_DI' }, directional(14).minus],
  [{ type: 'ADX' }, directional(14).adx],
  [{ type: 'STOCH_RSI_K' }, at(29, i => mean(last(stochRsi, i, 3)))],
  [{ type: 'STOCH_RSI_D' }, at(31, i => mean([0, 1, 2].map(j => mean(last(stochRsi, i - j, 3)))))],
  [{ type: 'WILLIAMS_R' }, at(13, i => -100 * (Math.max(...last(highs, i, 14)) - closes[i]) / (Math.max(...last(highs, i, 14)) - Math.min(...last(lows, i, 14))))],
  [{ type: 'MFI' }, at(14, i => {
    const window = Array.from({ length: 14 }, (_, j) => i - j)
    const flow = (sign: number) => sum(window.filter(j => (typical[j] - typical[j - 1]) * sign > 0).map(j => typical[j] * volumes[j]))
    return 100 - 100 / (1 + flow(1) / flow(-1))
  })],
  [{ type: 'CMF', parameters: { period: 20 } }, at(19, i => {
    const flow = closes.map((close, j) => (close - lows[j] - (highs[j] - close)) / (highs[j] - lows[j]) * volumes[j])
    return sum(last(flow, i, 20)) / sum(last(volumes, i, 20))
  })],
  [{ type: 'ZSCORE' }, at(19, i => (closes[i] - mean(last(closes, i, 20))) / deviation(last(closes, i, 20)))],
  [{ type: 'SLOPE', parameters: { period: 10 } }, at(9, i => {
    const y = last(closes, i, 10), x = y.map((_, j) => j)
    return (10 * sum(x.map((value, j) => value * y[j])) - sum(x) * sum(y)) / (10 * sum(x.map(value => value ** 2)) - sum(x) ** 2) / mean(y) * 100
  })],
  [{ type: 'ATR_PERCENT' }, atr(14).map((value, i) => value / closes[i] * 100)],
  [{ type: 'ATR_PERCENTILE' }, at(113, i => rank(atr(14).map((value, j) => value / closes[j]), i, 100))],
  [{ type: 'CHOPPINESS' }, at(14, i => 100 * Math.log(sum(last(closes.map((_, j) => range(j)), i, 14)) / (Math.max(...last(highs, i, 14)) - Math.min(...last(lows, i, 14)))) / Math.log(14))],
  [{ type: 'AROON_UP' }, at(14, i => 100 * last(highs, i, 15).lastIndexOf(Math.max(...last(highs, i, 15))) / 14)],
  [{ type: 'AROON_DOWN' }, at(14, i => 100 * last(lows, i, 15).lastIndexOf(Math.min(...last(lows, i, 15))) / 14)],
  [{ type: 'PSAR' }, parabolic(0.02, 0.2)],
  [{ type: 'CHANDELIER_LONG' }, at(21, i => Math.max(...last(highs, i, 22)) - 3 * atr(22)[i])],
  [{ type: 'CHANDELIER_SHORT' }, at(21, i => Math.min(...last(lows, i, 22)) + 3 * atr(22)[i])],
  [{ type: 'SESSION_VWAP' }, at(0, i => {
    const day = Array.from({ length: i % 96 + 1 }, (_, j) => i - j)
    return sum(day.map(j => typical[j] * volumes[j])) / sum(day.map(j => volumes[j]))
  })],
]

for (const [indicator, expected] of references) {
  test(`${indicator.type} matches an independent calculation, including its warmup`, () => {
    const actual = indicatorSeries(indicator, candles)
    assert.equal(actual.length, candles.length)
    actual.forEach((value, i) => near(value, expected[i], `${indicator.type} at ${i}`))
    if (indicator.type !== 'SESSION_VWAP') assert.equal(actual.findIndex(Number.isFinite), indicatorRequiredCandles(indicator, '15m') - 1)
  })
}

test('RSI reproduces the published StockCharts example', () => {
  const sample = [44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245, 45.8433, 46.0826, 45.8931, 46.0328, 45.6140, 46.2820, 46.2820, 46.0028, 46.0328]
  const values = indicatorSeries({ type: 'RSI' }, sample.map((close, i) => flat(i, close)))
  assert.deepEqual(values.slice(14).map(value => +value.toFixed(1)), [70.5, 66.3, 66.5])
})

const shortSettings = { period: 5, fast: 3, slow: 6, signal: 3, conversion: 3, base: 5, spanB: 8, displacement: 4, smoothK: 2, smoothD: 2, stochPeriod: 5, lookback: 12, multiplier: 1.5 }

test('no indicator changes when later candles are removed', () => {
  for (const type of candleIndicators as Set<IndicatorType>) {
    if (type.startsWith('TIME_SINCE_')) continue
    const indicator: Indicator = { type, parameters: shortSettings }
    const full = indicatorSeries(indicator, candles)
    assert.ok(full.slice(-100).every(Number.isFinite), `${type} has values`)
    for (let length = 1; length < candles.length; length += 13) {
      const partial = indicatorSeries(indicator, candles.slice(0, length))
      assert.deepEqual(partial, full.slice(0, length), `${type} looked past candle ${length}`)
    }
  }
})

test('indicatorSeries equals the values the evaluator compares, with offset and factor', () => {
  for (const type of candleIndicators as Set<IndicatorType>) {
    if (type.startsWith('TIME_SINCE_')) continue
    const indicator: Indicator = { type, offset: 2, parameters: { ...shortSettings, factor: 1.5 } }
    const series = indicatorSeries(indicator, candles)
    near(series[300], indicatorSeries({ ...indicator, offset: 0, parameters: shortSettings }, candles)[298] * 1.5, type)
    const evaluate = createCandleEvaluator('15m', candles)
    for (let i = 0; i < candles.length; i += 7) {
      const value = series[i]
      assert.equal(evaluate([rule(indicator, 'GREATER_THAN_OR_EQUAL', value)], i) && evaluate([rule(indicator, 'LESS_THAN_OR_EQUAL', value)], i), Number.isFinite(value), `${type} at ${i}`)
    }
  }
})

test('candlestick patterns follow their shapes', () => {
  const values = (type: IndicatorType, bars: OHLCV[]) => indicatorSeries({ type }, bars)
  const down = bar(0, 105, 106, 99, 100)
  assert.deepEqual(values('BULLISH_ENGULFING', [down, bar(1, 100, 107, 99, 106)]), [NaN, 1])
  assert.deepEqual(values('BULLISH_ENGULFING', [down, bar(1, 100, 107, 99, 104)]), [NaN, 0])
  assert.deepEqual(values('BEARISH_ENGULFING', [bar(0, 100, 106, 99, 105), bar(1, 105, 106, 98, 99)]), [NaN, 1])
  assert.deepEqual(values('HAMMER', [bar(0, 100, 101.1, 95, 101), bar(1, 100, 106, 99.9, 101)]), [1, 0])
  assert.deepEqual(values('SHOOTING_STAR', [bar(0, 100, 101.1, 95, 101), bar(1, 101, 106, 99.9, 100)]), [0, 1])
  assert.deepEqual(values('INSIDE_BAR', [down, bar(1, 102, 104, 100, 103), bar(2, 103, 108, 101, 107)]), [NaN, 1, 0])
})

test('RSI divergence fires once, on the candle that confirms the pivot', () => {
  // A steep fall to a low, a bounce, then a slow drift to a slightly lower low.
  const path = [...Array.from({ length: 20 }, (_, i) => 120 + (i % 2)), 115, 109, 103, 97, 92, 95, 99, 103, 105, 104, 102.5, 101, 99, 97, 95, 93, 91.5, 94, 97, 100, 101, 102, 103]
  const bars = path.map((close, i) => flat(i, close, 0.2))
  const find = (sample: OHLCV[], parameters = { period: 5, lookback: 15 }) => indicatorSeries({ type: 'RSI_DIVERGENCE', parameters }, sample).flatMap((value, i) => value ? [[i, value]] : [])
  const pivot = path.indexOf(91.5)
  assert.deepEqual(find(bars), [[pivot + 3, 1]])
  const mirrored = path.map((close, i) => flat(i, 220 - close, 0.2))
  assert.deepEqual(find(mirrored), [[pivot + 3, -1]])
  assert.deepEqual(find(bars, { period: 5, lookback: 11 }), [], 'pivots farther apart than the lookback are not compared')
})

test('flat markets give neutral readings instead of rounding noise', () => {
  const still = Array.from({ length: 150 }, (_, i) => bar(i, 0.1, 0.1, 0.1, 0.1, 0))
  for (const [type, value] of [['RSI', 50], ['CCI', 0], ['ZSCORE', 0], ['BOLLINGER_PERCENT_B', 0.5], ['MFI', 50], ['CMF', 0], ['CHOPPINESS', 100], ['STOCH_RSI_K', 50]] as const) {
    near(indicatorSeries({ type }, still).at(-1)!, value, type)
  }
})

test('VWAP restarts each UTC day and stays empty until it has seen one start', () => {
  for (const type of ['VWAP', 'SESSION_VWAP'] as const) {
    const values = indicatorSeries({ type }, candles.slice(40))
    assert.ok(values.slice(0, 56).every(Number.isNaN))
    near(values[56], typical[96], type)
    assert.equal(indicatorRequiredCandles({ type }, '15m'), 96)
  }
})

test('every indicator runs quickly on 12,000 candles', () => {
  const long = walk(12_000, 0.002)
  for (const type of candleIndicators as Set<IndicatorType>) {
    const started = performance.now()
    indicatorSeries({ type }, long)
    const elapsed = performance.now() - started
    assert.ok(elapsed < 1_000, `${type} took ${elapsed.toFixed(0)} ms`)
  }
})

test('ATR and R distances become fixed percentages of the fill price', () => {
  const resolve = (risk: StrategyDSL['riskParameters'], atrValue: number, leverage = 1, direction: 1 | -1 = 1) => resolveRisk(risk, { atr: atrValue, price: 200, direction, leverage })
  const resolved = resolve({ stopLossAtrMultiple: 2, takeProfitRMultiple: 3, trailingStopAtrMultiple: 4 }, 2)!
  near(resolved.stopLossPercentage!, 2)
  near(resolved.takeProfitPercentage!, 6)
  near(resolved.trailingStopPercentage!, 4)
  near(resolve({ stopLossPercentage: 1.5, takeProfitRMultiple: 2 }, NaN)!.takeProfitPercentage!, 3)
  assert.equal(resolve({ stopLossAtrMultiple: 2 }, NaN), undefined, 'no ATR yet')
  assert.equal(resolve({ stopLossAtrMultiple: 2 }, 0), undefined, 'no volatility')
  assert.equal(resolve({ stopLossAtrMultiple: 2 }, 100), undefined, 'a stop at zero')
  assert.equal(resolve({ stopLossAtrMultiple: 2 }, 10, 10), undefined, 'a stop at the liquidation price')
  assert.ok(resolve({ stopLossAtrMultiple: 2 }, 9.9, 10))
  assert.equal(resolve({ stopLossAtrMultiple: 1, takeProfitRMultiple: 20 }, 10, 1, -1), undefined, 'a short target below zero')
})

test('a backtest places the ATR stop and R target from the signal candle and sizes from that stop', () => {
  // Every candle spans 2 points, so ATR(3) is 2 until the entry. Later, wider candles must not move the stop.
  const bars = [flat(0, 100), flat(1, 100), flat(2, 100), flat(3, 100), bar(4, 100, 109, 97, 100), bar(5, 100, 100, 95, 97)]
  const sample = strategy({
    entryConditions: [rule(price, 'GREATER_THAN', 90)],
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'VOLATILITY_RISK_PCT', quantityValue: 1, leverage: 1 },
    riskParameters: { atrPeriod: 3, stopLossAtrMultiple: 2, takeProfitRMultiple: 2.5 },
  })
  const [stopped] = simulate(sample, bars).trades
  assert.equal(stopped.entryDate, bars[2].date, 'no entry before ATR is ready')
  assert.equal(stopped.reason, 'STOP_LOSS')
  near(stopped.exitPrice, 96)
  near(stopped.qty, 25, 'losing 4 points on 25 units is 1% of 10,000')
  near(stopped.netPnl, -100)
  const target = simulate(sample, [...bars.slice(0, 4), bar(4, 100, 110, 97, 100), flat(5, 100)]).trades[0]
  assert.equal(target.reason, 'TAKE_PROFIT')
  near(target.exitPrice, 110)
  const wide = simulate({ ...sample, action: { ...sample.action, leverage: 25 } }, bars)
  assert.equal(wide.trades.length, 0)
  assert.match(wide.executionIssue ?? '', /too wide/)
  assert.equal(strategyLookbackByTimeframe({ ...sample, riskParameters: { ...sample.riskParameters, atrPeriod: 40 } }).get('15m'), 40)
})

const bothWays = (overrides: Partial<StrategyDSL> = {}) => strategy({
  entryConditions: [rule(price, 'CROSSES_ABOVE', 105)],
  oppositeSide: { entryConditions: [rule(price, 'CROSSES_BELOW', 95)] }, ...overrides,
})

test('an opposite signal closes the position and opens the reverse on the same candle', () => {
  const bars = [100, 106, 108, 94, 90, 106, 106].map((close, i) => flat(i, close))
  const { trades } = simulate(bothWays(), bars)
  assert.deepEqual(trades.map(({ side, reason, entryPrice, exitPrice }) => [side, reason, entryPrice, exitPrice]), [
    ['BUY_LONG', 'SIGNAL_EXIT', 106, 94], ['SELL_SHORT', 'SIGNAL_EXIT', 94, 106], ['BUY_LONG', 'END_OF_DATA', 106, 106],
  ])
  near(trades[0].netPnl, +(1_000 / 106 * -12).toFixed(2))
  near(trades[1].netPnl, +(1_000 / 94 * -12).toFixed(2))

  const mirrored = bothWays({ action: { ...strategy().action, type: 'SELL' }, entryConditions: bothWays().oppositeSide!.entryConditions, oppositeSide: { entryConditions: bothWays().entryConditions } })
  assert.deepEqual(simulate(mirrored, bars).trades, trades, 'the same rules trade the same whichever side is primary')

  const halted = simulate(bothWays({ riskParameters: { maxConsecutiveLosses: 1 } }), bars).trades
  assert.deepEqual(halted.map(trade => trade.reason), ['SIGNAL_EXIT'], 'a loss limit closes without reversing')
})

test('both sides at once cancel out, filters bind both sides, and each side uses its own exit', () => {
  const always = (threshold: number) => [rule(price, 'GREATER_THAN', threshold)]
  const bars = [100, 100, 100, 100].map((close, i) => flat(i, close))
  assert.equal(simulate(bothWays({ entryConditions: always(90), oppositeSide: { entryConditions: always(80) } }), bars).trades.length, 0)
  const short = bothWays({ entryConditions: always(200), oppositeSide: { entryConditions: always(90), exitConditions: [rule(price, 'LESS_THAN', 97)] }, exitConditions: always(1) })
  const path = [100, 100, 96, 96].map((close, i) => flat(i, close))
  const [trade] = simulate(short, path).trades
  assert.deepEqual([trade.side, trade.reason, trade.exitDate], ['SELL_SHORT', 'SIGNAL_EXIT', path[2].date])
  assert.equal(simulate({ ...short, filters: [{ daysOfWeek: [2] }] }, path).trades.length, 0)
  assert.deepEqual(strategyTimeframes(bothWays({ oppositeSide: { entryConditions: [rule({ type: 'EMA', timeframe: '4h', parameters: { period: 50 } }, 'LESS_THAN', 5)] } })), ['15m', '4h'])
  assert.equal(strategyLookbackByTimeframe(bothWays({ oppositeSide: { entryConditions: [rule({ type: 'ATR_PERCENTILE', timeframe: '4h' }, 'LESS_THAN', 5)] } })).get('4h'), 114)
})

test('a required rule must hold and does not count toward the score', () => {
  const rules = [rule(price, 'GREATER_THAN', 100, { required: true }), rule(price, 'GREATER_THAN', 50), rule(price, 'GREATER_THAN', 60), rule(price, 'GREATER_THAN', 200)]
  const enters = (threshold: number, close: number) => createStrategyEvaluator(strategy({ entryConditions: rules, logicGates: [{ id: 'score', operator: 'WEIGHTED_SCORE', threshold }] }), [flat(0, close)]).entry(0)
  assert.equal(enters(2, 110), true)
  assert.equal(enters(3, 110), false, 'the required rule earned a point')
  assert.equal(enters(2, 90), false, 'the required rule was optional')
})

/** Replays candles as trades: the open, the extreme against the position, the one for it, then the close. */
function replay(t: test.TestContext, sample: StrategyDSL, bars: OHLCV[]) {
  let now = bars[0].timestamp
  t.mock.method(Date, 'now', () => now)
  let state: PaperAccount = newPaperAccount()
  state = { ...state, ...startStrategy(state, sample, 'replay') }
  assert.equal(state.activeStrategies[0].status, 'RUNNING', paperStrategyError(sample))
  let id = 0
  const entries: { bar: string; side?: string; price: number }[] = []
  for (let i = 2; i < bars.length; i++) {
    const { open, high, low, close, timestamp } = bars[i]
    for (const step of [0, 1, 2, 3]) {
      const long = state.positions[0]?.side !== 'SHORT'
      now = timestamp + 1_000 + step * 200_000
      const value = step === 0 ? open : step === 3 ? close : (step === 1) === long ? low : high
      state = { ...state, ...applyMarketTrade(state, 'BTC/USDT', { id: ++id, price: value, timestamp: now }, step === 0 ? { '15m': bars.slice(0, i) } : {}) }
      // A round trip through storage, as on the server.
      state = JSON.parse(JSON.stringify(state)) as PaperAccount
      const position = state.positions[0]
      if (position?.openedAt === now) entries.push({ bar: bars[i - 1].date, side: position.side, price: position.avgPrice })
    }
  }
  return { entries, state }
}

const reversal = strategy({
  entryConditions: [rule({ type: 'EMA', parameters: { period: 5 } }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 13 } })],
  oppositeSide: { entryConditions: [rule({ type: 'EMA', parameters: { period: 5 } }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 13 } })] },
  riskParameters: { stopLossAtrMultiple: 1.5, takeProfitRMultiple: 2 },
})
const scored = strategy({
  entryConditions: [
    rule({ type: 'CHOPPINESS' }, 'LESS_THAN', 60, { required: true }),
    rule({ type: 'MFI' }, 'GREATER_THAN', 55), rule({ type: 'STOCH_RSI_K' }, 'GREATER_THAN', 60), rule(price, 'GREATER_THAN', { type: 'PSAR' }),
  ],
  exitConditions: [rule(price, 'LESS_THAN', { type: 'CHANDELIER_LONG', parameters: { period: 10, multiplier: 2 } })],
  logicGates: [{ id: 'score', operator: 'WEIGHTED_SCORE', threshold: 2 }],
  riskParameters: { stopLossAtrMultiple: 2, trailingStopAtrMultiple: 2.5, atrPeriod: 10 },
})

for (const [name, sample] of [['a two-sided ATR strategy', reversal], ['a scored long strategy', scored]] as const) {
  test(`backtest and paper replay agree on every entry of ${name}`, t => {
    const paper = replay(t, sample, candles).entries
    const backtest = simulate(sample, candles).trades.map(({ entryDate, side, entryPrice }) => ({ bar: entryDate, side: side === 'BUY_LONG' ? 'LONG' : 'SHORT', price: entryPrice }))
    assert.ok(backtest.length > 8, `only ${backtest.length} trades`)
    if (sample.oppositeSide) assert.equal(new Set(backtest.map(entry => entry.side)).size, 2)
    assert.deepEqual(paper, backtest)
  })
}

test('paper reversal closes and reopens on one trade and keeps the resolved risk with the position', t => {
  const bars = [100, 100, 106, 106, 94, 94].map((close, i) => flat(i, close))
  const { state } = replay(t, bothWays({ riskParameters: { stopLossAtrMultiple: 8, atrPeriod: 2 } }), bars)
  assert.deepEqual(state.trades.map(({ type, price: fill }) => [type, fill]), [['SELL', 94], ['SELL', 94], ['BUY', 106]])
  assert.equal(state.trades[0].marketTradeId, state.trades[1].marketTradeId)
  const [position] = state.positions
  assert.equal(position.side, 'SHORT')
  // Candle ranges 2, 2, 7, 2, 13: Wilder's ATR(2) on the last closed candle is 8.125.
  near(position.risk!.stopLossPercentage!, 8 * 8.125 / 94 * 100)
  near(state.balance + position.margin!, 100_000 - 1_000 * 12 / 106 - 0.001 * 1_000 / 106 * (106 + 94))
})

test('an account saved by the older version loads and still honours its stop', t => {
  const now = midnight + 10 * quarter
  t.mock.method(Date, 'now', () => now)
  const old = JSON.parse(JSON.stringify({
    ...newPaperAccount(), balance: 99_000,
    positions: [{ symbol: 'BTC/USDT', qty: 10, avgPrice: 100, currentPrice: 100, side: 'LONG', strategyId: 'old', openedAt: now - quarter, margin: 1_000 }],
    activeStrategies: [{ id: 'old', name: 'Old', strategy: strategy({ riskParameters: { stopLossPercentage: 3 } }), status: 'RUNNING', pnl: 0, startedAt: now - 2 * quarter, lastFillAt: now - quarter }],
  })) as PaperAccount
  const held = applyMarketTrade(old, 'BTC/USDT', { id: 1, price: 98, timestamp: now }, {})
  assert.equal(held.positions!.length, 1)
  const closed = applyMarketTrade(old, 'BTC/USDT', { id: 1, price: 97, timestamp: now }, {})
  assert.equal(closed.positions!.length, 0)
  near(closed.balance!, 99_970 - 0.001 * 10 * (100 + 97))
})

test('the audit asks plain questions about rules that cannot mean what they say', () => {
  const stop = { stopLossPercentage: 2 }
  const audit = (entry: Condition[], overrides: Partial<StrategyDSL> = {}) => auditCompiledStrategy(strategy({ entryConditions: entry, riskParameters: stop, ...overrides })) ?? 'accepted'
  const cases: [Condition, RegExp][] = [
    [rule(price, 'GREATER_THAN', { type: 'RSI' }), /RSI is not a price/],
    [rule({ type: 'EMA', parameters: { period: 20 } }, 'CROSSES_ABOVE', { type: 'MACD' }), /MACD is not a price/],
    [rule({ type: 'VOLUME' }, 'GREATER_THAN', price), /volume threshold/],
    [rule({ type: 'CCI' }, 'GREATER_THAN', { type: 'RSI' }), /different scales/],
    [rule({ type: 'MFI' }, 'GREATER_THAN', 120), /between 0 and 100/],
    [rule({ type: 'RSI' }, 'GREATER_THAN', 100), /never go beyond/],
    [rule({ type: 'WILLIAMS_R' }, 'LESS_THAN', 20), /between -100 and 0/],
    [rule({ type: 'CMF' }, 'GREATER_THAN', 5), /between -1 and 1/],
    [rule({ type: 'BOLLINGER_PERCENT_B' }, 'LESS_THAN', 20), /0 at the lower band/],
    [rule({ type: 'ZSCORE', parameters: { period: 10 } }, 'LESS_THAN', -3), /cannot reach/],
    [rule({ type: 'HAMMER' }, 'EQUAL', 2), /when the pattern appears/],
    [rule({ type: 'OBV' }, 'GREATER_THAN', 1_000), /rising or falling/],
    [rule(price, 'CROSSES_ABOVE', { type: 'HIGHEST', parameters: { period: 20 } }), /includes the current candle/],
    [rule(price, 'LESS_THAN', { type: 'LOWEST', parameters: { period: 20 } }), /includes the current candle/],
    [rule({ type: 'PSAR', parameters: { step: 0.3, max: 0.2 } }, 'LESS_THAN', price), /Parabolic SAR/],
    [rule({ type: 'MFI', parameters: { multiplier: 2 } }, 'LESS_THAN', 20), /does not support the multiplier/],
    [rule({ type: 'ATR_PERCENTILE', parameters: { lookback: 900 } }, 'LESS_THAN', 20), /1 to 500/],
    [rule({ type: 'ADX', source: 'open' }, 'GREATER_THAN', 20), /full candle/],
    [rule(price, 'GREATER_THAN', { type: 'SESSION_VWAP', timeframe: '1d' }), /shorter than one day/],
  ]
  for (const [condition, expected] of cases) {
    assert.match(audit([condition]), expected)
    assert.match(audit([rule(price, 'GREATER_THAN', 1)], { oppositeSide: { entryConditions: [condition] } }), expected, 'the other side is checked too')
  }
  const accepted: Condition[] = [
    rule({ type: 'BOLLINGER_UPPER', offset: 1 }, 'LESS_THAN', { type: 'KELTNER_UPPER', offset: 1 }),
    rule(price, 'CROSSES_ABOVE', { type: 'HIGHEST', offset: 1, parameters: { period: 20 } }),
    rule({ type: 'PLUS_DI' }, 'GREATER_THAN', { type: 'MINUS_DI' }), rule({ type: 'BULLISH_ENGULFING' }, 'EQUAL', 1),
    rule({ type: 'RSI_DIVERGENCE' }, 'EQUAL', -1), rule({ type: 'ATR' }, 'GREATER_THAN', { type: 'PRICE', parameters: { factor: 0.02 } }),
    rule({ type: 'OBV' }, 'GREATER_THAN', { type: 'OBV', offset: 1 }), rule({ type: 'MACD' }, 'GREATER_THAN', 0),
    rule({ type: 'ICHIMOKU_SENKOU_B', parameters: { spanB: 52, displacement: 26 } }, 'LESS_THAN', price),
    rule({ type: 'STOCH_RSI_K', parameters: { stochPeriod: 14, smoothK: 3 } }, 'CROSSES_ABOVE', { type: 'STOCH_RSI_D' }),
  ]
  for (const condition of accepted) {
    assert.equal(audit([condition]), 'accepted', condition.left.type)
    assert.equal(paperStrategyError(strategy({ entryConditions: [condition], riskParameters: stop })), undefined)
  }
})

test('risk and two-sided settings are checked in the audit, the backtest and the paper demo', () => {
  const cases: [Partial<StrategyDSL>, RegExp][] = [
    [{ riskParameters: { stopLossPercentage: 2, stopLossAtrMultiple: 2 } }, /Which one should it use/],
    [{ riskParameters: { stopLossPercentage: 2, takeProfitPercentage: 4, takeProfitRMultiple: 2 } }, /more than one way/],
    [{ riskParameters: { takeProfitRMultiple: 2 } }, /needs a stop loss|close the position/],
    [{ riskParameters: { stopLossAtrMultiple: -1 } }, /above 0/],
    [{ riskParameters: { stopLossAtrMultiple: 1, atrPeriod: 2.5 } }, /ATR period/],
  ]
  for (const [overrides, expected] of cases) {
    assert.match(auditCompiledStrategy(strategy(overrides)) ?? '', expected)
    assert.ok(paperStrategyError(strategy(overrides)))
    assert.ok(simulate(strategy(overrides), candles).executionIssue)
  }
  const audit = (overrides: Partial<StrategyDSL>) => auditCompiledStrategy(bothWays(overrides))
  assert.equal(audit({}), undefined, 'an opposite signal is an exit')
  assert.equal(audit({ riskParameters: { stopLossAtrMultiple: 2 }, action: { ...strategy().action, quantityType: 'VOLATILITY_RISK_PCT', quantityValue: 1 } }), undefined)
  assert.match(audit({ oppositeSide: { entryConditions: [] } }) ?? '', /open the short/)
  assert.match(audit({ oppositeSide: { entryConditions: bothWays().entryConditions } }) ?? '', /same rule/)
  assert.match(audit({ action: { ...strategy().action, orderType: 'LIMIT', limitPriceOffsetPct: 1 } }) ?? '', /market orders/)
  const score = [{ id: 'score', operator: 'WEIGHTED_SCORE' as const, threshold: 1 }]
  assert.equal(audit({ logicGates: score }), undefined)
  const required = { oppositeSide: { entryConditions: [rule(price, 'LESS_THAN', 95, { required: true })] } }
  assert.match(audit({ logicGates: score, ...required }) ?? '', /reachable/)
  assert.match(audit({ logicGates: [{ id: 'any', operator: 'ANY_TRUE' }], ...required }) ?? '', /must-have/)
  assert.match(paperStrategyError(bothWays({ logicGates: score, ...required })) ?? '', /earn points/)
  assert.match(paperStrategyError(strategy({ timeframe: '1m', entryConditions: [rule(price, 'GREATER_THAN', { type: 'VWAP' })] })) ?? '', /3m or longer/)
})

test('requested opposite rules, must-have flags and request limits are enforced', () => {
  const wanted = bothWays({ riskParameters: { stopLossPercentage: 2 } })
  assert.equal(preservesStrategyConstraints(wanted, wanted), true)
  assert.equal(preservesStrategyConstraints({ ...wanted, oppositeSide: undefined }, wanted), false)
  const required = { ...wanted, entryConditions: wanted.entryConditions.map(condition => ({ ...condition, required: true })) }
  assert.equal(preservesStrategyConstraints(wanted, required), false)
  const { type, quantityType, quantityValue } = wanted.action
  assert.equal(preservesStrategyConstraints({ ...wanted, action: { type, quantityType, quantityValue } }, { action: { orderType: 'MARKET', leverage: 1 } }), true)
  const many = (count: number) => Array.from({ length: count }, () => rule(price, 'GREATER_THAN', 1))
  assert.equal(boundedStrategy.safeParse(bothWays({ entryConditions: many(160), oppositeSide: { entryConditions: many(160) } })).success, true)
  assert.equal(boundedStrategy.safeParse(bothWays({ oppositeSide: { entryConditions: many(161) } })).success, false)
})

test('a value compared with a multiple of itself is refused, and with an earlier candle is not', () => {
  const rule = (right: object) => auditCompiledStrategy(strategy({ entryConditions: [{ id: 'a', left: { type: 'PRICE' }, comparator: 'LESS_THAN_OR_EQUAL', right }] as StrategyDSL['entryConditions'], riskParameters: { stopLossPercentage: 2 } }))
  assert.match(rule({ type: 'PRICE', parameters: { factor: 0.9 } }) ?? '', /multiple of itself/)
  assert.equal(rule({ type: 'PRICE', offset: 1, parameters: { factor: 0.9 } }), undefined)
  assert.equal(rule({ type: 'SMA', parameters: { period: 50, factor: 0.9 } }), undefined)
})
