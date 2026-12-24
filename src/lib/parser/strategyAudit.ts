import { candleIndicators, createStrategyEvaluator, strategyLookbackByTimeframe } from '@/lib/backtester/engine'
import { hasStopLoss, simulationRiskError } from '@/lib/backtester/execution'
import { defaultSource, indicatorParameters, indicatorSettings, parameterError, usesSource } from '@/lib/backtester/indicators'
import { intervalMs, strategyConditions } from '@/lib/paper/market'
import { getBinanceStrategyCandles, isSpotSymbol } from '@/lib/prices/binanceSpot'
import { StrategyDSLSchema, type Condition, type Indicator, type IndicatorType, type StrategyDSL, type Timeframe } from '@/lib/types/strategy'
import type { StrategyConstraints } from './plainEnglish'

const patterns = ['BULLISH_ENGULFING', 'BEARISH_ENGULFING', 'HAMMER', 'SHOOTING_STAR', 'INSIDE_BAR']

/** Indicators with a fixed scale, and its limits. */
const scales = new Map<IndicatorType, [number, number]>([
  ...(['RSI', 'ADX', 'STOCHASTIC_K', 'STOCHASTIC_D', 'STOCH_RSI_K', 'STOCH_RSI_D', 'PLUS_DI', 'MINUS_DI', 'MFI', 'CHOPPINESS',
    'AROON_UP', 'AROON_DOWN', 'BOLLINGER_WIDTH_PERCENTILE', 'ATR_PERCENTILE'] as const).map(type => [type, [0, 100]] as [IndicatorType, [number, number]]),
  ['WILLIAMS_R', [-100, 0]], ['CMF', [-1, 1]], ['RSI_DIVERGENCE', [-1, 1]],
  ...patterns.map(type => [type, [0, 1]] as [IndicatorType, [number, number]]),
])

/** Two indicators can be compared only when they measure the same kind of thing. */
function unitOf(type: IndicatorType): string {
  if (type.startsWith('VOLUME')) return 'volume'
  if (type.startsWith('TIME_SINCE_')) return 'time'
  if (type === 'ATR' || type.startsWith('MACD')) return 'price distance'
  if (['ATR_PERCENT', 'BOLLINGER_WIDTH', 'SLOPE', 'CHANGE_PCT'].includes(type)) return 'percentage'
  if (scales.get(type)?.[1] === 100) return '0 to 100 reading'
  if (scales.has(type) || ['CCI', 'OBV', 'ZSCORE', 'BOLLINGER_PERCENT_B'].includes(type)) return type
  return 'price'
}

const label = (type: IndicatorType) => type.toLowerCase().replaceAll('_', ' ').replace(/\b(rsi|macd|ema|sma|wma|hma|dema|tema|atr|adx|cci|obv|mfi|cmf|vwap|psar|di)\b/g, name => name.toUpperCase())

function comparisonError({ left, right }: Condition): string | undefined {
  if (typeof right !== 'object') return
  const units = [unitOf(left.type), unitOf(right.type)]
  if (units[0] === units[1]) return
  if (units.includes('volume')) return 'Use a volume threshold or volume average for the volume comparison. Which one should it use?'
  // "ATR above 2% of price" is a price distance against a scaled price.
  if (units.includes('price') && units.includes('price distance') && [left, right].some(side => side.parameters?.factor !== undefined)) return
  const names = [label(left.type), label(right.type)]
  const other = units[0] === 'price' ? 1 : 0
  if (units.includes('price') && unitOf([left, right][other].type) !== 'time') {
    return `${names[other]} is not a price, so it cannot be compared with ${names[1 - other]}. What number should ${names[other]} be compared with?`
  }
  return `${names[0]} and ${names[1]} use different scales, so comparing them has no meaning. What number should ${names[0]} be compared with?`
}

