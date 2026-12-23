import { z } from 'zod'
import { candleIndicators } from '@/lib/backtester/engine'
import { ActionSchema, ComparatorSchema, ConditionSchema, IndicatorSchema, PriceSourceSchema, RiskParametersSchema, StrategyDSLSchema, TimeframeSchema, type StrategyDSL } from '@/lib/types/strategy'

export type ParserMode = 'build' | 'conversation'

export const CONVERSATION_RULES = `You are the AlgoRush strategy copilot. Answer the user directly and clearly. Return a JSON object with status CONVERSATIONAL, conversationalResponse (markdown), and optional suggestedTweaks (short follow-up prompts). Do not output an executable strategy in conversation mode or make claims about returns that have not been measured.`

const timerTypes = ['TIME_SINCE_ENTRY', 'TIME_SINCE_LAST_TRADE'] as const
const executableIndicator = z.union([
  z.object({ type: z.enum(timerTypes) }),
  IndicatorSchema.extend({
    type: z.enum([...candleIndicators].filter(type => !type.startsWith('TIME_SINCE_'))),
    offset: z.number().int().min(0).max(100).optional(),
  }),
])
const providerCondition = ConditionSchema.omit({ id: true }).extend({
  left: executableIndicator, right: z.union([executableIndicator, z.number()]),
})
const providerStrategy = StrategyDSLSchema.omit({ id: true, webhooks: true }).extend({
  timeframe: TimeframeSchema,
  action: ActionSchema.extend({
    type: z.enum(['BUY', 'SELL']),
    orderType: z.enum(['MARKET', 'LIMIT']),
    quantityType: z.enum(['PERCENT_OF_ACCOUNT', 'FIXED_USD', 'SHARES', 'VOLATILITY_RISK_PCT']),
    quantityValue: z.number(),
    leverage: z.number(),
  }),
  entryConditions: z.array(providerCondition),
  exitConditions: z.array(providerCondition),
  riskParameters: RiskParametersSchema.omit({ kellyFraction: true }),
})
export const strategyResponseSchema = z.toJSONSchema(z.object({
  status: z.enum(['SUCCESS', 'NEEDS_CLARIFICATION']),
  strategy: providerStrategy.optional(),
  assumptions: z.array(z.string()).optional(),
  reasoning: z.string().optional(),
  riskAssessment: z.string().optional(),
  clarificationMessage: z.string().optional(),
}))
delete strategyResponseSchema.$schema

export function providerUserPrompt(text: string, building: boolean, current?: StrategyDSL | null): string {
  const context = building && current ? `\nCurrent strategy JSON\n${JSON.stringify(current)}` : ''
  const request = building
    ? 'Use the current request and prior user-provided details. Return a compiled strategy or one clarification question.'
    : 'Answer in conversation mode.'
  return `${request}${context}\nUser request\n${text}`
}

export const STRATEGY_FIDELITY_RULES = `You compile trading rules for the AlgoRush candle backtester and paper simulator. Return one JSON object.

For a build or edit, return {"status":"SUCCESS","strategy":{...},"assumptions":["each default or delegated design decision"],"reasoning":"explain the rule mechanics","riskAssessment":"explain the configured limits"}. The strategy must use these fields:
- name and description are strings. instruments contains exactly one {symbol, assetClass}; preserve the quote currency and use BASE/QUOTE for crypto. Asset classes: CRYPTO, EQUITY, FOREX, COMMODITY.
- timeframe is one of ${TimeframeSchema.options.join(', ')}. Candles are evaluated after they close, including indicators with a timeframe override.
- action is {type: BUY or SELL, orderType: MARKET or LIMIT, quantityType, quantityValue, leverage, limitPriceOffsetPct?}. Default to MARKET. A requested resting LIMIT uses a positive percentage offset below the signal close for BUY or above it for SELL and can be backtested. Quantity types: PERCENT_OF_ACCOUNT (10 means 10%), FIXED_USD (fixed position notional), SHARES (units), VOLATILITY_RISK_PCT (percent risked, requires stopLossPercentage). SELL means a simulated short. Leverage defaults to 1.
- entryConditions and exitConditions are arrays. Each condition is {left: indicator, comparator, right: indicator or number, logicalOperator: AND or OR}. Each operator connects this condition to the following one. Encode Boolean logic as OR-separated groups of AND conditions. For (A OR B) AND C encode A AND C OR B AND C. Do not add group/parenthesis fields.
- Indicator shape: {type, timeframe?, source?, offset?, parameters?}. Indicator types: ${[...candleIndicators].join(', ')}. Source: ${PriceSourceSchema.options.join(', ')}. An offset is a whole number of candles from 0 to 100. Use period for a lookback, fast/slow/signal for MACD, conversion/base for Ichimoku, multiplier for bands, and factor for a scaled operand. Compare trading volume with VOLUME_SMA, which is distinct from a price SMA. Timers use only {"type":"TIME_SINCE_ENTRY"} or {"type":"TIME_SINCE_LAST_TRADE"}, with a numeric threshold in seconds. Leave timeframe, source, offset and parameters absent on timers. TIME_SINCE_ENTRY is an exit condition. Donchian levels already exclude the current candle.
- Comparators: ${ComparatorSchema.options.join(', ')}. Use CROSSES_ABOVE/CROSSES_BELOW only for a transition.
- riskParameters contains only requested or disclosed values. Supported keys: stopLossPercentage, takeProfitPercentage, trailingStopPercentage, riskPerTradePct, maxPositionSizeUSD, maxDailyDrawdownPct, maxPortfolioLossPct, maxConsecutiveLosses, breakEvenTriggerPct, takeProfitLadder. A ladder tier is {targetPercentage, allocationPercentage, moveToBreakEven?, trailingStopPct?}. All percentages use human units, e.g. 2 means 2%.
- Optional filters contain {sessions?, daysOfWeek?, minVolatilityATR?, maxVolatilityATR?, volumeFilterMinSMA?}. Session names are LONDON, NEW_YORK, TOKYO, SYDNEY, OVERLAP. Day numbers are 1=Monday through 7=Sunday. Volatility bounds use ATR(14) as percent of close. Volume minimum is a multiple of 20-bar mean volume.

Preserve explicit instruments, timeframes, entry and exit grouping, cross direction, lookbacks, offsets, risk constraints, and units. For edits preserve every unmentioned part of the supplied strategy. For a new build, default to 1h candles and 10% of equity only when unspecified, and disclose those defaults. When asked to design a strategy for a market, propose concrete rules for the requested style and disclose choices. When the user supplies their own rules, do not replace missing or unsupported specifics with invented rules. Include an exit rule or valid risk exit. Ask one actionable question with {"status":"NEEDS_CLARIFICATION","clarificationMessage":"..."} if a market, material rule or requested operation cannot be represented reliably. Do not claim profitability or an edge based on compilation.
`
