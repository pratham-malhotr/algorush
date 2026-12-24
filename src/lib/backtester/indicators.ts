import type { Indicator, IndicatorType } from '../types/strategy'
import type { OHLCV } from './engine'

// Every calculator reads candles up to and including index i, never later ones.
// Values before an indicator has enough history are partial. seriesFor() hides them as NaN.

const dayMs = 86_400_000

export function calculateSMA(series: number[], period: number): number[] {
  // Each window is summed afresh, so the value depends only on the window and no rounding error builds up.
  return series.map((_, i) => {
    const start = Math.max(0, i - Math.max(1, period) + 1)
    let sum = 0
    for (let j = start; j <= i; j++) sum += series[j]
    return sum / (i - start + 1)
  })
}

/** Seeded with the simple average of the first `period` values from `start`. Earlier values are partial averages. */
export function calculateEMA(series: number[], period: number, start = 0): number[] {
  const p = Math.max(1, period)
  const k = 2 / (p + 1)
  const ema: number[] = new Array(series.length)
  let sum = 0
  for (let i = 0; i < series.length; i++) {
    if (i < start) ema[i] = series[i]
    else if (i < start + p) {
      sum += series[i]
      ema[i] = sum / (i - start + 1)
    } else ema[i] = series[i] * k + ema[i - 1] * (1 - k)
  }
  return ema
}

export function calculateWMA(series: number[], period: number): number[] {
  return series.map((_, i) => {
    const count = Math.min(Math.max(1, period), i + 1)
    let sum = 0
    for (let j = 0; j < count; j++) sum += series[i - count + 1 + j] * (j + 1)
    return sum / (count * (count + 1) / 2)
  })
}

export function calculateHMA(series: number[], period: number): number[] {
  const p = Math.max(2, period)
  const half = calculateWMA(series, Math.floor(p / 2))
  const full = calculateWMA(series, p)
  return calculateWMA(half.map((value, i) => 2 * value - full[i]), Math.floor(Math.sqrt(p)))
}

function calculateDEMA(series: number[], period: number): number[] {
  const first = calculateEMA(series, period)
  const second = calculateEMA(first, period, period - 1)
  return first.map((value, i) => 2 * value - second[i])
}

function calculateTEMA(series: number[], period: number): number[] {
  const first = calculateEMA(series, period)
  const second = calculateEMA(first, period, period - 1)
  const third = calculateEMA(second, period, 2 * (period - 1))
  return first.map((value, i) => 3 * value - 3 * second[i] + third[i])
}

function shareOf(gain: number, loss: number): number {
  if (loss === 0) return gain === 0 ? 50 : 100
  return 100 * gain / (gain + loss)
}

export function calculateRSI(series: number[], period: number = 14): number[] {
  const rsi: number[] = new Array(series.length).fill(50)
  const p = Math.max(1, period)
  let gain = 0
  let loss = 0
  for (let i = 1; i < series.length; i++) {
    const change = series[i] - series[i - 1]
    const up = Math.max(0, change)
    const down = Math.max(0, -change)
    if (i <= p) {
      gain += up / p
      loss += down / p
    } else {
      gain = (gain * (p - 1) + up) / p
      loss = (loss * (p - 1) + down) / p
    }
    if (i >= p) rsi[i] = shareOf(gain, loss)
  }
  return rsi
}

function trueRanges(highs: number[], lows: number[], closes: number[]): number[] {
  return highs.map((high, i) => i === 0 ? high - lows[i]
    : Math.max(high - lows[i], Math.abs(high - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])))
}

/** Wilder's average true range. */
export function calculateATR(highs: number[], lows: number[], closes: number[], period: number = 14): number[] {
  const p = Math.max(1, period)
  const atr: number[] = []
  let sum = 0
  trueRanges(highs, lows, closes).forEach((range, i) => {
    sum += range
    atr.push(i < p ? sum / (i + 1) : (atr[i - 1] * (p - 1) + range) / p)
  })
  return atr
}

