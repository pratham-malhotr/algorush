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
  oppositeSide: z.object({ entryConditions: z.array(providerCondition), exitConditions: z.array(providerCondition).optional() }).optional(),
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

/** Reads as JSON without the fields a model never needs, so an edit costs fewer tokens. */
function compactStrategy(strategy: StrategyDSL): string {
  const omitted = new Set(['id', 'label', 'webhooks', 'description'])
  return JSON.stringify(strategy, (key, value: unknown) => omitted.has(key) || (Array.isArray(value) && !value.length && key !== 'exitConditions') ? undefined : value)
}

export function providerUserPrompt(text: string, building: boolean, current?: StrategyDSL | null, reference?: StrategyDSL | null): string {
  if (!building) return `Answer in conversation mode.\nUser request\n${text}`
  const context = current ? `\nCurrent strategy JSON (edit it: return the whole strategy, change only what is requested)\n${compactStrategy(current)}`
    : reference ? `\nReference design in the right format (adapt it to the request)\n${compactStrategy(reference)}` : ''
  return `Return a compiled strategy, or one clarification question.${context}\nUser request\n${text}`
}

export const STRATEGY_FIDELITY_RULES = `You compile trading requests into JSON for a closed-candle backtester. The request may be slang or Hinglish. Return one JSON object only:
{"status":"SUCCESS","strategy":{...},"assumptions":["each default you chose"],"reasoning":"one or two sentences on the mechanics"}
or {"status":"NEEDS_CLARIFICATION","clarificationMessage":"one question"} only when a requested rule cannot be expressed below. Never ask the user to confirm or define loose wording: read it in its usual technical sense ("coiling" = Bollinger Bands inside Keltner Channels, "for 5 candles" = the rule repeated at offsets 1-5) and list that reading in assumptions. For open requests design complete rules, including a stop. Never drop, change or invent a stated rule. Never claim profitability.

strategy fields:
name, description; instruments [{"symbol":"BTC/USDT","assetClass":"CRYPTO"}] exactly one; timeframe ${TimeframeSchema.options.join('|')} (default 1h)
action {type BUY|SELL (SELL opens a short), orderType MARKET|LIMIT, quantityType PERCENT_OF_ACCOUNT|FIXED_USD|SHARES|VOLATILITY_RISK_PCT, quantityValue, leverage (default 1)}. "Risk 1%" = VOLATILITY_RISK_PCT 1 and needs a stop. Default PERCENT_OF_ACCOUNT 10. LIMIT adds limitPriceOffsetPct.
entryConditions, exitConditions: arrays of {left, comparator, right, logicalOperator}. right is an indicator or a number. logicalOperator AND|OR joins a rule to the next one. Rules read as OR-separated groups of ANDs: (A or B) and C = A AND C OR B AND C. "T now, and X within the last 3 candles" = T AND X(offset 0) OR T AND X(offset 1) OR T AND X(offset 2): repeat T in every group.
comparator: ${ComparatorSchema.options.join('|')}. CROSSES_* only for the moment of crossing.
oppositeSide {entryConditions, exitConditions}: only when the user wants both long and short; the other direction's rules.
logicGates [{"id":"g","operator":"WEIGHTED_SCORE","threshold":3}] for "at least 3 of these"; mark must-hold rules "required":true, they do not count.
riskParameters (numbers, 2 means 2%): stopLossPercentage or stopLossAtrMultiple; one of takeProfitPercentage, takeProfitAtrMultiple, takeProfitRMultiple (multiple of the stop distance); trailingStopPercentage or trailingStopAtrMultiple; atrPeriod; riskPerTradePct; maxPositionSizeUSD; maxDailyDrawdownPct; maxPortfolioLossPct; maxConsecutiveLosses; breakEvenTriggerPct; takeProfitLadder [{targetPercentage, allocationPercentage, moveToBreakEven?, trailingStopPct?}].
filters [{sessions [LONDON|NEW_YORK|TOKYO|SYDNEY|OVERLAP], daysOfWeek [1=Monday..7], minVolatilityATR, maxVolatilityATR, volumeFilterMinSMA}].
Omit unused fields. No other fields exist.

indicator {type, timeframe?, offset? (candles ago, 0-100), source? ${PriceSourceSchema.options.join('|')}, parameters?}. Set timeframe only for another timeframe, where offset 0 is already its last closed candle. So today's or this week's open = PRICE source close on 1d or 1w; yesterday's open, high or low = that source on 1d at offset 0. RSI higher lows with price lower lows = RSI_DIVERGENCE EQUAL 1. Any indicator accepts parameters.factor (1.5 = 1.5 times it). Types by parameters:
{}: PRICE VOLUME VWAP SESSION_VWAP OBV BULLISH_ENGULFING BEARISH_ENGULFING HAMMER SHOOTING_STAR INSIDE_BAR (patterns EQUAL 1)
{period}: SMA EMA WMA HMA DEMA TEMA RSI ATR ATR_PERCENT ADX PLUS_DI MINUS_DI CCI MFI CMF WILLIAMS_R CHANGE_PCT ZSCORE SLOPE CHOPPINESS AROON_UP AROON_DOWN VOLUME_SMA KELTNER_MIDDLE; DONCHIAN_HIGH DONCHIAN_LOW DONCHIAN_MIDDLE (exclude the current candle); HIGHEST LOWEST (include it)
{period,multiplier}: BOLLINGER_UPPER BOLLINGER_LOWER BOLLINGER_MIDDLE BOLLINGER_WIDTH BOLLINGER_PERCENT_B KELTNER_UPPER KELTNER_LOWER SUPERTREND CHANDELIER_LONG CHANDELIER_SHORT; with lookback: BOLLINGER_WIDTH_PERCENTILE; {period,lookback}: ATR_PERCENTILE
{fast,slow,signal}: MACD MACD_SIGNAL MACD_HISTOGRAM; {period,smoothK,smoothD}: STOCHASTIC_K STOCHASTIC_D; plus stochPeriod: STOCH_RSI_K STOCH_RSI_D
{conversion,base}: ICHIMOKU_TENKAN ICHIMOKU_KIJUN ICHIMOKU_SENKOU_A; {spanB,base}: ICHIMOKU_SENKOU_B; {step,max}: PSAR; {period,lookback}: RSI_DIVERGENCE (1 bullish, -1 bearish)
{"type":"TIME_SINCE_ENTRY"} (exits) or {"type":"TIME_SINCE_LAST_TRADE"} compared with seconds, no other keys.
Compare only like with like: prices with price lines, VOLUME with VOLUME_SMA. No other type exists: "ATR above its average" = ATR_PERCENTILE above 50.

Example. "go long on eth when it closes over the 4h 200 ema with rsi under 40, 1.5 atr stop, 2R":
{"status":"SUCCESS","strategy":{"name":"ETH pullback","description":"RSI pullback in a 4h uptrend","instruments":[{"symbol":"ETH/USDT","assetClass":"CRYPTO"}],"timeframe":"1h","action":{"type":"BUY","orderType":"MARKET","quantityType":"PERCENT_OF_ACCOUNT","quantityValue":10,"leverage":1},"entryConditions":[{"left":{"type":"PRICE"},"comparator":"GREATER_THAN","right":{"type":"EMA","timeframe":"4h","parameters":{"period":200}},"logicalOperator":"AND"},{"left":{"type":"RSI","parameters":{"period":14}},"comparator":"LESS_THAN","right":40}],"exitConditions":[],"riskParameters":{"stopLossAtrMultiple":1.5,"takeProfitRMultiple":2}},"assumptions":["1h signal candles","10% of equity per trade"],"reasoning":"It buys pullbacks while price holds above the 4h 200 EMA."}
Example rule. "volume double the 20 average two bars ago": {"left":{"type":"VOLUME","offset":2},"comparator":"GREATER_THAN","right":{"type":"VOLUME_SMA","offset":2,"parameters":{"period":20,"factor":2}}}
`