/** A close can never be beyond an extreme that already includes the same candle. */
function unreachableExtreme({ left, right, comparator }: Condition, base: Timeframe): string | undefined {
  if (typeof right !== 'object') return
  const [price, extreme, direction] = right.type === 'PRICE' ? [right, left, -1] as const : [left, right, 1] as const
  if (price.type !== 'PRICE' || !['HIGHEST', 'LOWEST'].includes(extreme.type) || (price.timeframe ?? base) !== (extreme.timeframe ?? base)) return
  if ([price, extreme].some(side => (side.parameters?.factor ?? 1) !== 1)) return
  const high = extreme.type === 'HIGHEST'
  const above = comparator === 'GREATER_THAN' || comparator === 'CROSSES_ABOVE' ? 1 : comparator === 'LESS_THAN' || comparator === 'CROSSES_BELOW' ? -1 : 0
  if (above * direction !== (high ? 1 : -1) || (extreme.source ?? defaultSource(extreme.type)) !== (high ? 'high' : 'low')) return
  const age = (price.offset ?? 0) - (extreme.offset ?? 0)
  if (age < 0 || age >= indicatorSettings(extreme).period) return
  return `The ${high ? 'highest high' : 'lowest low'} includes the current candle, so price can never move past it. Should it use the candles before the current one?`
}

function thresholdError({ left, comparator }: Condition, threshold: number): string | undefined {
  const name = label(left.type)
  const factor = left.parameters?.factor ?? 1
  const scale = scales.get(left.type)
  if (left.type.endsWith('VWAP') || unitOf(left.type) === 'price') {
    if (threshold <= 0) return `What price above 0 should ${name} be compared with?`
  }
  if (threshold < 0 && ['ATR', 'ATR_PERCENT', 'BOLLINGER_WIDTH', 'VOLUME', 'VOLUME_SMA'].includes(left.type)) return `${name} is never negative. What threshold should it use?`
  if (left.type === 'OBV') return 'OBV counts from the first loaded candle, so a fixed level has no meaning. Should it be rising or falling compared with an earlier candle?'
  if (left.type === 'BOLLINGER_PERCENT_B' && Math.abs(threshold) > 5 * factor) return 'Bollinger %B is 0 at the lower band and 1 at the upper band. What level on that scale should the strategy use?'
  if (left.type === 'ZSCORE' && Math.abs(threshold) >= factor * Math.sqrt(indicatorSettings(left).period - 1)) {
    return `A z-score over ${indicatorSettings(left).period} candles cannot reach ${threshold}. What smaller threshold, such as 2, should it use?`
  }
  if (!scale) return
  const [low, high] = scale.map(limit => limit * factor)
  const never = (threshold === high && (comparator === 'GREATER_THAN' || comparator === 'CROSSES_ABOVE')) ||
    (threshold === low && (comparator === 'LESS_THAN' || comparator === 'CROSSES_BELOW'))
  if (threshold >= low && threshold <= high && !never) return
  if (patterns.includes(left.type)) return `${name} is 1 when the pattern appears and 0 otherwise. Should the rule require the pattern?`
  if (left.type === 'RSI_DIVERGENCE') return 'RSI divergence is 1 when bullish, -1 when bearish and 0 otherwise. Which one should the rule require?'
  return `What ${left.type} threshold between ${low} and ${high} should the strategy use?${never ? ` It can never go beyond ${threshold}.` : ''}`
}