function deviations(series: number[], averages: number[], period: number): number[] {
  return averages.map((mean, i) => {
    const start = Math.max(0, i - period + 1)
    let variance = 0
    for (let j = start; j <= i; j++) variance += (series[j] - mean) ** 2
    const deviation = Math.sqrt(variance / (i - start + 1))
    return deviation > Math.abs(mean) * 1e-12 ? deviation : 0 // Rounding noise on a flat window is not volatility.
  })
}

export function calculateBollingerBands(closes: number[], period: number = 20, stdDevMultiplier: number = 2.0) {
  const p = Math.max(2, period)
  const middle = calculateSMA(closes, p)
  const deviation = deviations(closes, middle, p)
  const upper = middle.map((mean, i) => mean + stdDevMultiplier * deviation[i])
  const lower = middle.map((mean, i) => mean - stdDevMultiplier * deviation[i])
  const width = middle.map((mean, i) => mean > 0 ? (upper[i] - lower[i]) / mean : 0)
  return { middle, upper, lower, width }
}

function calculateZScore(series: number[], period: number): number[] {
  const average = calculateSMA(series, period)
  const deviation = deviations(series, average, period)
  return series.map((value, i) => deviation[i] ? (value - average[i]) / deviation[i] : 0)
}

/** Least-squares slope per candle, as a percentage of the window's average. */
function calculateSlope(series: number[], period: number): number[] {
  const middle = (period - 1) / 2
  const spread = period * (period ** 2 - 1) / 12
  const average = calculateSMA(series, period)
  return series.map((_, i) => {
    if (i < period - 1) return NaN
    let sum = 0
    for (let j = 0; j < period; j++) sum += (j - middle) * (series[i - period + 1 + j] - average[i])
    return sum / spread / average[i] * 100
  })
}

export function calculateMACD(closes: number[], fastPeriod: number = 12, slowPeriod: number = 26, signalPeriod: number = 9) {
  const fast = calculateEMA(closes, fastPeriod)
  const slow = calculateEMA(closes, slowPeriod)
  const macdLine = fast.map((value, i) => value - slow[i])
  const signalLine = calculateEMA(macdLine, signalPeriod, Math.max(fastPeriod, slowPeriod) - 1)
  return { macdLine, signalLine, histogram: macdLine.map((value, i) => value - signalLine[i]) }
}

/** Restarts at 00:00 UTC. NaN until the data contains the start of a day. */
function calculateSessionVWAP(data: OHLCV[]): number[] {
  let day: number | undefined
  let volume = 0
  let value = 0
  return data.map(bar => {
    const current = Math.floor(bar.timestamp / dayMs)
    if (current !== day) {
      day = bar.timestamp % dayMs === 0 ? current : undefined
      volume = 0
      value = 0
    }
    if (day === undefined) return NaN
    const typical = (bar.high + bar.low + bar.close) / 3
    volume += bar.volume
    value += typical * bar.volume
    return volume > 0 ? value / volume : typical
  })
}

function calculateSupertrend(highs: number[], lows: number[], closes: number[], period: number, multiplier: number): number[] {
  const atr = calculateATR(highs, lows, closes, period)
  const line: number[] = new Array(closes.length).fill(NaN)
  let upper = Infinity
  let lower = -Infinity
  let rising = false
  for (let i = period - 1; i < closes.length; i++) {
    const middle = (highs[i] + lows[i]) / 2
    const upperBand = middle + multiplier * atr[i]
    const lowerBand = middle - multiplier * atr[i]
    if (upperBand < upper || closes[i - 1] > upper) upper = upperBand
    if (lowerBand > lower || closes[i - 1] < lower) lower = lowerBand
    rising = rising ? closes[i] >= lower : closes[i] > upper
    line[i] = rising ? lower : upper
  }
  return line
}

/** Highest (direction 1) or lowest (-1) of the last `period` values including the current one, in linear time. */
function rollingExtreme(values: number[], period: number, direction: 1 | -1): number[] {
  const queue: number[] = []
  let head = 0
  return values.map((value, i) => {
    while (queue.length > head && (value - values[queue[queue.length - 1]]) * direction >= 0) queue.pop()
    queue.push(i)
    if (queue[head] <= i - period) head++
    return values[queue[head]]
  })
}

