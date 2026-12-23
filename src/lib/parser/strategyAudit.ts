import { candleIndicators, createStrategyEvaluator, strategyLookbackByTimeframe } from '@/lib/backtester/engine'
import { simulationRiskError } from '@/lib/backtester/execution'
import { intervalMs } from '@/lib/paper/market'
import { getBinanceStrategyCandles, isSpotSymbol } from '@/lib/prices/binanceSpot'
import { StrategyDSLSchema, type Condition, type Indicator, type StrategyDSL } from '@/lib/types/strategy'
import type { StrategyConstraints } from './plainEnglish'

const periodKeys = new Set(['period', 'fast', 'slow', 'signal', 'conversion', 'base', 'smoothK', 'smoothD'])

function indicatorError(operand: Indicator, entry: boolean): string | undefined {
  if (!candleIndicators.has(operand.type)) return `How should the ${operand.type} rule be evaluated using candles?`
  if (entry && operand.type === 'TIME_SINCE_ENTRY') return 'Use elapsed time since entry as an exit. What candle rule should open the position?'
  if (operand.offset !== undefined && (!Number.isInteger(operand.offset) || operand.offset < 0 || operand.offset > 100)) {
    return 'Use an indicator offset between 0 and 100 candles.'
  }
  let allowedParameters = ['factor', 'period']
  if (operand.type.startsWith('MACD')) allowedParameters = ['factor', 'fast', 'slow', 'signal']
  else if (operand.type.startsWith('ICHIMOKU')) allowedParameters = ['factor', 'conversion', 'base']
  else if (operand.type.startsWith('STOCHASTIC')) allowedParameters = ['factor', 'period', 'smoothK', 'smoothD']
  else if (/^(?:BOLLINGER_|KELTNER_|SUPERTREND)/.test(operand.type)) allowedParameters = ['factor', 'period', 'multiplier']
  else if (/^(?:PRICE|VOLUME|VWAP|OBV|TIME_SINCE_(?:ENTRY|LAST_TRADE))$/.test(operand.type)) allowedParameters = ['factor']
  for (const [key, value] of Object.entries(operand.parameters ?? {})) {
    if (!allowedParameters.includes(key) || (key === 'factor' && operand.type.startsWith('TIME_SINCE_'))) return `${operand.type} does not support the ${key} parameter. What rule should use it?`
    if (periodKeys.has(key) && (!Number.isInteger(value) || value < 1 || value > 500)) return 'Use integer indicator lookbacks from 1 to 500 candles.'
    if (value <= 0) return 'What positive multiplier should the indicator use?'
  }
  if (operand.type.startsWith('MACD') && (operand.parameters?.fast ?? 12) >= (operand.parameters?.slow ?? 26)) {
    return 'The MACD fast period must be shorter than its slow period. What periods should it use?'
  }
  if (operand.type.startsWith('TIME_SINCE_') && (operand.timeframe || operand.source || operand.offset)) {
    return `${operand.type} uses elapsed seconds. Which candle indicator should use the extra settings?`
  }
}

function operandKey(indicator: Indicator, strategy: StrategyDSL): string {
  return JSON.stringify([
    indicator.type, indicator.timeframe ?? strategy.timeframe ?? '15m',
    indicator.source ?? 'close', indicator.offset ?? 0, Object.entries(indicator.parameters ?? {}).sort(),
  ])
}