function indicatorError(operand: Indicator, entry: boolean, base: Timeframe): string | undefined {
  if (!candleIndicators.has(operand.type)) return `How should the ${operand.type} rule be evaluated using candles?`
  if (entry && operand.type === 'TIME_SINCE_ENTRY') return 'Use elapsed time since entry as an exit. What candle rule should open the position?'
  if (operand.offset !== undefined && (!Number.isInteger(operand.offset) || operand.offset < 0 || operand.offset > 100)) {
    return 'Use an indicator offset between 0 and 100 candles.'
  }
  const timer = operand.type.startsWith('TIME_SINCE_')
  const allowed: string[] = timer ? [] : ['factor', ...indicatorParameters(operand.type)]
  const extra = Object.keys(operand.parameters ?? {}).find(key => !allowed.includes(key))
  if (extra) return `${operand.type} does not support the ${extra} parameter. What rule should use it?`
  const invalid = parameterError(operand)
  if (invalid) return invalid
  const channelSource = operand.type === 'DONCHIAN_HIGH' ? 'high' : operand.type === 'DONCHIAN_LOW' ? 'low' : 'close'
  if (!timer && operand.source && !usesSource(operand.type) && operand.source !== 'close' && operand.source !== channelSource) {
    return `${label(operand.type)} always uses the full candle, so it cannot be based on the ${operand.source} alone. Which indicator should use the ${operand.source}?`
  }
  if (operand.type.endsWith('VWAP') && intervalMs[operand.timeframe ?? base] >= intervalMs['1d']) {
    return 'VWAP restarts every day, so it needs candles shorter than one day. Which timeframe should it use?'
  }
  if (operand.type.startsWith('MACD') && (operand.parameters?.fast ?? 12) >= (operand.parameters?.slow ?? 26)) {
    return 'The MACD fast period must be shorter than its slow period. What periods should it use?'
  }
  if (operand.type.startsWith('TIME_SINCE_') && (operand.timeframe || operand.source || operand.offset)) {
    return `${operand.type} uses elapsed seconds. Which candle indicator should use the extra settings?`
  }
}

function operandKey(indicator: Indicator, strategy: StrategyDSL): string {
  const settings = indicatorSettings(indicator)
  return JSON.stringify([
    indicator.type, indicator.timeframe ?? strategy.timeframe ?? '15m',
    usesSource(indicator.type) ? indicator.source ?? defaultSource(indicator.type) : '', indicator.offset ?? 0,
    indicator.parameters?.factor ?? 1, indicatorParameters(indicator.type).map(key => settings[key]),
  ])
}

function ruleError(conditions: Condition[], strategy: StrategyDSL, entry: boolean): string | undefined {
  const base = strategy.timeframe ?? '15m'
  const bounds = new Map<string, { lower: number; upper: number; strictLower: boolean; strictUpper: boolean }>()
  const overrideGrouping = entry && strategy.logicGates?.some(gate => gate.operator !== 'ALL_TRUE')
  for (const condition of conditions) {
    const operands = typeof condition.right === 'object' ? [condition.left, condition.right] : [condition.left]
    for (const operand of operands) {
      const error = indicatorError(operand, entry, base)
      if (error) return error
    }
    const key = operandKey(condition.left, strategy)
    const unscaled = (operand: Indicator) => operandKey({ ...operand, parameters: { ...operand.parameters, factor: 1 } }, strategy)
    if (typeof condition.right === 'object' && operandKey(condition.right, strategy) !== key && unscaled(condition.right) === unscaled(condition.left)) {
      return `A rule compares ${condition.left.type.replaceAll('_', ' ')} with a multiple of itself, so its answer never changes. Which average, level or earlier candle should it be compared with?`
    }
    if (typeof condition.right === 'object' && operandKey(condition.right, strategy) === key) {
      return `What different value or indicator should ${condition.left.type} be compared with?`
    }
    const mismatch = comparisonError(condition) ?? unreachableExtreme(condition, base)
    if (mismatch) return mismatch
    if (typeof condition.right === 'string' && (!condition.right.trim() || !Number.isFinite(Number(condition.right)))) {
      return 'What numeric value should the indicator be compared with?'
    }
    const threshold = typeof condition.right === 'object' ? undefined : Number(condition.right)
    if (threshold !== undefined) {
      const outside = thresholdError(condition, threshold)
      if (outside) return outside
      const range = bounds.get(key) ?? { lower: -Infinity, upper: Infinity, strictLower: false, strictUpper: false }
      const lower = condition.comparator === 'GREATER_THAN' || condition.comparator === 'GREATER_THAN_OR_EQUAL'
      const upper = condition.comparator === 'LESS_THAN' || condition.comparator === 'LESS_THAN_OR_EQUAL'
      const equal = condition.comparator === 'EQUAL'
      if ((lower || equal) && threshold >= range.lower) {
        range.strictLower = condition.comparator === 'GREATER_THAN' || (threshold === range.lower && range.strictLower)
        range.lower = threshold
      }
      if ((upper || equal) && threshold <= range.upper) {
        range.strictUpper = condition.comparator === 'LESS_THAN' || (threshold === range.upper && range.strictUpper)
        range.upper = threshold
      }
      if (range.lower > range.upper || (range.lower === range.upper && (range.strictLower || range.strictUpper))) {
        return `The AND rules for ${condition.left.type} set incompatible thresholds. Which threshold should change?`
      }
      bounds.set(key, range)
    }
    if (overrideGrouping || condition.logicalOperator === 'OR') bounds.clear()
  }
}

