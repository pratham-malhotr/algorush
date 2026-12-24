import { ComparatorSchema, IndicatorTypeSchema, PriceSourceSchema, TimeframeSchema } from '@/lib/types/strategy'

/** A draft that arrived but cannot be used as written. Its message is feedback for one repair. */
export class ProviderDraftError extends Error {}

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

const typeAliases: Record<string, string> = {
  BB_UPPER: 'BOLLINGER_UPPER', BB_LOWER: 'BOLLINGER_LOWER', BB_MIDDLE: 'BOLLINGER_MIDDLE', BOLLINGER_BAND_UPPER: 'BOLLINGER_UPPER', BOLLINGER_BAND_LOWER: 'BOLLINGER_LOWER',
  BOLLINGER_BANDS_UPPER: 'BOLLINGER_UPPER', BOLLINGER_BANDS_LOWER: 'BOLLINGER_LOWER', BOLLINGER_BANDS_MIDDLE: 'BOLLINGER_MIDDLE', BBANDS_UPPER: 'BOLLINGER_UPPER', BBANDS_LOWER: 'BOLLINGER_LOWER',
  BB_WIDTH: 'BOLLINGER_WIDTH', BB_PERCENT_B: 'BOLLINGER_PERCENT_B', PERCENT_B: 'BOLLINGER_PERCENT_B',
  KC_UPPER: 'KELTNER_UPPER', KC_LOWER: 'KELTNER_LOWER', KELTNER_CHANNEL_UPPER: 'KELTNER_UPPER', KELTNER_CHANNEL_LOWER: 'KELTNER_LOWER',
  DONCHIAN_UPPER: 'DONCHIAN_HIGH', DONCHIAN_LOWER: 'DONCHIAN_LOW', DONCHIAN_CHANNEL_HIGH: 'DONCHIAN_HIGH', DONCHIAN_CHANNEL_LOW: 'DONCHIAN_LOW',
  MACD_LINE: 'MACD', MACD_HIST: 'MACD_HISTOGRAM', MACD_SIGNAL_LINE: 'MACD_SIGNAL', STOCH_K: 'STOCHASTIC_K', STOCH_D: 'STOCHASTIC_D',
  STOCHRSI_K: 'STOCH_RSI_K', STOCHRSI_D: 'STOCH_RSI_D', DI_PLUS: 'PLUS_DI', DI_MINUS: 'MINUS_DI', PARABOLIC_SAR: 'PSAR', WILLIAMSR: 'WILLIAMS_R',
  TENKAN: 'ICHIMOKU_TENKAN', KIJUN: 'ICHIMOKU_KIJUN', TENKAN_SEN: 'ICHIMOKU_TENKAN', KIJUN_SEN: 'ICHIMOKU_KIJUN', SENKOU_SPAN_A: 'ICHIMOKU_SENKOU_A', SENKOU_SPAN_B: 'ICHIMOKU_SENKOU_B',
  ICHIMOKU_SENKOU_SPAN_A: 'ICHIMOKU_SENKOU_A', ICHIMOKU_SENKOU_SPAN_B: 'ICHIMOKU_SENKOU_B', AVERAGE_VOLUME: 'VOLUME_SMA', SMA_VOLUME: 'VOLUME_SMA', VOLUME_MA: 'VOLUME_SMA',
  ZSCORE_PRICE: 'ZSCORE', Z_SCORE: 'ZSCORE', ROC: 'CHANGE_PCT',
}
const priceFields: Record<string, string> = { CLOSE: 'close', OPEN: 'open', HIGH: 'high', LOW: 'low', HL2: 'hl2', HLC3: 'hlc3', OHLC4: 'ohlc4', CLOSE_PRICE: 'close' }
const comparatorAliases: Record<string, string> = {
  '>': 'GREATER_THAN', '<': 'LESS_THAN', '>=': 'GREATER_THAN_OR_EQUAL', '<=': 'LESS_THAN_OR_EQUAL', '=': 'EQUAL', '==': 'EQUAL', EQUALS: 'EQUAL',
  ABOVE: 'GREATER_THAN', BELOW: 'LESS_THAN', GT: 'GREATER_THAN', LT: 'LESS_THAN', GTE: 'GREATER_THAN_OR_EQUAL', LTE: 'LESS_THAN_OR_EQUAL',
  GREATER_THAN_EQUAL: 'GREATER_THAN_OR_EQUAL', LESS_THAN_EQUAL: 'LESS_THAN_OR_EQUAL', GREATER_OR_EQUAL: 'GREATER_THAN_OR_EQUAL', LESS_OR_EQUAL: 'LESS_THAN_OR_EQUAL', GREATER_THAN_EQUAL_TO: 'GREATER_THAN_OR_EQUAL', LESS_THAN_EQUAL_TO: 'LESS_THAN_OR_EQUAL',
  GREATER_THAN_OR_EQUAL_TO: 'GREATER_THAN_OR_EQUAL', LESS_THAN_OR_EQUAL_TO: 'LESS_THAN_OR_EQUAL',
  CROSS_ABOVE: 'CROSSES_ABOVE', CROSS_BELOW: 'CROSSES_BELOW', CROSSOVER: 'CROSSES_ABOVE', CROSSUNDER: 'CROSSES_BELOW', CROSSES_OVER: 'CROSSES_ABOVE', CROSSES_UNDER: 'CROSSES_BELOW',
}
const parameterAliases: Record<string, string> = {
  length: 'period', window: 'period', lookbackPeriod: 'period', stdDev: 'multiplier', stddev: 'multiplier', std: 'multiplier', mult: 'multiplier',
  fastPeriod: 'fast', slowPeriod: 'slow', signalPeriod: 'signal', conversionPeriod: 'conversion', basePeriod: 'base', spanBPeriod: 'spanB',
}
const quantityAliases: Record<string, string> = {
  PERCENT: 'PERCENT_OF_ACCOUNT', PERCENT_OF_EQUITY: 'PERCENT_OF_ACCOUNT', PERCENTAGE: 'PERCENT_OF_ACCOUNT', EQUITY_PERCENT: 'PERCENT_OF_ACCOUNT',
  USD: 'FIXED_USD', RISK_PERCENT: 'VOLATILITY_RISK_PCT', RISK_PCT: 'VOLATILITY_RISK_PCT', PERCENT_RISK: 'VOLATILITY_RISK_PCT',
}
const token = (value: string) => value.trim().toUpperCase().replace(/[\s-]+/g, '_')
const numeric = (value: unknown) => typeof value === 'string' && /^\s*-?\d+(?:\.\d+)?\s*%?\s*$/.test(value) ? Number(value.replace('%', '')) : value