function channelPosition(highs: number[], lows: number[], closes: number[], period: number): number[] {
  const top = rollingExtreme(highs, period, 1)
  const bottom = rollingExtreme(lows, period, -1)
  return closes.map((close, i) => top[i] === bottom[i] ? 50 : (close - bottom[i]) / (top[i] - bottom[i]) * 100)
}

export function calculateStochastic(highs: number[], lows: number[], closes: number[], period: number = 14, smoothK: number = 3, smoothD: number = 3) {
  const k = calculateSMA(channelPosition(highs, lows, closes, Math.max(2, period)), smoothK)
  return { k, d: calculateSMA(k, smoothD) }
}

export function calculateWilliamsR(highs: number[], lows: number[], closes: number[], period: number = 14): number[] {
  return channelPosition(highs, lows, closes, Math.max(2, period)).map(position => position - 100)
}

/** Wilder's directional indicators, each 0 to 100. */
function calculateDirectional(highs: number[], lows: number[], closes: number[], period: number) {
  const p = Math.max(2, period)
  const ranges = trueRanges(highs, lows, closes)
  const plus: number[] = new Array(closes.length).fill(NaN)
  const minus = [...plus]
  const adx = [...plus]
  let range = 0
  let up = 0
  let down = 0
  let initial = 0
  for (let i = 1; i < closes.length; i++) {
    const rise = highs[i] - highs[i - 1]
    const fall = lows[i - 1] - lows[i]
    const decay = i > p ? (p - 1) / p : 1
    range = range * decay + ranges[i]
    up = up * decay + (rise > Math.max(0, fall) ? rise : 0)
    down = down * decay + (fall > Math.max(0, rise) ? fall : 0)
    if (i < p) continue
    plus[i] = range > 0 ? up / range * 100 : 0
    minus[i] = range > 0 ? down / range * 100 : 0
    const total = plus[i] + minus[i]
    const dx = total > 0 ? 100 * Math.abs(plus[i] - minus[i]) / total : 0
    if (i < 2 * p) initial += dx
    if (i === 2 * p - 1) adx[i] = initial / p
    if (i >= 2 * p) adx[i] = (adx[i - 1] * (p - 1) + dx) / p
  }
  return { plus, minus, adx }
}

export function calculateCCI(highs: number[], lows: number[], closes: number[], period: number = 20): number[] {
  const p = Math.max(2, period)
  const typical = closes.map((close, i) => (highs[i] + lows[i] + close) / 3)
  const average = calculateSMA(typical, p)
  return typical.map((price, i) => {
    const start = Math.max(0, i - p + 1)
    let deviation = 0
    for (let j = start; j <= i; j++) deviation += Math.abs(typical[j] - average[i])
    deviation /= i - start + 1
    return deviation > Math.abs(average[i]) * 1e-12 ? (price - average[i]) / (0.015 * deviation) : 0
  })
}

function calculateOBV(closes: number[], volumes: number[]): number[] {
  let total = 0
  return closes.map((close, i) => total += i ? Math.sign(close - closes[i - 1]) * volumes[i] : 0)
}

function calculateMFI(highs: number[], lows: number[], closes: number[], volumes: number[], period: number): number[] {
  const typical = closes.map((close, i) => (highs[i] + lows[i] + close) / 3)
  return typical.map((_, i) => {
    let inflow = 0
    let outflow = 0
    for (let j = Math.max(1, i - period + 1); j <= i; j++) {
      if (typical[j] > typical[j - 1]) inflow += typical[j] * volumes[j]
      else if (typical[j] < typical[j - 1]) outflow += typical[j] * volumes[j]
    }
    return shareOf(inflow, outflow)
  })
}

function calculateCMF(highs: number[], lows: number[], closes: number[], volumes: number[], period: number): number[] {
  const flow = closes.map((close, i) => highs[i] === lows[i] ? 0 : (2 * close - highs[i] - lows[i]) / (highs[i] - lows[i]) * volumes[i])
  const averageFlow = calculateSMA(flow, period)
  const averageVolume = calculateSMA(volumes, period)
  return averageFlow.map((value, i) => averageVolume[i] > 0 ? value / averageVolume[i] : 0)
}