function oppositeSideError(strategy: StrategyDSL): string | undefined {
  const { oppositeSide, entryConditions, action } = strategy
  if (!oppositeSide) return
  const side = action.type === 'BUY' ? 'short' : 'long'
  if (!oppositeSide.entryConditions.length) return `What rule should open the ${side} position?`
  if ((action.orderType ?? 'MARKET') !== 'MARKET') return 'Trading both directions needs market orders. Should the strategy use market orders, or trade one direction with limit orders?'
  const rule = ({ left, comparator, right, logicalOperator, required }: Condition, index: number, list: Condition[]) =>
    [operandKey(left, strategy), comparator, typeof right === 'object' ? operandKey(right, strategy) : Number(right),
      index < list.length - 1 && logicalOperator === 'OR', !!required]
  if (JSON.stringify(entryConditions.map(rule)) === JSON.stringify(oppositeSide.entryConditions.map(rule))) {
    return `The long and short entries are the same rule, so they would always cancel out. What different rule should open the ${side} position?`
  }
}

export function auditCompiledStrategy(strategy: StrategyDSL): string | undefined {
  if (!StrategyDSLSchema.safeParse(strategy).success) return 'The compiled strategy is incomplete. Specify the market, entry, size and exit.'
  const { entryConditions, exitConditions = [], oppositeSide, instruments, action, riskParameters: risk } = strategy
  if (instruments.length !== 1 || !instruments[0].symbol.trim() || entryConditions.length === 0) return 'Specify one market and at least one entry rule.'
  if (!strategy.timeframe) return 'Which timeframe should the strategy evaluate?'
  const orderType = action.orderType ?? 'MARKET'
  if (!['BUY', 'SELL'].includes(action.type) || !['MARKET', 'LIMIT'].includes(orderType)) return 'Which market or resting limit order should open the position?'
  if (orderType === 'LIMIT' && (action.limitPriceOffsetPct === undefined || action.limitPriceOffsetPct < 0 ||
      (action.type === 'BUY' && action.limitPriceOffsetPct >= 100))) return 'What attainable percentage offset from the signal close should the limit order use?'
  if ([entryConditions, exitConditions, oppositeSide?.entryConditions, oppositeSide?.exitConditions].some(rules => (rules?.length ?? 0) > 80)) return 'Use up to 80 clauses per entry or exit after Boolean grouping.'
  const sideError = oppositeSideError(strategy)
  if (sideError) return sideError
  // With rules for both directions, a signal for the other side closes the position.
  const closes = !!oppositeSide || exitConditions.length > 0 || hasStopLoss(risk) || !!risk.trailingStopPercentage || !!risk.trailingStopAtrMultiple
  if (!closes && !risk.takeProfitPercentage && !risk.takeProfitAtrMultiple && !risk.takeProfitLadder?.length) {
    return 'What rule or risk limit should close the position?'
  }
  const leverage = action.leverage ?? risk.leverage ?? 1
  if (leverage < 1 || leverage > 125 || (action.leverage !== undefined && risk.leverage !== undefined && action.leverage !== risk.leverage)) {
    return 'What single leverage value from 1x to 125x should the strategy use?'
  }
  if (leverage > 1 && risk.stopLossPercentage !== undefined && risk.stopLossPercentage >= 100 / leverage) {
    return `With ${leverage}x leverage, this stop loss is at or beyond the demo's margin-loss threshold. Which stop loss or leverage should change?`
  }
  const quantity = action.quantityValue
  if (quantity === undefined || quantity <= 0 || action.quantityType === 'KELLY_CRITERION' ||
      (action.quantityType === 'PERCENT_OF_ACCOUNT' && quantity > 100) ||
      (action.quantityType === 'VOLATILITY_RISK_PCT' && (quantity > 100 || !hasStopLoss(risk)))) {
    return 'Specify a positive position size and a stop loss for percentage-risk sizing.'
  }
  if (risk.kellyFraction !== undefined || (orderType === 'MARKET' && action.limitPriceOffsetPct !== undefined)) return 'Use a fixed amount or percentage sizing and specify an offset only for limit entries.'
  const riskError = simulationRiskError(strategy)
  if (riskError) return riskError
  const tiers = risk.takeProfitLadder ?? []
  if (tiers.length && !closes && !risk.breakEvenTriggerPct &&
      !tiers.some(tier => tier.moveToBreakEven || tier.trailingStopPct) && tiers.reduce((sum, tier) => sum + tier.allocationPercentage, 0) < 100 - 1e-9) {
    return 'What closes the remaining position after the final partial take-profit target?'
  }
  if (strategy.filters?.some(filter => filter.daysOfWeek?.some(day => !Number.isInteger(day) || day < 1 || day > 7) ||
      (filter.minVolatilityATR ?? 0) < 0 || (filter.maxVolatilityATR ?? Infinity) < (filter.minVolatilityATR ?? 0) ||
      (filter.volumeFilterMinSMA ?? 1) <= 0)) return 'Which valid trading days, ATR bounds or volume multiple should the filter use?'
  const scored = Math.min(...[entryConditions, oppositeSide?.entryConditions].map(rules => rules?.filter(rule => !rule.required).length ?? Infinity))
  const hasScore = strategy.logicGates?.some(gate => gate.operator === 'WEIGHTED_SCORE')
  if (strategyConditions(strategy).some(rule => rule.required) && !hasScore &&
      (strategy.logicGates?.some(gate => gate.operator === 'ANY_TRUE') || strategyConditions(strategy).some(rule => rule.logicalOperator === 'OR'))) {
    return 'A must-have rule works together with a score, such as 2 of 3 conditions. How many of the other rules must hold?'
  }
  if (strategy.logicGates && (strategy.logicGates.length > 1 || strategy.logicGates.some(gate => gate.operator === 'WEIGHTED_SCORE' &&
      (!Number.isInteger(gate.threshold) || gate.threshold! < 1 || gate.threshold! > scored)))) {
    return 'Use one entry gate with a reachable whole-number score threshold, or explicit AND and OR rules.'
  }
  return ruleError(entryConditions, strategy, true) ?? ruleError(exitConditions, strategy, false) ??
    ruleError(oppositeSide?.entryConditions ?? [], strategy, true) ?? ruleError(oppositeSide?.exitConditions ?? [], strategy, false)
}