/** Removes nulls and empty optional containers, which mean "not used". */
function compact(input: Json): Json {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null && value !== undefined))
}

function timeframe(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const frame = value.trim().toLowerCase().replace(/^60m(?:in)?$/, '1h').replace(/^240m(?:in)?$/, '4h').replace(/^(\d+)\s*(?:min(?:ute)?s?)$/, '$1m').replace(/^(\d+)\s*(?:hours?|hr)$/, '$1h').replace(/^(?:daily|1\s*day)$/, '1d').replace(/^(?:weekly|1\s*week)$/, '1w')
  // "1M" is a month on most venues, so it is never read as one minute.
  return TimeframeSchema.safeParse(frame).success && value.trim() !== '1M' ? frame : value
}

function indicator(input: unknown): unknown {
  if (typeof input === 'string') {
    const plain = numeric(input)
    if (typeof plain === 'number') return plain
    const named = token(input).match(/^([A-Z_]+?)(?:[_(]+(\d+)\)?)?$/)
    if (!named) return input
    const type = typeAliases[named[1]] ?? named[1]
    if (priceFields[type] && !named[2]) return { type: 'PRICE', source: priceFields[type] }
    if (/^(?:[SEWH]MA|DEMA|TEMA|RSI|ADX|ATR|CCI|VOLUME_SMA|DONCHIAN_HIGH|DONCHIAN_LOW)$/.test(type) && named[2]) return { type, parameters: { period: Number(named[2]) } }
    return IndicatorTypeSchema.safeParse(type).success && !named[2] && /^(?:PRICE|VOLUME|VWAP|SESSION_VWAP|OBV|MACD|MACD_SIGNAL|MACD_HISTOGRAM)$/.test(type) ? { type } : input
  }
  if (!isObject(input)) return input
  const value = compact(input)
  if (typeof value.type !== 'string') return value
  const type = token(value.type)
  if (/^(?:NUMBER|CONSTANT|VALUE|FIXED|LITERAL)$/.test(type) && typeof numeric(value.value) === 'number' && Object.keys(value).every(key => key === 'type' || key === 'value')) return numeric(value.value)
  value.type = typeAliases[type] ?? type
  if (priceFields[value.type as string]) {
    if (value.source === undefined || token(String(value.source)) === value.type) { value.source = priceFields[value.type as string]; value.type = 'PRICE' }
  }
  if (typeof value.source === 'string') {
    const source = value.source.toLowerCase()
    if (source === 'volume' && value.type === 'SMA') { value.type = 'VOLUME_SMA'; delete value.source } else if (source === 'volume' && /^VOLUME/.test(String(value.type))) delete value.source
    else if (PriceSourceSchema.safeParse(source).success) value.source = source
  }
  if (value.timeframe !== undefined) value.timeframe = timeframe(value.timeframe)
  if (value.offset !== undefined) value.offset = numeric(value.offset)
  const parameters: Json = isObject(value.parameters) ? compact(value.parameters) : {}
  const known = ['period', 'fast', 'slow', 'signal', 'multiplier', 'factor', 'conversion', 'base', 'spanB', 'displacement', 'smoothK', 'smoothD', 'stochPeriod', 'lookback', 'step', 'max', ...Object.keys(parameterAliases)]
  for (const key of known) {
    if (value[key] !== undefined && parameters[key] === undefined) { parameters[key] = value[key]; delete value[key] }
  }
  for (const [key, entry] of Object.entries(parameters)) {
    const name = parameterAliases[key]
    if (name && parameters[name] === undefined) { delete parameters[key]; parameters[name] = numeric(entry) } else parameters[key] = numeric(entry)
  }
  if (Object.keys(parameters).length) value.parameters = parameters
  else delete value.parameters
  if (String(value.type).startsWith('TIME_SINCE_')) { delete value.timeframe; delete value.offset; delete value.source }
  return value
}