function calculateChoppiness(highs: number[], lows: number[], closes: number[], period: number): number[] {
  const averageRange = calculateSMA(trueRanges(highs, lows, closes), period)
  const top = rollingExtreme(highs, period, 1)
  const bottom = rollingExtreme(lows, period, -1)
  return averageRange.map((range, i) => top[i] === bottom[i] ? 100
    : 100 * Math.log10(range * period / (top[i] - bottom[i])) / Math.log10(period))
}

/** How recent the highest high (direction 1) or lowest low (-1) of the last period + 1 candles is. The latest of equals counts. */
function calculateAroon(values: number[], period: number, direction: 1 | -1): number[] {
  return values.map((_, i) => {
    let best = Math.max(0, i - period)
    for (let j = best + 1; j <= i; j++) if ((values[j] - values[best]) * direction >= 0) best = j
    return 100 * (period - (i - best)) / period
  })
}

/** Share of the previous `lookback` values that are at or below the current one, 0 to 100. */
function percentileRank(values: number[], lookback: number): number[] {
  return values.map((value, i) => {
    if (i < lookback) return NaN
    let count = 0
    for (let j = i - lookback; j < i; j++) if (values[j] <= value) count++
    return count / lookback * 100
  })
}

function calculatePSAR(highs: number[], lows: number[], step: number, max: number): number[] {
  const sar: number[] = new Array(highs.length).fill(NaN)
  if (highs.length < 2) return sar
  let rising = highs[1] - highs[0] >= lows[0] - lows[1]
  let stop = rising ? lows[0] : highs[0]
  let extreme = rising ? highs[1] : lows[1]
  let acceleration = step
  for (let i = 1; i < highs.length; i++) {
    if (i > 1) {
      stop += acceleration * (extreme - stop)
      // The stop may not enter the range of the previous two candles.
      stop = rising ? Math.min(stop, lows[i - 1], lows[i - 2]) : Math.max(stop, highs[i - 1], highs[i - 2])
    }
    if (rising ? lows[i] < stop : highs[i] > stop) {
      rising = !rising
      stop = rising ? Math.min(extreme, lows[i], lows[i - 1]) : Math.max(extreme, highs[i], highs[i - 1])
      extreme = rising ? highs[i] : lows[i]
      acceleration = step
    } else if (i > 1 && (rising ? highs[i] > extreme : lows[i] < extreme)) {
      extreme = rising ? highs[i] : lows[i]
      acceleration = Math.min(max, acceleration + step)
    }
    sar[i] = stop
  }
  return sar
}

const pivotStrength = 3

/** Signals on the candle that confirms a pivot, three candles after it, by comparing it with the previous pivot of the same kind. */
function calculateRSIDivergence(highs: number[], lows: number[], closes: number[], period: number, lookback: number): number[] {
  const rsi = calculateRSI(closes, period)
  const signals: number[] = new Array(closes.length).fill(0)
  for (const direction of [1, -1] as const) {
    const values = direction === 1 ? lows : highs
    let previous: number | undefined
    for (let i = period + 2 * pivotStrength; i < values.length; i++) {
      const pivot = i - pivotStrength
      let confirmed = true
      for (let j = 1; j <= pivotStrength; j++) {
        if ((values[pivot - j] - values[pivot]) * direction <= 0 || (values[pivot + j] - values[pivot]) * direction < 0) confirmed = false
      }
      if (!confirmed) continue
      if (previous !== undefined && pivot - previous <= lookback &&
          (values[pivot] - values[previous]) * direction < 0 && (rsi[pivot] - rsi[previous]) * direction > 0) signals[i] += direction
      previous = pivot
    }
  }
  return signals
}

