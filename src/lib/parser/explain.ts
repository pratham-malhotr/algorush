import type { Condition, Indicator, StrategyDSL } from '@/lib/types/strategy'
import { toGroups } from './rules'

const names: Partial<Record<Indicator['type'], string>> = {
  MACD: 'the MACD line', MACD_SIGNAL: 'the MACD signal line', MACD_HISTOGRAM: 'the MACD histogram', VWAP: 'VWAP', SESSION_VWAP: 'the session VWAP', VOLUME: 'volume',
  STOCHASTIC_K: 'Stochastic %K', STOCHASTIC_D: 'Stochastic %D', STOCH_RSI_K: 'Stochastic RSI %K', STOCH_RSI_D: 'Stochastic RSI %D',
  PLUS_DI: '+DI', MINUS_DI: '-DI', OBV: 'on-balance volume', PSAR: 'the parabolic SAR',
  ICHIMOKU_TENKAN: 'the Tenkan line', ICHIMOKU_KIJUN: 'the Kijun line', ICHIMOKU_SENKOU_A: 'the cloud’s Senkou A line', ICHIMOKU_SENKOU_B: 'the cloud’s Senkou B line',
  CHANDELIER_LONG: 'the long chandelier stop line', CHANDELIER_SHORT: 'the short chandelier stop line',
}
const withPeriod: Partial<Record<Indicator['type'], (period: number) => string>> = {
  DONCHIAN_HIGH: period => `the high of the previous ${period} candles`, DONCHIAN_LOW: period => `the low of the previous ${period} candles`,
  DONCHIAN_MIDDLE: period => `the middle of the ${period}-candle range`, HIGHEST: period => `the ${period}-candle high`, LOWEST: period => `the ${period}-candle low`,
  VOLUME_SMA: period => `the ${period}-candle average volume`, CHANGE_PCT: period => `the percentage change over ${period} candle${period === 1 ? '' : 's'}`,
}

function operandText(operand: Indicator, base?: string): string {
  const { type, parameters = {}, timeframe, offset, source } = operand
  const { period, factor, multiplier } = parameters
  let text = names[type] ?? (period !== undefined ? withPeriod[type]?.(period) : undefined)
  if (!text && type === 'PRICE') text = { open: 'the open', high: 'the candle high', low: 'the candle low' }[source as 'open'] ?? 'the closing price'
  if (!text && /^(?:BOLLINGER|KELTNER)_(?:UPPER|LOWER|MIDDLE)$/.test(type)) {
    const [band, edge] = type.split('_')
    text = `the ${edge.toLowerCase()} ${band === 'BOLLINGER' ? 'Bollinger Band' : 'Keltner Channel'} (${period ?? 20}${multiplier ? `, ${multiplier}` : ''})`
  }
  if (!text) {
    const label = type.replaceAll('_', ' ').replace(/^([SEWH]MA|DEMA|TEMA)$/, '$1')
    text = /^(?:[SEWH]MA|DEMA|TEMA)$/.test(type) ? `the ${period ?? 14}-period ${label}` : `${label}${period ? `(${period}${multiplier ? `, ${multiplier}` : ''})` : ''}`
  }
  if (factor !== undefined) text = `${factor} times ${text}`
  if (timeframe && timeframe !== base) text += ` on ${timeframe}`
  if (offset) text += offset === 1 ? ' one candle earlier' : ` ${offset} candles earlier`
  return text
}

const verbs: Record<Condition['comparator'], string> = {
  GREATER_THAN: 'is above', LESS_THAN: 'is below', EQUAL: 'equals', GREATER_THAN_OR_EQUAL: 'is at or above', LESS_THAN_OR_EQUAL: 'is at or below',
  CROSSES_ABOVE: 'crosses above', CROSSES_BELOW: 'crosses below',
}