function condition(input: unknown): unknown {
  if (!isObject(input)) return input
  const value = compact(input)
  value.left = indicator(value.left)
  value.right = indicator(value.right)
  if (typeof value.comparator === 'string') {
    const comparator = token(value.comparator)
    value.comparator = comparatorAliases[comparator] ?? comparator
  }
  const operator = typeof value.logicalOperator === 'string' ? token(value.logicalOperator) : undefined
  value.logicalOperator = operator ?? 'AND'
  // "10 minutes since entry" written with the operands reversed is still one meaning, but any other swap is not repaired.
  if (typeof value.left === 'number' && isObject(value.right) && ComparatorSchema.safeParse(value.comparator).success) {
    const flipped = { GREATER_THAN: 'LESS_THAN', LESS_THAN: 'GREATER_THAN', GREATER_THAN_OR_EQUAL: 'LESS_THAN_OR_EQUAL', LESS_THAN_OR_EQUAL: 'GREATER_THAN_OR_EQUAL', EQUAL: 'EQUAL' }[value.comparator as string]
    if (flipped) return { ...value, left: value.right, comparator: flipped, right: value.left }
  }
  return value
}

const conditions = (input: unknown) => Array.isArray(input) ? input.map(condition) : input

/**
 * Repairs spelling-level differences in a provider's draft: number strings, letter case, common aliases and nulls.
 * Anything with more than one possible meaning is left as it is, so validation rejects it.
 */