function candlePattern(type: IndicatorType, data: OHLCV[]): number[] {
  return data.map((bar, i) => {
    const body = Math.abs(bar.close - bar.open)
    const range = bar.high - bar.low
    if (type === 'HAMMER' || type === 'SHOOTING_STAR') {
      const upperWick = bar.high - Math.max(bar.open, bar.close)
      const lowerWick = Math.min(bar.open, bar.close) - bar.low
      const [tail, nose] = type === 'HAMMER' ? [lowerWick, upperWick] : [upperWick, lowerWick]
      return Number(range > 0 && tail >= 2 * body && nose <= range * 0.1)
    }
    const previous = data[i - 1]
    if (!previous) return NaN
    if (type === 'INSIDE_BAR') return Number(bar.high <= previous.high && bar.low >= previous.low && range < previous.high - previous.low)
    const direction = type === 'BULLISH_ENGULFING' ? 1 : -1
    const previousBody = (previous.open - previous.close) * direction
    // Crypto trades without gaps, so an open can miss the previous close by a tick. A twentieth of the body is allowed.
    return Number(previousBody > 0 && (bar.close - previous.open) * direction >= 0 &&
      (previous.close - bar.open) * direction >= -0.05 * previousBody && (bar.close - bar.open) * direction > previousBody)
  })
}

const defaultPeriods: Partial<Record<IndicatorType, number>> = {
  SUPERTREND: 10, CCI: 20, VOLUME_SMA: 20, ZSCORE: 20, CMF: 20, HIGHEST: 20, LOWEST: 20, CHANDELIER_LONG: 22, CHANDELIER_SHORT: 22,
}

export function indicatorSettings({ type, parameters: p = {} }: Indicator) {
  const base = p.base ?? 26
  return {
    period: p.period ?? defaultPeriods[type] ?? (/^(?:BOLLINGER|KELTNER|DONCHIAN)_/.test(type) ? 20 : 14),
    multiplier: p.multiplier ?? (/^(?:SUPERTREND|CHANDELIER_)/.test(type) ? 3 : 2),
    fast: p.fast ?? 12,
    slow: p.slow ?? 26,
    signal: p.signal ?? 9,
    conversion: p.conversion ?? 9,
    base,
    spanB: p.spanB ?? 52,
    displacement: p.displacement ?? base,
    smoothK: p.smoothK ?? 3,
    smoothD: p.smoothD ?? 3,
    stochPeriod: p.stochPeriod ?? 14,
    lookback: p.lookback ?? (type === 'RSI_DIVERGENCE' ? 30 : 100),
    step: p.step ?? 0.02,
    max: p.max ?? 0.2,
  }
}

type Settings = ReturnType<typeof indicatorSettings>

export const lookbackKeys = ['period', 'fast', 'slow', 'signal', 'conversion', 'base', 'smoothK', 'smoothD', 'stochPeriod', 'lookback', 'spanB', 'displacement'] as const
export const maxLookback = 500

/** The parameters an indicator reads, besides factor. */
export function indicatorParameters(type: IndicatorType): (keyof Settings)[] {
  if (type.startsWith('MACD')) return ['fast', 'slow', 'signal']
  if (type === 'ICHIMOKU_SENKOU_A') return ['conversion', 'base', 'displacement']
  if (type === 'ICHIMOKU_SENKOU_B') return ['base', 'spanB', 'displacement']
  if (type.startsWith('ICHIMOKU_')) return ['conversion', 'base']
  if (type.startsWith('STOCHASTIC_')) return ['period', 'smoothK', 'smoothD']
  if (type.startsWith('STOCH_RSI_')) return ['period', 'stochPeriod', 'smoothK', 'smoothD']
  if (type === 'BOLLINGER_WIDTH_PERCENTILE') return ['period', 'multiplier', 'lookback']
  if (type === 'ATR_PERCENTILE' || type === 'RSI_DIVERGENCE') return ['period', 'lookback']
  if (type === 'PSAR') return ['step', 'max']
  if (/^(?:BOLLINGER_|KELTNER_|SUPERTREND|CHANDELIER_)/.test(type)) return ['period', 'multiplier']
  if (/^(?:PRICE|VOLUME|VWAP|SESSION_VWAP|OBV|TIME_SINCE_.*|.*_ENGULFING|HAMMER|SHOOTING_STAR|INSIDE_BAR)$/.test(type)) return []
  return ['period']
}