export function preservesStrategyConstraints(strategy: StrategyDSL, expected?: StrategyConstraints): boolean {
  const matches = (actual: unknown, required: unknown): boolean => {
    if (required === undefined) return true
    if (!required || typeof required !== 'object') return actual === required
    if (!actual || typeof actual !== 'object') return false
    if (Array.isArray(required) && (!Array.isArray(actual) || required.length !== actual.length)) return false
    return Object.entries(required).every(([key, value]) => matches((actual as Record<string, unknown>)[key], value))
  }
  const rule = ({ left, comparator, right, logicalOperator, required }: Condition) => ({ left, comparator, right, logicalOperator: logicalOperator ?? 'AND', required })
  const rules = (side?: Partial<Pick<StrategyDSL, 'entryConditions' | 'exitConditions'>>) => side && {
    entryConditions: side.entryConditions?.map(rule), exitConditions: side.exitConditions?.map(rule),
  }
  const opposite = (expected as Partial<StrategyDSL> | undefined)?.oppositeSide
  return matches({
    ...strategy,
    action: { orderType: 'MARKET', leverage: strategy.riskParameters.leverage ?? 1, ...strategy.action },
    ...rules(strategy),
    oppositeSide: rules(strategy.oppositeSide),
  }, { ...expected, ...rules(expected), oppositeSide: rules(opposite) })
}