export function salvageStrategy(input: unknown): unknown {
  if (!isObject(input)) return input
  const value = compact(input)
  value.entryConditions = conditions(value.entryConditions)
  value.exitConditions = conditions(value.exitConditions ?? [])
  if (value.timeframe !== undefined) value.timeframe = timeframe(value.timeframe)
  if (Array.isArray(value.instruments)) {
    value.instruments = value.instruments.map(item => {
      const market: Json = typeof item === 'string' ? { symbol: item } : isObject(item) ? compact(item) : {}
      if (typeof market.symbol === 'string') market.symbol = market.symbol.trim().toUpperCase().replace(/^([A-Z0-9]{2,12}?)[-_]?(USDT|USDC|FDUSD)$/, '$1/$2')
      if (typeof market.assetClass === 'string') market.assetClass = token(market.assetClass)
      if (market.assetClass === undefined && /\/(?:USDT|USDC|FDUSD)$/.test(String(market.symbol))) market.assetClass = 'CRYPTO'
      if (market.weight !== undefined) market.weight = numeric(market.weight)
      return market
    })
  }
  if (isObject(value.action)) {
    const action = compact(value.action)
    for (const key of ['type', 'orderType', 'quantityType']) if (typeof action[key] === 'string') action[key] = token(action[key] as string)
    action.type = ({ LONG: 'BUY', SHORT: 'SELL' } as Json)[action.type as string] ?? action.type
    action.quantityType = quantityAliases[action.quantityType as string] ?? action.quantityType
    for (const key of ['quantityValue', 'leverage', 'limitPriceOffsetPct']) if (action[key] !== undefined) action[key] = numeric(action[key])
    if (action.orderType === 'MARKET' && action.limitPriceOffsetPct === 0) delete action.limitPriceOffsetPct
    value.action = compact(action)
  }
  const risk = isObject(value.riskParameters) ? compact(value.riskParameters) : {}
  for (const [key, entry] of Object.entries(risk)) {
    if (key === 'takeProfitLadder') continue
    risk[key] = numeric(entry)
    if (risk[key] === 0) delete risk[key]
  }
  if (Array.isArray(risk.takeProfitLadder)) {
    if (!risk.takeProfitLadder.length) delete risk.takeProfitLadder
    else risk.takeProfitLadder = risk.takeProfitLadder.map(tier => isObject(tier) ? Object.fromEntries(Object.entries(compact(tier)).map(([key, entry]) => [key, numeric(entry)]).filter(([key, entry]) => !(key === 'trailingStopPct' && entry === 0))) : tier)
  }
  // Risk sizing states the same percentage in two places, so one implies the other.
  if (isObject(value.action) && value.action.quantityType === 'VOLATILITY_RISK_PCT' && risk.riskPerTradePct === undefined && typeof value.action.quantityValue === 'number') {
    risk.riskPerTradePct = value.action.quantityValue
  }
  value.riskParameters = risk
  if (isObject(value.oppositeSide)) {
    const opposite = compact(value.oppositeSide)
    if (Array.isArray(opposite.entryConditions) && opposite.entryConditions.length) {
      value.oppositeSide = { ...opposite, entryConditions: conditions(opposite.entryConditions), exitConditions: conditions(opposite.exitConditions ?? []) }
    } else delete value.oppositeSide
  }
  if (Array.isArray(value.logicGates)) {
    const gates = value.logicGates.map((gate, index) => isObject(gate) ? { id: `gate-${index + 1}`, ...compact(gate), ...(gate.operator ? { operator: token(String(gate.operator)) } : {}), ...(gate.threshold != null ? { threshold: numeric(gate.threshold) } : {}) } : gate)
    if (gates.length) value.logicGates = gates
    else delete value.logicGates
  }
  if (Array.isArray(value.filters)) {
    const filters = value.filters.map(filter => isObject(filter) ? Object.fromEntries(Object.entries(compact(filter)).filter(([, entry]) => !(Array.isArray(entry) && !entry.length))) : filter)
      .filter(filter => !isObject(filter) || Object.keys(filter).some(key => key !== 'id'))
    if (filters.length) value.filters = filters
    else delete value.filters
  }
  if (typeof value.name !== 'string' || !value.name) value.name = 'Custom strategy'
  if (typeof value.description !== 'string') value.description = ''
  return value
}
