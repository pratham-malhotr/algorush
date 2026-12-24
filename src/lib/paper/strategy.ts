import { candleIndicators, strategyLookbackByTimeframe } from '@/lib/backtester/engine'
import { calculatePositionSize, hasStopLoss, simulationRiskError } from '@/lib/backtester/execution'
import { parameterError } from '@/lib/backtester/indicators'
import { strategyConditions } from './market'
import { StrategyDSLSchema, type Condition, type StrategyDSL, type Timeframe } from '@/lib/types/strategy'

function usesVwap(conditions: Condition[], timeframe: Timeframe | undefined): boolean {
  return conditions.some(({ left, right }) => [left, right].some(side =>
    typeof side === 'object' && side.type.endsWith('VWAP') && side.timeframe === timeframe))
}

export function paperStrategyError(strategy: StrategyDSL): string | undefined {
  if (!StrategyDSLSchema.safeParse(strategy).success) return 'Build a valid strategy before starting the demo.'
  if (strategy.instruments.length !== 1 || strategy.instruments[0].assetClass !== 'CRYPTO' ||
      !/^[A-Z0-9]{1,15}\/(?:USDT|USDC|FDUSD)$/.test(strategy.instruments[0].symbol)) {
    return 'The demo requires one Binance Spot pair quoted in USDT, USDC or FDUSD.'
  }
  if (!['BUY', 'SELL'].includes(strategy.action.type) || (strategy.action.orderType ?? 'MARKET') !== 'MARKET') {
    return 'The demo supports market buys and simulated shorts.'
  }
  if (strategy.entryConditions.length === 0) return 'Add an explicit entry rule before starting the demo.'
  if (strategy.oppositeSide && strategy.oppositeSide.entryConditions.length === 0) return 'Add an entry rule for the opposite direction before starting the demo.'
  const conditions = strategyConditions(strategy)
  for (const condition of conditions) {
    const indicators = typeof condition.right === 'object' ? [condition.left, condition.right] : [condition.left]
    const invalid = indicators.some(indicator => !candleIndicators.has(indicator.type) ||
      (indicator.offset !== undefined && (!Number.isInteger(indicator.offset) || indicator.offset < 0 || indicator.offset > 100)) ||
      parameterError(indicator))
    if (invalid || (typeof condition.right === 'string' && (!condition.right.trim() || !Number.isFinite(Number(condition.right))))) {
      return 'The demo requires candle-based indicators, valid lookback periods and numeric thresholds.'
    }
  }
  if ((strategy.timeframe === '1m' && usesVwap(conditions, undefined)) || usesVwap(conditions, '1m')) {
    return 'VWAP restarts each UTC day and needs 1,440 one-minute candles, more than the paper demo can load. Use VWAP on 3m or longer.'
  }
  if ([...strategyLookbackByTimeframe(strategy).values()].some(candles => candles > 1000)) {
    return 'The paper demo can load 1,000 candles per timeframe. Use a shorter lookback or run a historical backtest.'
  }
  const risk = strategy.riskParameters
  const invalidFilters = strategy.filters?.some(filter =>
    filter.daysOfWeek?.some(day => !Number.isInteger(day) || day < 1 || day > 7) ||
    (filter.minVolatilityATR ?? 0) < 0 || (filter.maxVolatilityATR ?? Infinity) <= 0 ||
    (filter.minVolatilityATR ?? 0) > (filter.maxVolatilityATR ?? Infinity) || (filter.volumeFilterMinSMA ?? 1) <= 0)
  if (invalidFilters) return 'Use ISO weekdays (Monday is 1), ordered ATR limits and a positive volume multiplier.'
  const scoreGates = strategy.logicGates?.filter(gate => gate.operator === 'WEIGHTED_SCORE') ?? []
  const scoredRules = Math.min(...[strategy, strategy.oppositeSide].map(side => side?.entryConditions.filter(rule => !rule.required).length ?? Infinity))
  if (scoreGates.some(({ threshold = 2 }) => !Number.isInteger(threshold) || threshold < 1 || threshold > scoredRules)) {
    return 'Set the score threshold between 1 and the number of entry rules that earn points.'
  }
  const { quantityValue = 10, quantityType = 'PERCENT_OF_ACCOUNT', leverage = risk.leverage ?? 1 } = strategy.action
  if (quantityValue <= 0 || leverage < 1 || leverage > 125 ||
      (quantityType === 'PERCENT_OF_ACCOUNT' && quantityValue > 100) ||
      quantityType === 'KELLY_CRITERION' ||
      (quantityType === 'VOLATILITY_RISK_PCT' && (quantityValue > 100 || !hasStopLoss(risk)))) {
    return 'Use positive position sizing, up to 100% of equity, and a stop loss for risk-based sizing.'
  }
  return simulationRiskError(strategy)
}

export function paperPositionSize(strategy: StrategyDSL, cash: number, equity: number, price: number) {
  const leverage = strategy.action.leverage ?? strategy.riskParameters.leverage ?? 1
  return calculatePositionSize(strategy, cash, equity, price, leverage)
}