const needsTwo = /^(?:BOLLINGER_|ZSCORE|SLOPE|CHOPPINESS|CCI|WILLIAMS_R|STOCHASTIC_|ADX|PLUS_DI|MINUS_DI|HMA)/

/** Explains a value the engine cannot calculate with. */
export function parameterError(indicator: Indicator): string | undefined {
  const settings = indicatorSettings(indicator)
  const used = indicatorParameters(indicator.type)
  const factor = indicator.parameters?.factor ?? 1
  if (used.some(key => (lookbackKeys as readonly string[]).includes(key) &&
      (!Number.isInteger(settings[key]) || settings[key] < 1 || settings[key] > maxLookback))) {
    return 'Use integer indicator lookbacks from 1 to 500 candles.'
  }
  if (used.includes('period') && settings.period < 2 && needsTwo.test(indicator.type)) return `${indicator.type} needs a period of at least 2 candles. What period should it use?`
  if (indicator.type === 'RSI_DIVERGENCE' && settings.lookback < 5) return 'RSI divergence compares two swing points. Use a lookback of at least 5 candles.'
  if (indicator.type === 'PSAR' && !(settings.step > 0 && settings.step <= settings.max && settings.max <= 1)) {
    return 'Parabolic SAR needs a step above 0 that is no larger than its maximum, and a maximum of at most 1. The usual values are 0.02 and 0.2.'
  }
  if (!(factor > 0) || (used.includes('multiplier') && !(settings.multiplier > 0))) return 'What positive multiplier should the indicator use?'
}

/** Closed candles needed before the first value. `duration` is the candle length in milliseconds. */
export function indicatorWarmup(type: IndicatorType, settings: Settings, duration: number): number {
  const { period, fast, slow, signal, conversion, base, spanB, displacement, smoothK, smoothD, stochPeriod, lookback } = settings
  switch (type) {
    case 'PRICE': case 'VOLUME': case 'OBV': case 'TIME_SINCE_ENTRY': case 'TIME_SINCE_LAST_TRADE': case 'HAMMER': case 'SHOOTING_STAR': return 1
    case 'VWAP': case 'SESSION_VWAP': return Math.max(1, dayMs / duration)
    case 'BULLISH_ENGULFING': case 'BEARISH_ENGULFING': case 'INSIDE_BAR': case 'PSAR': return 2
    case 'MACD': return Math.max(fast, slow)
    case 'MACD_SIGNAL': case 'MACD_HISTOGRAM': return Math.max(fast, slow) + signal - 1
    case 'ICHIMOKU_TENKAN': return conversion
    case 'ICHIMOKU_KIJUN': return base
    case 'ICHIMOKU_SENKOU_A': return Math.max(conversion, base) + displacement
    case 'ICHIMOKU_SENKOU_B': return spanB + displacement
    case 'ADX': return 2 * Math.max(2, period)
    case 'PLUS_DI': case 'MINUS_DI': return Math.max(2, period) + 1
    case 'RSI': case 'CHANGE_PCT': case 'DONCHIAN_HIGH': case 'DONCHIAN_LOW': case 'DONCHIAN_MIDDLE':
    case 'MFI': case 'CHOPPINESS': case 'AROON_UP': case 'AROON_DOWN': return period + 1
    case 'HMA': return Math.max(2, period) + Math.floor(Math.sqrt(Math.max(2, period))) - 1
    case 'DEMA': return 2 * period - 1
    case 'TEMA': return 3 * period - 2
    case 'STOCHASTIC_K': return Math.max(2, period) + smoothK - 1
    case 'STOCHASTIC_D': return Math.max(2, period) + smoothK + smoothD - 2
    case 'STOCH_RSI_K': return period + stochPeriod + smoothK - 1
    case 'STOCH_RSI_D': return period + stochPeriod + smoothK + smoothD - 2
    case 'BOLLINGER_WIDTH_PERCENTILE': case 'ATR_PERCENTILE': return period + lookback
    case 'RSI_DIVERGENCE': return period + lookback + 2 * pivotStrength + 1
    default: return needsTwo.test(type) ? Math.max(2, period) : period
  }
}