function ruleError(conditions: Condition[], strategy: StrategyDSL, entry: boolean): string | undefined {
  const bounds = new Map<string, { lower: number; upper: number; strictLower: boolean; strictUpper: boolean }>()
  const overrideGrouping = entry && strategy.logicGates?.some(gate => gate.operator !== 'ALL_TRUE')
  for (const condition of conditions) {
    const operands = typeof condition.right === 'object' ? [condition.left, condition.right] : [condition.left]
    for (const operand of operands) {
      const error = indicatorError(operand, entry)
      if (error) return error
    }
    const key = operandKey(condition.left, strategy)
    if (typeof condition.right === 'object' && operandKey(condition.right, strategy) === key) {
      return `What different value or indicator should ${condition.left.type} be compared with?`
    }
    if (typeof condition.right === 'object' && condition.left.type.startsWith('VOLUME') !== condition.right.type.startsWith('VOLUME')) {
      return 'Use a volume threshold or volume average for the volume comparison. Which one should it use?'
    }
    if (typeof condition.right === 'string' && (!condition.right.trim() || !Number.isFinite(Number(condition.right)))) {
      return 'What numeric value should the indicator be compared with?'
    }
    const threshold = typeof condition.right === 'object' ? undefined : Number(condition.right)
    if (threshold !== undefined) {
      if (['RSI', 'ADX', 'STOCHASTIC_K', 'STOCHASTIC_D'].includes(condition.left.type) &&
          (threshold < 0 || threshold > 100)) {
        return `What ${condition.left.type} threshold between 0 and 100 should the strategy use?`
      }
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

export function auditCompiledStrategy(strategy: StrategyDSL): string | undefined {
  if (!StrategyDSLSchema.safeParse(strategy).success) return 'The compiled strategy is incomplete. Specify the market, entry, size and exit.'
  const { entryConditions, exitConditions = [], instruments, action, riskParameters: risk } = strategy
  if (instruments.length !== 1 || !instruments[0].symbol.trim() || entryConditions.length === 0) return 'Specify one market and at least one entry rule.'
  if (!strategy.timeframe) return 'Which timeframe should the strategy evaluate?'
  const orderType = action.orderType ?? 'MARKET'
  if (!['BUY', 'SELL'].includes(action.type) || !['MARKET', 'LIMIT'].includes(orderType)) return 'Which market or resting limit order should open the position?'
  if (orderType === 'LIMIT' && (action.limitPriceOffsetPct === undefined || action.limitPriceOffsetPct < 0 ||
      (action.type === 'BUY' && action.limitPriceOffsetPct >= 100))) return 'What attainable percentage offset from the signal close should the limit order use?'
  if (entryConditions.length > 80 || exitConditions.length > 80) return 'Use up to 80 clauses per entry or exit after Boolean grouping.'
  if (!exitConditions.length && !risk.stopLossPercentage && !risk.takeProfitPercentage && !risk.trailingStopPercentage && !risk.takeProfitLadder?.length) {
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
      (action.quantityType === 'VOLATILITY_RISK_PCT' && (quantity > 100 || !risk.stopLossPercentage))) {
    return 'Specify a positive position size and a stop loss for percentage-risk sizing.'
  }
  if (risk.kellyFraction !== undefined || (orderType === 'MARKET' && action.limitPriceOffsetPct !== undefined)) return 'Use a fixed amount or percentage sizing and specify an offset only for limit entries.'
  const riskError = simulationRiskError(strategy)
  if (riskError) return riskError
  const tiers = risk.takeProfitLadder ?? []
  if (tiers.length && !exitConditions.length && !risk.stopLossPercentage && !risk.trailingStopPercentage && !risk.breakEvenTriggerPct &&
      !tiers.some(tier => tier.moveToBreakEven || tier.trailingStopPct) && tiers.reduce((sum, tier) => sum + tier.allocationPercentage, 0) < 100 - 1e-9) {
    return 'What closes the remaining position after the final partial take-profit target?'
  }
  if (strategy.filters?.some(filter => filter.daysOfWeek?.some(day => !Number.isInteger(day) || day < 1 || day > 7) ||
      (filter.minVolatilityATR ?? 0) < 0 || (filter.maxVolatilityATR ?? Infinity) < (filter.minVolatilityATR ?? 0) ||
      (filter.volumeFilterMinSMA ?? 1) <= 0)) return 'Which valid trading days, ATR bounds or volume multiple should the filter use?'
  if (strategy.logicGates && (strategy.logicGates.length > 1 || strategy.logicGates.some(gate => gate.operator === 'WEIGHTED_SCORE' &&
      (!Number.isInteger(gate.threshold) || gate.threshold! < 1 || gate.threshold! > entryConditions.length)))) {
    return 'Use one entry gate with a reachable whole-number score threshold, or explicit AND and OR rules.'
  }
  return ruleError(entryConditions, strategy, true) ?? ruleError(exitConditions, strategy, false)
}

export function preservesStrategyConstraints(strategy: StrategyDSL, expected?: StrategyConstraints): boolean {
  const matches = (actual: unknown, required: unknown): boolean => {
    if (required === undefined) return true
    if (!required || typeof required !== 'object') return actual === required
    if (!actual || typeof actual !== 'object') return false
    if (Array.isArray(required) && (!Array.isArray(actual) || required.length !== actual.length)) return false
    return Object.entries(required).every(([key, value]) => matches((actual as Record<string, unknown>)[key], value))
  }
  const rule = ({ left, comparator, right, logicalOperator }: Condition) => ({ left, comparator, right, logicalOperator: logicalOperator ?? 'AND' })
  return matches({
    ...strategy,
    action: { orderType: 'MARKET', leverage: strategy.riskParameters.leverage ?? 1, ...strategy.action },
    entryConditions: strategy.entryConditions.map(rule),
    exitConditions: strategy.exitConditions?.map(rule),
  }, { ...expected, entryConditions: expected?.entryConditions?.map(rule), exitConditions: expected?.exitConditions?.map(rule) })
}

export function designRequirementError(text: string, strategy: StrategyDSL): string | undefined {
  const indicators = strategy.entryConditions.flatMap(rule => typeof rule.right === 'object' ? [rule.left, rule.right] : [rule.left])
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
  if (strategy.entryConditions.some(condition => condition.left.type === 'TIME_SINCE_LAST_TRADE' ||
      (typeof condition.right === 'object' && condition.right.type === 'TIME_SINCE_LAST_TRADE'))) {
    return 'Rule checks passed. The entry depends on trade history and is evaluated during a backtest or paper run.'
  }
  try {
    const lookbacks = strategyLookbackByTimeframe({ ...strategy, exitConditions: [] })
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
    let matches = 0
    for (let index = start; index < history.length; index++) {
      if (evaluate.entry(index)) matches++
    }
    const lastClose = new Date(history[history.length - 1].timestamp + intervalMs[base]).toISOString()
    return `Entry signal matched ${matches} of ${history.length - start} observed, closed Binance Spot candles through ${lastClose}.`
  } catch {
    return 'Rule checks passed. Binance Spot candle verification is currently unavailable.'
  }
}