export function designRequirementError(text: string, strategy: StrategyDSL): string | undefined {
  const indicators = [...strategy.entryConditions, ...(strategy.oppositeSide?.entryConditions ?? [])].flatMap(rule => typeof rule.right === 'object' ? [rule.left, rule.right] : [rule.left])
  const trendFrame = text.match(/\b(\d+[mhdw])\s+(?:trend|regime)\s+filter\b/i)?.[1].toLowerCase()
  if (trendFrame && !indicators.some(indicator => (indicator.timeframe ?? strategy.timeframe) === trendFrame)) {
    return `Which entry rule should use the requested ${trendFrame} trend filter?`
  }
  if (/\bvolume confirmation\b/i.test(text) && !indicators.some(indicator => indicator.type.startsWith('VOLUME')) &&
      !strategy.filters?.some(filter => filter.volumeFilterMinSMA !== undefined)) {
    return 'What volume rule should confirm the entry?'
  }
  if (/\btimed exit\b/i.test(text) && !strategy.exitConditions?.some(rule => rule.left.type === 'TIME_SINCE_ENTRY')) {
    return 'How much time after entry should close the position?'
  }
}

export async function checkObservedEntrySignals(strategy: StrategyDSL): Promise<string> {
  const { symbol, assetClass } = strategy.instruments[0]
  const base = strategy.timeframe ?? '15m'
  if (assetClass !== 'CRYPTO' || !isSpotSymbol(symbol)) {
    return 'Rule checks passed. A Binance Spot candle check is unavailable for this market or timeframe combination.'
  }
  const entryOnly = { ...strategy, exitConditions: [], ...(strategy.oppositeSide && { oppositeSide: { ...strategy.oppositeSide, exitConditions: [] } }) }
  if (strategyConditions(entryOnly).some(condition => condition.left.type === 'TIME_SINCE_LAST_TRADE' ||
      (typeof condition.right === 'object' && condition.right.type === 'TIME_SINCE_LAST_TRADE'))) {
    return 'Rule checks passed. The entry depends on trade history and is evaluated during a backtest or paper run.'
  }
  try {
    const lookbacks = strategyLookbackByTimeframe(entryOnly)
    const entries = await Promise.all([...lookbacks].map(async ([tf, warmup]) => {
      const sampleBars = Math.ceil(200 * intervalMs[base] / intervalMs[tf])
      const limit = Math.min(1_650, Math.max(1_000, warmup + sampleBars))
      return [tf, await getBinanceStrategyCandles(symbol, tf, limit)] as const
    }))
    const candles = Object.fromEntries(entries)
    const history = candles[base]
    const evaluate = createStrategyEvaluator(strategy, history, candles)
    const readyAt = Math.max(...entries.map(([tf, bars]) => {
      const firstReady = bars[lookbacks.get(tf)! - 1]
      return firstReady ? firstReady.timestamp + intervalMs[tf] : Infinity
    }))
    const firstReady = history.findIndex((bar, index) => index > 0 && bar.timestamp + intervalMs[base] >= readyAt)
    if (firstReady === -1) return 'Rule checks passed. Binance Spot returned too few overlapping candles to warm up the entry indicators.'
    const start = Math.max(firstReady, history.length - 200)
    let long = 0
    let short = 0
    for (let index = start; index < history.length; index++) {
      const signal = evaluate.signal(index)
      if (signal === 1) long++
      else if (signal === -1) short++
    }
    const lastClose = new Date(history[history.length - 1].timestamp + intervalMs[base]).toISOString()
    const observed = `${history.length - start} observed, closed Binance Spot candles through ${lastClose}.`
    return strategy.oppositeSide
      ? `Long entry signal matched ${long} and short entry signal matched ${short} of ${observed}`
      : `Entry signal matched ${long + short} of ${observed}`
  } catch {
    return 'Rule checks passed. Binance Spot candle verification is currently unavailable.'
  }
}