function sourcePrice(bar: OHLCV, source: Indicator['source']): number {
  if (source === 'hl2') return (bar.high + bar.low) / 2
  if (source === 'hlc3') return (bar.high + bar.low + bar.close) / 3
  if (source === 'ohlc4') return (bar.open + bar.high + bar.low + bar.close) / 4
  return bar[source ?? 'close']
}

export function defaultSource(type: IndicatorType): NonNullable<Indicator['source']> {
  return type === 'HIGHEST' ? 'high' : type === 'LOWEST' ? 'low' : 'close'
}

/** Indicators calculated from the chosen price source. The others always use the candle's own high, low, close and volume. */
export const usesSource = (type: IndicatorType) =>
  /^(?:PRICE|SMA|EMA|WMA|HMA|DEMA|TEMA|RSI|MACD.*|BOLLINGER_.*|KELTNER_.*|STOCH_RSI_.|ZSCORE|SLOPE|CHANGE_PCT|HIGHEST|LOWEST)$/.test(type)

function calculate({ type, source }: Indicator, settings: Settings, data: OHLCV[]): number[] {
  const { period, multiplier, fast, slow, signal, conversion, base, spanB, displacement, smoothK, smoothD, stochPeriod, lookback, step, max } = settings
  const values = data.map(bar => sourcePrice(bar, source ?? defaultSource(type)))
  const highs = data.map(bar => bar.high)
  const lows = data.map(bar => bar.low)
  const closes = data.map(bar => bar.close)
  const volumes = data.map(bar => bar.volume)
  const atr = () => calculateATR(highs, lows, closes, period)
  const midpoint = (length: number) => {
    const bottom = rollingExtreme(lows, length, -1)
    return rollingExtreme(highs, length, 1).map((top, i) => (top + bottom[i]) / 2)
  }
  const shifted = (series: number[], bars: number) => series.map((_, i) => i < bars ? NaN : series[i - bars])

  switch (type) {
    case 'PRICE': return values
    case 'VOLUME': return volumes
    case 'SMA': return calculateSMA(values, period)
    case 'EMA': case 'KELTNER_MIDDLE': return calculateEMA(values, period)
    case 'WMA': return calculateWMA(values, period)
    case 'HMA': return calculateHMA(values, period)
    case 'DEMA': return calculateDEMA(values, period)
    case 'TEMA': return calculateTEMA(values, period)
    case 'RSI': return calculateRSI(values, period)
    case 'ATR': return atr()
    case 'ATR_PERCENT': return atr().map((range, i) => range / closes[i] * 100)
    case 'ATR_PERCENTILE': return percentileRank(atr().map((range, i) => i < period - 1 ? NaN : range / closes[i]), lookback)
    case 'VOLUME_SMA': return calculateSMA(volumes, period)
    case 'BOLLINGER_UPPER': return calculateBollingerBands(values, period, multiplier).upper
    case 'BOLLINGER_LOWER': return calculateBollingerBands(values, period, multiplier).lower
    case 'BOLLINGER_MIDDLE': return calculateBollingerBands(values, period, multiplier).middle
    case 'BOLLINGER_WIDTH': return calculateBollingerBands(values, period, multiplier).width.map(width => width * 100)
    case 'BOLLINGER_WIDTH_PERCENTILE': return percentileRank(calculateBollingerBands(values, period, multiplier).width, lookback)
    case 'BOLLINGER_PERCENT_B': {
      const { upper, lower } = calculateBollingerBands(values, period, multiplier)
      return values.map((value, i) => upper[i] === lower[i] ? 0.5 : (value - lower[i]) / (upper[i] - lower[i]))
    }
    case 'MACD': return calculateMACD(values, fast, slow, signal).macdLine
    case 'MACD_SIGNAL': return calculateMACD(values, fast, slow, signal).signalLine
    case 'MACD_HISTOGRAM': return calculateMACD(values, fast, slow, signal).histogram
    case 'VWAP': case 'SESSION_VWAP': return calculateSessionVWAP(data)
    case 'SUPERTREND': return calculateSupertrend(highs, lows, closes, period, multiplier)
    case 'STOCHASTIC_K': return calculateStochastic(highs, lows, closes, period, smoothK, smoothD).k
    case 'STOCHASTIC_D': return calculateStochastic(highs, lows, closes, period, smoothK, smoothD).d
    case 'STOCH_RSI_K': case 'STOCH_RSI_D': {
      const rsi = calculateRSI(values, period)
      const { k, d } = calculateStochastic(rsi, rsi, rsi, stochPeriod, smoothK, smoothD)
      return type === 'STOCH_RSI_K' ? k : d
    }
    case 'ADX': return calculateDirectional(highs, lows, closes, period).adx
    case 'PLUS_DI': return calculateDirectional(highs, lows, closes, period).plus
    case 'MINUS_DI': return calculateDirectional(highs, lows, closes, period).minus
    case 'CCI': return calculateCCI(highs, lows, closes, period)
    case 'OBV': return calculateOBV(closes, volumes)
    case 'WILLIAMS_R': return calculateWilliamsR(highs, lows, closes, period)
    case 'MFI': return calculateMFI(highs, lows, closes, volumes, period)
    case 'CMF': return calculateCMF(highs, lows, closes, volumes, period)
    case 'CHOPPINESS': return calculateChoppiness(highs, lows, closes, period)
    case 'AROON_UP': return calculateAroon(highs, period, 1)
    case 'AROON_DOWN': return calculateAroon(lows, period, -1)
    case 'ZSCORE': return calculateZScore(values, period)
    case 'SLOPE': return calculateSlope(values, period)
    case 'CHANGE_PCT': return values.map((value, i) => (value / values[i - period] - 1) * 100)
    case 'HIGHEST': return rollingExtreme(values, period, 1)
    case 'LOWEST': return rollingExtreme(values, period, -1)
    // Donchian levels cover the candles before the current one, so a close can break them.
    case 'DONCHIAN_HIGH': return shifted(rollingExtreme(highs, period, 1), 1)
    case 'DONCHIAN_LOW': return shifted(rollingExtreme(lows, period, -1), 1)
    case 'DONCHIAN_MIDDLE': return shifted(midpoint(period), 1)
    case 'KELTNER_UPPER': case 'KELTNER_LOWER': {
      const ranges = atr()
      const direction = type === 'KELTNER_UPPER' ? 1 : -1
      return calculateEMA(values, period).map((middle, i) => middle + direction * multiplier * ranges[i])
    }
    case 'CHANDELIER_LONG': case 'CHANDELIER_SHORT': {
      const ranges = atr()
      const direction = type === 'CHANDELIER_LONG' ? 1 : -1
      return rollingExtreme(direction === 1 ? highs : lows, period, direction).map((extreme, i) => extreme - direction * multiplier * ranges[i])
    }
    case 'ICHIMOKU_TENKAN': return midpoint(conversion)
    case 'ICHIMOKU_KIJUN': return midpoint(base)
    case 'ICHIMOKU_SENKOU_A': {
      const kijun = midpoint(base)
      return shifted(midpoint(conversion).map((tenkan, i) => (tenkan + kijun[i]) / 2), displacement)
    }
    case 'ICHIMOKU_SENKOU_B': return shifted(midpoint(spanB), displacement)
    case 'PSAR': return calculatePSAR(highs, lows, step, max)
    case 'RSI_DIVERGENCE': return calculateRSIDivergence(highs, lows, closes, period, lookback)
    case 'BULLISH_ENGULFING': case 'BEARISH_ENGULFING': case 'HAMMER': case 'SHOOTING_STAR': case 'INSIDE_BAR': return candlePattern(type, data)
    default: return []
  }
}

/** The indicator on every candle, NaN until warm, without its offset or factor. */
export function seriesFor(indicator: Indicator, data: OHLCV[]): number[] {
  const settings = indicatorSettings(indicator)
  if (parameterError(indicator)) return []
  // VWAP already returns NaN until it has seen a day start, which can come sooner than a full day of candles.
  const warmup = indicator.type.endsWith('VWAP') ? 1 : indicatorWarmup(indicator.type, settings, dayMs)
  return calculate(indicator, settings, data).map((value, i) => i < warmup - 1 ? NaN : value)
}