export function ruleText(rule: Condition, base?: string): string {
  const { left, right, comparator } = rule
  if (left.type.startsWith('TIME_SINCE_')) {
    const seconds = Number(right)
    const [amount, unit] = seconds % 86_400 === 0 ? [seconds / 86_400, 'day'] : seconds % 3_600 === 0 ? [seconds / 3_600, 'hour'] : seconds % 60 === 0 ? [seconds / 60, 'minute'] : [seconds, 'second']
    return `${amount} ${unit}${amount === 1 ? '' : 's'} have passed since ${left.type === 'TIME_SINCE_ENTRY' ? 'the entry' : 'the last trade'}`
  }
  const on = left.timeframe && left.timeframe !== base ? ` on ${left.timeframe}` : ''
  if (left.type === 'RSI_DIVERGENCE' && Math.abs(Number(right)) === 1) return `a ${Number(right) === 1 ? 'bullish' : 'bearish'} RSI divergence is confirmed${on}`
  if (/^(?:BULLISH_ENGULFING|BEARISH_ENGULFING|HAMMER|SHOOTING_STAR|INSIDE_BAR)$/.test(left.type) && Number(right) === 1) return `${/^I/.test(left.type) ? 'an' : 'a'} ${left.type.toLowerCase().replaceAll('_', ' ')} candle closes${on}`
  return `${operandText(left, base)} ${verbs[comparator]} ${typeof right === 'object' ? operandText(right, base) : right}`
}

function joined(rules: Condition[], base?: string, threshold?: number): string {
  if (threshold !== undefined) {
    const scored = rules.filter(rule => !rule.required).map(rule => ruleText(rule, base))
    const required = rules.filter(rule => rule.required).map(rule => ruleText(rule, base))
    return `${required.length ? `${required.join(' and ')}, and ` : ''}at least ${threshold} of these ${scored.length} hold: ${scored.join('; ')}`
  }
  const groups = toGroups(rules).map(group => group.map(rule => ruleText(rule, base)).join(' and '))
  return groups.length > 1 ? groups.map(group => `(${group})`).join(' or ') : groups[0]
}

/** Describes what the compiled rules do, in the order a trade happens. */
export function describeStrategy(strategy: StrategyDSL): string {
  const { timeframe, riskParameters: risk, action, oppositeSide } = strategy
  const threshold = strategy.logicGates?.find(gate => gate.operator === 'WEIGHTED_SCORE')?.threshold
  const long = action.type !== 'SELL'
  const enter = (rules: Condition[], buys: boolean) => `${buys ? 'It buys' : 'It opens a short'} when ${joined(rules, timeframe, threshold)}.`
  const leave = (rules: Condition[] | undefined, buys?: boolean) => rules?.length ? `It closes${buys === undefined ? '' : buys ? ' longs' : ' shorts'} when ${joined(rules, timeframe)}.` : ''
  const lines = [
    `This strategy trades ${strategy.instruments[0].symbol} on ${timeframe} candles.`,
    enter(strategy.entryConditions, long), leave(strategy.exitConditions, oppositeSide ? long : undefined),
    ...(oppositeSide ? [enter(oppositeSide.entryConditions, !long), leave(oppositeSide.exitConditions, !long), 'A signal for the other side closes the open position and reverses it.'] : []),
  ]
  const stop = risk.stopLossAtrMultiple ? `${risk.stopLossAtrMultiple} ATR` : risk.stopLossPercentage ? `${risk.stopLossPercentage}%` : undefined
  if (stop) lines.push(`The stop sits ${stop} from the entry.`)
  const target = risk.takeProfitAtrMultiple ? `${risk.takeProfitAtrMultiple} ATR` : risk.takeProfitRMultiple ? `${risk.takeProfitRMultiple} times the stop distance` : risk.takeProfitPercentage ? `${risk.takeProfitPercentage}%` : undefined
  if (target && !risk.takeProfitLadder?.length) lines.push(`The target is ${target} away.`)
  if (risk.takeProfitLadder?.length) lines.push(`It scales out: ${risk.takeProfitLadder.map(tier => `${tier.allocationPercentage}% at +${tier.targetPercentage}%${tier.moveToBreakEven ? ' (then the stop moves to break even)' : ''}`).join(', ')}.`)
  const trail = risk.trailingStopAtrMultiple ? `${risk.trailingStopAtrMultiple} ATR` : risk.trailingStopPercentage ? `${risk.trailingStopPercentage}%` : undefined
  if (trail) lines.push(`A trailing stop follows the best price by ${trail}.`)
  const size = action.quantityValue
  if (action.quantityType === 'VOLATILITY_RISK_PCT') lines.push(`Position size is set so that a stopped trade loses about ${size}% of equity before fees and slippage.`)
  else if (action.quantityType === 'PERCENT_OF_ACCOUNT') lines.push(`Each trade uses ${size}% of equity.`)
  else if (action.quantityType === 'SHARES') lines.push(`Each trade uses ${size} units.`)
  else lines.push(`Each trade uses $${size}.`)
  if ((action.leverage ?? 1) > 1) lines.push(`Leverage is ${action.leverage}x.`)
  return lines.filter(Boolean).join(' ')
}
