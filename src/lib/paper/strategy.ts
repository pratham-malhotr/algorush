import { candleIndicators, strategyLookbackByTimeframe } from '@/lib/backtester/engine'
import { calculatePositionSize, simulationRiskError } from '@/lib/backtester/execution'
import { StrategyDSLSchema, type StrategyDSL } from '@/lib/types/strategy'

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
  const conditions = [...strategy.entryConditions, ...(strategy.exitConditions ?? [])]
  for (const condition of conditions) {
    const indicators = typeof condition.right === 'object' ? [condition.left, condition.right] : [condition.left]
    const invalid = indicators.some(indicator => !candleIndicators.has(indicator.type) ||
      (indicator.offset !== undefined && (!Number.isInteger(indicator.offset) || indicator.offset < 0 || indicator.offset > 100)) ||
      Object.entries(indicator.parameters ?? {}).some(([key, value]) =>
        ['period', 'fast', 'slow', 'signal', 'conversion', 'base', 'smoothK', 'smoothD'].includes(key) &&
        (!Number.isInteger(value) || value < 1 || value > 500)))
    if (invalid || (typeof condition.right === 'string' && (!condition.right.trim() || !Number.isFinite(Number(condition.right))))) {
      return 'The demo requires candle-based indicators, valid lookback periods and numeric thresholds.'
    }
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
  if (scoreGates.some(({ threshold = 2 }) => !Number.isInteger(threshold) || threshold < 1 || threshold > strategy.entryConditions.length)) {
    return 'Set the score threshold between 1 and the number of entry rules.'
  }
  const { quantityValue = 10, quantityType = 'PERCENT_OF_ACCOUNT', leverage = risk.leverage ?? 1 } = strategy.action
  if (quantityValue <= 0 || leverage < 1 || leverage > 125 ||
      (quantityType === 'PERCENT_OF_ACCOUNT' && quantityValue > 100) ||
      quantityType === 'KELLY_CRITERION' ||
      (quantityType === 'VOLATILITY_RISK_PCT' && (quantityValue > 100 || !risk.stopLossPercentage))) {
    return 'Use positive position sizing, up to 100% of equity, and a stop loss for risk-based sizing.'
  }
  return simulationRiskError(strategy)
}

export function paperPositionSize(strategy: StrategyDSL, cash: number, equity: number, price: number) {
  const leverage = strategy.action.leverage ?? strategy.riskParameters.leverage ?? 1
  return calculatePositionSize(strategy, cash, equity, price, leverage)
}
