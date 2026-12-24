import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { POST } from '../src/app/api/parse-strategy/route'
import { paperStrategyError } from '../src/lib/paper/strategy'
import { designStrategy } from '../src/lib/parser/archetypes'
import { alignPastPeriod, alignPeriodOpen } from '../src/lib/parser/faithfulness'
import { isBuildRequest, isQuestion } from '../src/lib/parser/intentClassifier'
import { compilePlainEnglish } from '../src/lib/parser/plainEnglish'
import { salvageStrategy } from '../src/lib/parser/salvage'
import { auditCompiledStrategy } from '../src/lib/parser/strategyAudit'
import { TimeframeSchema, type Condition, type StrategyDSL } from '../src/lib/types/strategy'

const symbols = { GREATER_THAN: '>', LESS_THAN: '<', EQUAL: '=', GREATER_THAN_OR_EQUAL: '>=', LESS_THAN_OR_EQUAL: '<=', CROSSES_ABOVE: 'x>', CROSSES_BELOW: 'x<' }

function operand(value: Condition['right']): string {
  if (typeof value !== 'object') return String(value)
  const { type, parameters, source, timeframe, offset } = value
  const settings = parameters ? `(${Object.values(parameters).join(',')})` : ''
  return `${type}${settings}${source && source !== 'close' ? `.${source}` : ''}${timeframe ? `@${timeframe}` : ''}${offset ? `[${offset}]` : ''}`
}

const rules = (conditions: Condition[] = []) => conditions.map((rule, index) =>
  `${rule.required ? '!' : ''}${operand(rule.left)} ${symbols[rule.comparator]} ${operand(rule.right)}${index === conditions.length - 1 ? '' : rule.logicalOperator === 'OR' ? ' OR ' : ' & '}`).join('')

const shortNames: Record<string, string> = {
  stopLossPercentage: 'sl%', stopLossAtrMultiple: 'slAtr', takeProfitPercentage: 'tp%', takeProfitAtrMultiple: 'tpAtr', takeProfitRMultiple: 'tpR',
  trailingStopPercentage: 'trail%', trailingStopAtrMultiple: 'trailAtr', riskPerTradePct: 'risk%', maxDailyDrawdownPct: 'daily%',
}

/** One line holding everything a compiled strategy executes. */
function summary(strategy: StrategyDSL): string {
  const { action, oppositeSide, riskParameters, filters, logicGates } = strategy
  const size = { PERCENT_OF_ACCOUNT: `${action.quantityValue}%`, FIXED_USD: `$${action.quantityValue}`, VOLATILITY_RISK_PCT: 'risk', SHARES: `${action.quantityValue}u` }[action.quantityType as 'SHARES']
  const risk = Object.entries(riskParameters).filter(([key]) => key !== 'leverage').map(([key, value]) => Array.isArray(value)
    ? `ladder ${value.map(tier => `${tier.allocationPercentage}@${tier.targetPercentage}${tier.moveToBreakEven ? 'be' : ''}${tier.trailingStopPct ? `t${tier.trailingStopPct}` : ''}`).join('/')}` : `${shortNames[key] ?? key} ${value}`).sort().join(' ')
  return [
    `${strategy.instruments[0].symbol} ${strategy.timeframe} ${action.type === 'SELL' ? 'short' : 'long'} ${size}${(action.leverage ?? 1) > 1 ? ` ${action.leverage}x` : ''}`,
    `in ${rules(strategy.entryConditions)}${logicGates?.length ? ` score ${logicGates[0].threshold}` : ''}`,
    ...(strategy.exitConditions?.length ? [`out ${rules(strategy.exitConditions)}`] : []),
    ...(oppositeSide ? [`other in ${rules(oppositeSide.entryConditions)}`, ...(oppositeSide.exitConditions?.length ? [`other out ${rules(oppositeSide.exitConditions)}`] : [])] : []),
    ...(risk ? [risk] : []),
    ...(filters?.length ? [JSON.stringify(filters)] : []),
  ].join(' | ')
}

// Each simulated visitor has an address of its own, so the per-visitor limit does not end the run.
process.env.TRUSTED_PROXY_HOPS = '1'
let caller = 0

/** Runs the route with every provider answered by `reply` and every other host unavailable. */
async function build(t: TestContext, text: string, options: { reply?: (body: { model: string; max_completion_tokens: number; messages: Array<{ content: string }> }) => Response; extra?: Record<string, unknown> } = {}) {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    if (new URL(String(input)).host !== 'api.groq.com') return new Response(null, { status: 503 })
    calls++
    return options.reply?.(JSON.parse(String(init?.body))) ?? Response.json({ error: { message: 'offline' } }, { status: 503 })
  })
  const response = await POST(new Request('http://localhost/api/parse-strategy', {
    method: 'POST',
    // A separate key per call keeps one test's rate limit from resting the models of another.
    headers: { 'x-groq-api-key': `language-test-${String(++caller).padStart(8, '0')}`, 'x-forwarded-for': `10.9.${caller >> 8}.${caller & 255}` },
    body: JSON.stringify({ text, model: 'groq-gpt-120b', ...options.extra }),
  }))
  return { data: await response.json(), calls }
}

const completion = (content: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] })
function compiled(prompt: string, current?: StrategyDSL) {
  const result = compilePlainEnglish(prompt, current)
  assert.ok('strategy' in result, `${prompt}: ${JSON.stringify(result)}`)
  return result
}

const prompts: Array<[string, string]> = [
  ['Buy BTC when 20 EMA crosses above 50 EMA on 15m and RSI < 60, stop loss 2%, take profit 6%',
    'BTC/USDT 15m long 10% | in EMA(20) x> EMA(50) & RSI(14) < 60 | sl% 2 tp% 6'],
  ['buy btc when rsi < 30 on 4h, sell when rsi > 70',
    'BTC/USDT 4h long 10% | in RSI(14) < 30 | out RSI(14) > 70'],
  ['buy btc on 1h when price above 200 ema on 4h and rsi crosses above 30',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200)@4h & RSI(14) x> 30 | slAtr 2 tpR 2'],
  ['buy btc when price is above the daily 200 ema and rsi < 35',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200)@1d & RSI(14) < 35 | slAtr 2 tpR 2'],
  ['buy btc when 4h rsi < 40 and 1h rsi crosses above 30 and 15m macd crosses up',
    'BTC/USDT 15m long 10% | in RSI(14)@4h < 40 & RSI(14)@1h x> 30 & MACD x> MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy btc when price breaks above the previous high on 4h, stop 2 atr',
    'BTC/USDT 4h long 10% | in PRICE x> PRICE.high[1] | slAtr 2'],
  ['buy eth when rsi < 30 and sell at 70',
    'ETH/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) >= 70'],
  ['buy eth if rsi drops below 30, sell when it goes above 70, 1h',
    'ETH/USDT 1h long 10% | in RSI(14) x< 30 | out RSI(14) x> 70'],
  ['buy btc when ema 20 crosses above 50',
    'BTC/USDT 1h long 10% | in EMA(20) x> EMA(50) | slAtr 2 tpR 2'],
  ['buy btc when price is above 50 and 200 ema and rsi between 40 and 60',
    'BTC/USDT 1h long 10% | in PRICE > EMA(50) & PRICE > EMA(200) & RSI(14) > 40 & RSI(14) < 60 | slAtr 2 tpR 2'],
  ['buy btc when price > ema 20 > ema 50 on 4h',
    'BTC/USDT 4h long 10% | in PRICE > EMA(20) & EMA(20) > EMA(50) | slAtr 2 tpR 2'],
  ['buy btc when rsi less than 30 and greater than 20',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & RSI(14) > 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 38 and close above 4h ema 30, stop 2%',
    'BTC/USDT 1h long 10% | in RSI(14) < 38 & PRICE > EMA(30)@4h | sl% 2'],
  ['buy btc 1h when rsi > 50 and breaks above 20 bar high',
    'BTC/USDT 1h long 10% | in RSI(14) > 50 & PRICE x> DONCHIAN_HIGH(20) | slAtr 2 tpR 2'],
  ['buy btc when rsi<30, exit at 5% profit or when rsi > 70',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 | tp% 5'],
  ['buy btc when rsi<30, sell when up 5% or after 3 days',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 259200 | tp% 5'],
  ['buy btc 1h when rsi<30, exit at rsi 50 or 5% profit',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) >= 50 | tp% 5'],
  ['buy btc 1h when rsi is rising and below 50',
    'BTC/USDT 1h long 10% | in RSI(14) > RSI(14)[1] & RSI(14) < 50 | slAtr 2 tpR 2'],
  ['buy btc when price > 200 ema (4h) and rsi < 30 (15m)',
    'BTC/USDT 15m long 10% | in PRICE > EMA(200)@4h & RSI(14) < 30 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30 and only if btc is above its 200 ema',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['Buy BTC/USDT on 1h when RSI(14) crosses above 30 and close above EMA(200). Stop loss 2 ATR, take profit 3R.',
    'BTC/USDT 1h long 10% | in RSI(14) x> 30 & PRICE > EMA(200) | slAtr 2 tpR 3'],
  ['on 30m go long bnb if stochastic was oversold within the last 3 candles and is now crossing up, risk 0.5% with 1.5 atr stop',
    'BNB/USDT 30m long risk | in STOCHASTIC_K(14,3,3) < 20 & STOCHASTIC_K(14,3,3) x> STOCHASTIC_D(14,3,3) OR STOCHASTIC_K(14,3,3)[1] < 20 & STOCHASTIC_K(14,3,3) x> STOCHASTIC_D(14,3,3) OR STOCHASTIC_K(14,3,3)[2] < 20 & STOCHASTIC_K(14,3,3) x> STOCHASTIC_D(14,3,3) | risk% 0.5 slAtr 1.5'],
  ['buy btc 1h when atr is above its average and price breaks above the previous 3 candle highs, trail 2 atr',
    'BTC/USDT 1h long 10% | in ATR_PERCENTILE(14,100) > 50 & PRICE x> DONCHIAN_HIGH(3) | trailAtr 2'],
  ['tp 6% sl 2% buy eth when rsi < 30',
    'ETH/USDT 1h long 10% | in RSI(14) < 30 | sl% 2 tp% 6'],
  ['buy eth when rsi < 30, take profit 6% stop loss 2%',
    'ETH/USDT 1h long 10% | in RSI(14) < 30 | sl% 2 tp% 6'],
  ['long btc 15m when macd crosses above signal, sl 2 tp 6',
    'BTC/USDT 15m long 10% | in MACD x> MACD_SIGNAL | sl% 2 tp% 6'],
  ['bitcoin long 10x when rsi < 25, sl 2, tp 4, 5m',
    'BTC/USDT 5m long 10% 10x | in RSI(14) < 25 | sl% 2 tp% 4'],
  ['Buy 50% BTC on 1h when 50 EMA > 200 EMA and volume > 1.5x SMA',
    'BTC/USDT 1h long 50% | in EMA(50) > EMA(200) & VOLUME > VOLUME_SMA(20,1.5) | slAtr 2 tpR 2'],
  ['buy $500 of eth when rsi < 30 with 2% stop',
    'ETH/USDT 1h long $500 | in RSI(14) < 30 | sl% 2'],
  ['buy btc 1h when rsi < 30 with a 4h trend filter, stop 2%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & EMA(50)@4h > EMA(200)@4h | sl% 2'],
  ['if 20 ema crosses above 50 ema then buy btc on 1h with 2x atr stop and 3x atr target',
    'BTC/USDT 1h long 10% | in EMA(20) x> EMA(50) | slAtr 2 tpAtr 3'],
  ['when rsi is oversold buy sol, when rsi is overbought sell',
    'SOL/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70'],
  ['short eth when rsi is overbought and macd crosses bearish, sl 2 tp 4',
    'ETH/USDT 1h short 10% | in RSI(14) > 70 & MACD x< MACD_SIGNAL | sl% 2 tp% 4'],
  ['sell eth when rsi hits 80',
    'ETH/USDT 1h short 10% | in RSI(14) >= 80 | slAtr 2 tpR 2'],
  ['buy btc on golden cross',
    'BTC/USDT 1h long 10% | in SMA(50) x> SMA(200) | slAtr 2 tpR 2'],
  ['buy btc on bullish engulfing on 4h with stop 1.5 atr and 1:3 risk reward',
    'BTC/USDT 4h long 10% | in BULLISH_ENGULFING = 1 | slAtr 1.5 tpR 3'],
  ['short btc 15m when bearish engulfing at rsi above 60, target 2R, stop 1 atr',
    'BTC/USDT 15m short 10% | in BEARISH_ENGULFING = 1 & RSI(14) > 60 | slAtr 1 tpR 2'],
  ['buy eth 4h when price breaks above 20 bar high, exit when price breaks below 10 bar low, risk 1%',
    'ETH/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(20) | out PRICE x< DONCHIAN_LOW(10) | risk% 1 slAtr 2'],
  ['buy eth when it closes above 20 day high on daily chart, exit at 10 day low',
    'ETH/USDT 1d long 10% | in PRICE > DONCHIAN_HIGH(20) | out PRICE < DONCHIAN_LOW(10)'],
  ['buy btc 1h when bullish rsi divergence, stop 2 atr, target 2r',
    'BTC/USDT 1h long 10% | in RSI_DIVERGENCE(14,30) = 1 | slAtr 2 tpR 2'],
  ['buy btc 1h when bollinger squeeze and price closes above upper bollinger, trail with chandelier exit',
    'BTC/USDT 1h long 10% | in BOLLINGER_UPPER(20,2)[1] < KELTNER_UPPER(20,1.5)[1] & BOLLINGER_LOWER(20,2)[1] > KELTNER_LOWER(20,1.5)[1] & PRICE > BOLLINGER_UPPER(20,2) | out PRICE x< CHANDELIER_LONG(22,3)'],
  ['buy sol 15m when stoch rsi k crosses above d below 20',
    'SOL/USDT 15m long 10% | in STOCH_RSI_K(14,14,3,3) x> STOCH_RSI_D(14,14,3,3) & STOCH_RSI_K(14,14,3,3) < 20 | slAtr 2 tpR 2'],
  ['buy sol 15m when stochastic is oversold, exit after 10 candles',
    'SOL/USDT 15m long 10% | in STOCHASTIC_K(14,3,3) < 20 | out TIME_SINCE_ENTRY >= 9000'],
  ['ichimoku cloud strategy btc 4h buy when price above cloud and tenkan crosses kijun',
    'BTC/USDT 4h long 10% | in PRICE > ICHIMOKU_SENKOU_A(9,26) & PRICE > ICHIMOKU_SENKOU_B(52,26) & ICHIMOKU_TENKAN(9,26) x> ICHIMOKU_KIJUN(9,26) | slAtr 2 tpR 2'],
  ['buy btc 1h when price touches lower bollinger band and rsi < 35, exit at middle band, stop loss 3%',
    'BTC/USDT 1h long 10% | in PRICE.low <= BOLLINGER_LOWER(20,2) & RSI(14) < 35 | out PRICE >= BOLLINGER_MIDDLE(20,2) | sl% 3'],
  ['buy btc on 1h when macd is bullish but only if price is above 200 ema, exit on opposite signal',
    'BTC/USDT 1h long 10% | in MACD_HISTOGRAM > 0 & PRICE > EMA(200) | out MACD_HISTOGRAM < 0'],
  ['buy doge when price drops 5% in 24 hours, exit when price rises 3% in 4 hours, stop 5%',
    'DOGE/USDT 1h long 10% | in CHANGE_PCT(24) < -5 | out CHANGE_PCT(4) > 3 | sl% 5'],
  ['buy btc when 3 green candles in a row and volume is twice the average, on 15m, stop 1%, tp 2%',
    'BTC/USDT 15m long 10% | in PRICE > PRICE.open & PRICE[1] > PRICE.open[1] & PRICE[2] > PRICE.open[2] & VOLUME > VOLUME_SMA(20,2) | sl% 1 tp% 2'],
  ['buy btc when adx above 25 and +di above -di, exit when adx below 20',
    'BTC/USDT 1h long 10% | in ADX(14) > 25 & PLUS_DI(14) > MINUS_DI(14) | out ADX(14) < 20'],
  ['buy btc 4h when aroon up crosses above aroon down and choppiness below 40',
    'BTC/USDT 4h long 10% | in AROON_UP(25) x> AROON_DOWN(25) & CHOPPINESS(14) < 40 | slAtr 2 tpR 2'],
  ['buy btc 1h when z-score below -2, exit when z-score above 0',
    'BTC/USDT 1h long 10% | in ZSCORE(20) < -2 | out ZSCORE(20) > 0'],
  ['buy sol 1h when price closes back above the lower keltner channel and mfi below 30',
    'SOL/USDT 1h long 10% | in PRICE x> KELTNER_LOWER(20,1.5) & MFI(14) < 30 | slAtr 2 tpR 2'],
  ['buy btc 1h when psar flips below price',
    'BTC/USDT 1h long 10% | in PRICE x> PSAR(0.02,0.2) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi was below 30 2 candles ago and is above 30 now',
    'BTC/USDT 1h long 10% | in RSI(14)[2] < 30 & RSI(14) > 30 | slAtr 2 tpR 2'],
  ['buy btc after price closes above vwap for 3 candles',
    'BTC/USDT 1h long 10% | in PRICE > VWAP & PRICE[1] > VWAP[1] & PRICE[2] > VWAP[2] | slAtr 2 tpR 2'],
  ['buy btc when price is within 1% of the 50 ema',
    'BTC/USDT 1h long 10% | in PRICE <= EMA(50,1.01) & PRICE >= EMA(50,0.99) | slAtr 2 tpR 2'],
  ['buy btc when price is 2% below the 50 ema',
    'BTC/USDT 1h long 10% | in PRICE < EMA(50,0.98) | slAtr 2 tpR 2'],
  ['buy btc 15m when (rsi < 30 or stochastic k below 20) and price above 200 ema',
    'BTC/USDT 15m long 10% | in RSI(14) < 30 & PRICE > EMA(200) OR STOCHASTIC_K(14,3,3) < 20 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when price above ema 200, rsi below 40, or macd crosses up',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200) OR RSI(14) < 40 OR MACD x> MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy btc 1h during london session only when rsi < 30, stop 2%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | sl% 2 | [{"sessions":["LONDON"]}]'],
  ['buy btc 1h when price crosses above ema 50, sell half at 3% and the rest at 6%, stop 2%, move stop to breakeven after tp1',
    'BTC/USDT 1h long 10% | in PRICE x> EMA(50) | ladder 50@3be/50@6 sl% 2'],
  ['buy btc 1h when rsi < 30, stop 2 atr, wait 4 hours between trades',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & TIME_SINCE_LAST_TRADE >= 14400 | slAtr 2'],
  ['BTC long when at least 3 of these 5 are true: RSI under 40, MACD histogram positive, price above 200 EMA, volume over 1.5x average, supertrend bullish. risk 1% per trade, scale out at 2% 4% 8% and move stop to breakeven after first target',
    'BTC/USDT 1h long risk | in RSI(14) < 40 & MACD_HISTOGRAM > 0 & PRICE > EMA(200) & VOLUME > VOLUME_SMA(20,1.5) & PRICE > SUPERTREND(10,3) score 3 | ladder 33.33@2be/33.33@4/33.34@8 risk% 1 slAtr 2'],
  ['buy btc 1h when price above 200 ema and at least 2 of: rsi above 50, macd histogram positive, adx above 20',
    'BTC/USDT 1h long 10% | in !PRICE > EMA(200) & RSI(14) > 50 & MACD_HISTOGRAM > 0 & ADX(14) > 20 score 2 | slAtr 2 tpR 2'],
  ['long btc on 1h if at least two of these are true: rsi below 35, price below lower bollinger band, stochastic oversold; stop 3%, target 5%',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & PRICE < BOLLINGER_LOWER(20,2) & STOCHASTIC_K(14,3,3) < 20 score 2 | sl% 3 tp% 5'],
  ['go long btc on 5m when 9 ema crosses above 21 ema and go short when 9 ema crosses below 21 ema',
    'BTC/USDT 5m long 10% | in EMA(9) x> EMA(21) | other in EMA(9) x< EMA(21) | slAtr 2 tpR 2'],
  ['long sol on 15m when supertrend turns green, vice versa for shorts, 2 atr stop, 2r target',
    'SOL/USDT 15m long 10% | in PRICE x> SUPERTREND(10,3) | other in PRICE x< SUPERTREND(10,3) | slAtr 2 tpR 2'],
  ['long eth 1h when rsi crosses above 50 and price above upper bollinger, exit when rsi below 45, opposite for shorts',
    'ETH/USDT 1h long 10% | in RSI(14) x> 50 & PRICE > BOLLINGER_UPPER(20,2) | out RSI(14) < 45 | other in RSI(14) x< 50 & PRICE < BOLLINGER_LOWER(20,2) | other out RSI(14) > 55'],
  ['Buy BTC 1h: RSI < 30, price > 200 EMA. Exit: RSI > 60. SL 2%.',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) | out RSI(14) > 60 | sl% 2'],
  ['strategy for sol: enter when rsi crosses above 50, exit when rsi crosses below 50, long only, 1h',
    'SOL/USDT 1h long 10% | in RSI(14) x> 50 | out RSI(14) x< 50'],
  ['btc pe rsi 30 se neeche jaye to kharido aur 70 pe becho',
    'BTC/USDT 1h long 10% | in RSI(14) x< 30 | out RSI(14) >= 70'],
  ['eth kharido jab rsi 30 se neeche ho aur becho jab rsi 70 se upar ho, stop loss 2% rakho',
    'ETH/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 | sl% 2'],
  ['sol 15m pe jab 20 ema 50 ema ko upar cross kare to buy karo, 2% ka stop loss lagao aur 4% target',
    'SOL/USDT 15m long 10% | in EMA(20) x> EMA(50) | sl% 2 tp% 4'],
  ['btc 1h pe agar price 200 ema ke upar ho aur rsi 40 se neeche jaye to long lo, target 2r stop 2 atr',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200) & RSI(14) x< 40 | slAtr 2 tpR 2'],
  ['eth 1h pe price lower bollinger se neeche jaye to buy karo aur upper bollinger pe becho',
    'ETH/USDT 1h long 10% | in PRICE x< BOLLINGER_LOWER(20,2) | out PRICE >= BOLLINGER_UPPER(20,2)'],
  ['sol ko short karo jab rsi 70 se upar jaye, sl 2% target 4%',
    'SOL/USDT 1h short 10% | in RSI(14) x> 70 | sl% 2 tp% 4'],
  ['btc pe jab bhi macd signal ko upar cross kare aur rsi 50 se upar ho tab long lo, 1:2 rr, stop 2 atr, 1h',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & RSI(14) > 50 | slAtr 2 tpR 2'],
  ['make me a really good advanced btc strategy',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 1.5 slAtr 3'],
  ['build me a strategy',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 1.5 slAtr 3'],
  ['Design a turtle trading system for ETH on 4h',
    'ETH/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 1.5 slAtr 3'],
  ['something safe for sol',
    'SOL/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 risk% 0.5 slAtr 3'],
  ['Create a strategy that goes long and short on BTC using supertrend on 1h',
    'BTC/USDT 1h long risk | in PRICE x> SUPERTREND(20,4) | out PRICE < SUPERTREND(20,4) | other in PRICE x< SUPERTREND(20,4) | other out PRICE > SUPERTREND(20,4) | risk% 1.5 slAtr 3'],
  ['btc strategy that trades both ways',
    'BTC/USDT 4h long risk | in PRICE x> SUPERTREND(20,4) | out PRICE < SUPERTREND(20,4) | other in PRICE x< SUPERTREND(20,4) | other out PRICE > SUPERTREND(20,4) | risk% 1.5 slAtr 3'],
  ['i want a bot that buys the dip on eth but only in uptrend and sells when it gets overbought',
    'ETH/USDT 1h long risk | in RSI(14) x> 40 & EMA(50) > EMA(200) | out RSI(14) > 70 | risk% 1 slAtr 2'],
  ['Build a SOL 15m mean reversion strategy using lower bollinger band with 4h EMA200 trend filter, ADX below 25, volume spike, ATR based stop loss 2x ATR and take profit 3x ATR',
    'SOL/USDT 15m long risk | in PRICE x> BOLLINGER_LOWER(20,2) & RSI(14) < 45 & PRICE > EMA(200)@4h & ADX(14) < 25 & VOLUME > VOLUME_SMA(20,1.5)[1] | out TIME_SINCE_ENTRY >= 43200 | risk% 1 slAtr 2 tpAtr 3'],
  ['bollinger squeeze breakout on btc 1h with keltner channels, trail with chandelier exit',
    'BTC/USDT 1h long risk | in BOLLINGER_UPPER(20,2)[1] < KELTNER_UPPER(20,1.5)[1] & BOLLINGER_LOWER(20,2)[1] > KELTNER_LOWER(20,1.5)[1] & PRICE x> DONCHIAN_HIGH(20) & PRICE > EMA(200) | out PRICE x< CHANDELIER_LONG(22,3) | risk% 1 slAtr 2'],
  ['RSI bullish divergence strategy on ETH 1h',
    'ETH/USDT 1h long risk | in RSI_DIVERGENCE(14,30) = 1 & ADX(14) < 35 | out RSI(14) > 65 | risk% 1 slAtr 2 tpR 2'],
  ['ichimoku strategy for btc',
    'BTC/USDT 4h long risk | in ICHIMOKU_TENKAN(9,26) x> ICHIMOKU_KIJUN(9,26) & PRICE > ICHIMOKU_SENKOU_A(9,26) & PRICE > ICHIMOKU_SENKOU_B(52,26) | out PRICE < ICHIMOKU_KIJUN(9,26) | risk% 1 slAtr 2'],
  ['vwap strategy eth 15m',
    'ETH/USDT 15m long risk | in PRICE x> SESSION_VWAP & EMA(50)@4h > EMA(200)@4h & VOLUME > VOLUME_SMA(20) | out TIME_SINCE_ENTRY >= 43200 | risk% 1 slAtr 1.5 tpR 2'],
  ['btc scalping bot',
    'BTC/USDT 5m long risk | in EMA(9) x> EMA(21) & PRICE > SESSION_VWAP & EMA(50)@1h > EMA(200)@1h | out EMA(9) x< EMA(21) | risk% 0.5 slAtr 1.5 tpR 2'],
  ['aggressive momentum strategy for doge with 3x leverage',
    'DOGE/USDT 1h long risk 3x | in !EMA(50)@4h > EMA(200)@4h & RSI(14) > 55 & MACD_HISTOGRAM > 0 & ADX(14) > 20 & VOLUME > VOLUME_SMA(20,1.2) score 3 | out PRICE < EMA(50) | risk% 2 slAtr 2.5'],
  ['short strategy for eth 1h',
    'ETH/USDT 1h short risk | in PRICE x< DONCHIAN_LOW(55) & PRICE < EMA(200) | out PRICE > DONCHIAN_HIGH(20) | risk% 1.5 slAtr 3'],
  ['strategy for a bear market',
    'BTC/USDT 4h short risk | in PRICE x< DONCHIAN_LOW(55) & PRICE < EMA(200) | out PRICE > DONCHIAN_HIGH(20) | risk% 1.5 slAtr 3'],
  ['Backtest BTC with 50/200 EMA golden cross on 4h',
    'BTC/USDT 4h long risk | in EMA(50) x> EMA(200) | out EMA(50) x< EMA(200) | risk% 1 slAtr 2'],
  ['btc 5m strategy: ema 9 cross ema 21, stop 1%, tp 2%',
    'BTC/USDT 5m long risk | in EMA(9) x> EMA(21) | risk% 1 sl% 1 tp% 2'],
  ['buy sol when it dips',
    'SOL/USDT 1h long risk | in EMA(50)@4h > EMA(200)@4h & RSI(14) x> 40 | out PRICE < EMA(200) OR RSI(14) > 70 | risk% 1 slAtr 2'],
  ['ek acchi strategy banao eth ke liye 4h pe',
    'ETH/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 1.5 slAtr 3'],
  ['mujhe btc ke liye safe strategy chahiye',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 risk% 0.5 slAtr 3'],
  ['macd strategy btc 1h risk 1% per trade',
    'BTC/USDT 1h long risk | in MACD x> MACD_SIGNAL & PRICE > EMA(200) & ADX(14) > 20 | out MACD x< MACD_SIGNAL | risk% 1 slAtr 2'],
  ['Make me an algorithmic strategy using 20 and 50 EMA',
    'BTC/USDT 1h long risk | in EMA(20) x> EMA(50) & PRICE > EMA(200) | out EMA(20) x< EMA(50) | risk% 1 slAtr 2'],
]

test('ordinary wording compiles to exactly the stated rules without a provider', async t => {
  assert.ok(prompts.length >= 80)
  for (const [prompt, expected] of prompts) {
    const { data, calls } = await build(t, prompt)
    assert.equal(data.status, 'SUCCESS', `${prompt}: ${JSON.stringify(data)}`)
    assert.equal(summary(data.strategy), expected, prompt)
    assert.equal(auditCompiledStrategy(data.strategy), undefined, prompt)
    assert.equal(paperStrategyError(data.strategy), undefined, prompt)
    assert.ok(calls <= 2, `${prompt} made ${calls} provider calls`)
    t.mock.restoreAll()
  }
})

test('wording that cannot be read exactly goes to a provider or a question, never to a guess', () => {
  for (const prompt of [
    "don't buy btc when rsi > 70", 'buy btc 4h on a bearish engulfing? no, short it', 'buy btc 1h when rsi < 30, stop after 3 losses', 'buy btc 1h when price breaks below then reclaims the 200 ema',
    'buy btc unless rsi is above 70', 'buy btc when it feels cheap', 'buy btc every monday when rsi < 30',
    'buy btc when 2 green candles then a red candle', 'buy btc when rsi < 30, avoid trading during news', 'buy btc and eth when rsi < 30',
    'buy btc when rsi < 30 with stop loss at 58000', 'buy btc when rsi above 20 ema', 'buy btc when rsi < 30 and the market is friendly',
    'buy btc when at least 3 of these 5: rsi < 40, macd bullish, adx > 20', 'buy btc when price crosses above ema 20 for the first time',
    'buy btc when rsi < 30, max 3 trades per day', 'buy btc on 6h candles when rsi < 30',
  ]) assert.ok('clarification' in compilePlainEnglish(prompt), prompt)
})

test('choices the user did not make are disclosed', async t => {
  const { data } = await build(t, 'build me a strategy')
  const assumptions = data.assumptions.join(' | ')
  for (const pattern of [/BTC\/USDT/, /4h candles/, /Long only/, /3 ATR/, /1\.5% of equity/, /No leverage/, /Entry rules chosen/, /Exit rules chosen/]) assert.match(assumptions, pattern)
  assert.match(data.reasoning, /It buys when the closing price crosses above the high of the previous 55 candles/)
  assert.doesNotMatch(JSON.stringify(data), /profitable|guarantee|win rate|outperform/i)
})

test('every library design is executable on every timeframe and direction', () => {
  const styles = ['turtle', 'supertrend', 'ichimoku', 'squeeze', 'divergence', 'mean reversion', 'pullback', 'vwap', 'scalping', 'momentum', 'macd', 'ema crossover', 'engulfing', 'rsi']
  for (const style of styles) for (const frame of TimeframeSchema.options) for (const side of ['long only', 'short only', 'long and short']) {
    const prompt = `build a ${side} ${style} strategy for eth on ${frame}`
    const design = designStrategy(prompt)
    if (style === 'vwap' && !/^(?:3|5|15|30)m$|^1h$/.test(frame)) { assert.ok(design && 'clarification' in design, prompt); continue }
    assert.ok(design && 'strategy' in design, `${prompt}: ${JSON.stringify(design)}`)
    const { strategy } = design
    assert.deepEqual(design.unmatched, [], prompt)
    assert.equal(auditCompiledStrategy(strategy), undefined, prompt)
    assert.equal(paperStrategyError(strategy), undefined, prompt)
    assert.equal(strategy.timeframe, frame, prompt)
    assert.equal(strategy.action.type, side === 'short only' ? 'SELL' : 'BUY', prompt)
    assert.equal(!!strategy.oppositeSide, side === 'long and short', prompt)
    assert.ok(strategy.riskParameters.stopLossAtrMultiple && strategy.riskParameters.riskPerTradePct && strategy.action.leverage === 1, prompt)
  }
})

/** Groupings, denials and everyday phrases, several wordings for each. */
const paraphrases: Array<[string, string]> = [
  ['long only btc 4h, donchian 20 breakout, exit donchian 10 low, 2% risk, atr stop 2',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(20) | out PRICE < DONCHIAN_LOW(10) | risk% 2 slAtr 2'],
  ['dogecoin 15m: if volume spikes and candle is green go long, 1% sl 2% tp, stop trading after 3 losses in a row',
    'DOGE/USDT 15m long 10% | in VOLUME > VOLUME_SMA(20,1.5)[1] & PRICE > PRICE.open | maxConsecutiveLosses 3 sl% 1 tp% 2'],
  ['buy btc 1h when price closes above upper bollinger, exit at the middle band',
    'BTC/USDT 1h long 10% | in PRICE > BOLLINGER_UPPER(20,2) | out PRICE <= BOLLINGER_MIDDLE(20,2)'],
  ['short btc 1h when price breaks below lower keltner, exit at middle band',
    'BTC/USDT 1h short 10% | in PRICE x< KELTNER_LOWER(20,1.5) | out PRICE >= KELTNER_MIDDLE(20)'],
  ['go long btc when the 1h closes above its 50 ema and the 4h rsi is below 65, sl 1.8%, tp 4%',
    'BTC/USDT 1h long 10% | in PRICE > EMA(50) & RSI(14)@4h < 65 | sl% 1.8 tp% 4'],
  ['eth: short on 1h rsi over 70 plus price under vwap, stop 1.5%, cover when rsi hits 45',
    'ETH/USDT 1h short 10% | in RSI(14)@1h > 70 & PRICE < VWAP | out RSI(14) <= 45 | sl% 1.5'],
  ['buy sol after it drops 8% in a day, sell when it recovers 5%, stop 6%',
    'SOL/USDT 1h long 10% | in CHANGE_PCT(24) < -8 | sl% 6 tp% 5'],
  ['purchase bitcoin when the 14 day rsi falls under 30 and offload when it climbs over 60',
    'BTC/USDT 1d long 10% | in RSI(14) x< 30 | out RSI(14) x> 60'],
  ['open a long on xrp 2h if adx > 25 and +di crosses above -di, close it when -di crosses above +di',
    'XRP/USDT 2h long 10% | in ADX(14) > 25 & PLUS_DI(14) x> MINUS_DI(14) | out MINUS_DI(14) x> PLUS_DI(14)'],
  ['btc 1h macd histogram positive for 3 candles and price over 100 ema, buy, stop 2 atr, tp 4 atr',
    'BTC/USDT 1h long 10% | in MACD_HISTOGRAM > 0 & MACD_HISTOGRAM[1] > 0 & MACD_HISTOGRAM[2] > 0 & PRICE > EMA(100) | slAtr 2 tpAtr 4'],
  ['buy bnb 1h when bb %b below 0, exit when bb %b above 0.5, stop 2.5%',
    'BNB/USDT 1h long 10% | in BOLLINGER_PERCENT_B(20,2) < 0 | out BOLLINGER_PERCENT_B(20,2) > 0.5 | sl% 2.5'],
  ['buy btc 1h when rsi < 30. sell 50% at 4%, 50% at 8%. stop loss 3%.',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 50@4/50@8 sl% 3'],
  ['i want to accumulate btc when weekly rsi is below 35',
    'BTC/USDT 1w long 10% | in RSI(14) < 35 | slAtr 2 tpR 2'],
  ['no shorts, just buy eth 1h on hammer at the 200 ema, 1 atr stop, 3 atr target',
    'ETH/USDT 1h long 10% | in HAMMER = 1 & PRICE.low <= EMA(200) & PRICE.high >= EMA(200) | slAtr 1 tpAtr 3'],
  ['buy eth 1h when keltner breakout, exit on the middle line',
    'ETH/USDT 1h long 10% | in PRICE x> KELTNER_UPPER(20,1.5) | out PRICE <= KELTNER_MIDDLE(20)'],
  ['sell the rip on btc 1h, stop 1.5%',
    'BTC/USDT 1h short risk | in PRICE x< BOLLINGER_UPPER(20,2) & RSI(14) > 55 & ADX(14) < 25 | out PRICE <= BOLLINGER_MIDDLE(20,2) OR TIME_SINCE_ENTRY >= 172800 | risk% 1 sl% 1.5'],
  ['buy btc 1h when rsi < 30 or rsi > 70 and adx > 25',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 OR RSI(14) > 70 & ADX(14) > 25 | slAtr 2 tpR 2'],
  ['buy btc 1h with a 2:1 reward risk when ema 9 crosses ema 21, stop 1%',
    'BTC/USDT 1h long 10% | in EMA(9) x> EMA(21) | sl% 1 tpR 2'],
  ['buy btc 1h when rsi drops below 30 then crosses back above it',
    'BTC/USDT 1h long 10% | in RSI(14) x> 30 | slAtr 2 tpR 2'],
  ['buy btc 4h if close > open and close > previous close, sell if close < previous low',
    'BTC/USDT 4h long 10% | in PRICE > PRICE.open & PRICE > PRICE[1] | out PRICE < PRICE.low[1]'],
  ['short btc 1h when price is below ema 20, ema 50 and ema 200, tp 3%, sl 1%',
    'BTC/USDT 1h short 10% | in PRICE < EMA(20) & PRICE < EMA(50) & PRICE < EMA(200) | sl% 1 tp% 3'],
  ['trade eth 30m on supertrend flips both ways, stop 2 atr',
    'ETH/USDT 30m long 10% | in PRICE x> SUPERTREND(10,3) | other in PRICE x< SUPERTREND(10,3) | slAtr 2'],
  ['eth daily: buy above the 200 ma, sell below it',
    'ETH/USDT 1d long 10% | in PRICE > SMA(200) | out PRICE < SMA(200)'],
  ['buy btc 1h when price closes above resistance at 71000',
    'BTC/USDT 1h long 10% | in PRICE > 71000 | slAtr 2 tpR 2'],
  ['buy btc 1h when price crosses above the weekly open',
    'BTC/USDT 1h long 10% | in PRICE x> PRICE@1w | slAtr 2 tpR 2'],
  ['buy btc 15m when price is above today\'s open and rsi above 50',
    'BTC/USDT 15m long 10% | in PRICE > PRICE@1d & RSI(14) > 50 | slAtr 2 tpR 2'],
  ['long eth 1h when price reclaims the daily open, stop 1%',
    'ETH/USDT 1h long 10% | in PRICE x> PRICE@1d | sl% 1'],
  ['buy btc 1h when price breaks above yesterday\'s high',
    'BTC/USDT 1h long 10% | in PRICE x> PRICE.high@1d | slAtr 2 tpR 2'],
  ['buy btc 1h when price is above yesterday\'s open',
    'BTC/USDT 1h long 10% | in PRICE > PRICE.open@1d | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi makes higher lows while price makes lower lows',
    'BTC/USDT 1h long 10% | in RSI_DIVERGENCE(14,30) = 1 | slAtr 2 tpR 2'],
  ['buy when price drops 5% in 24 hours on btc then sell after 2 days or at 4% profit, stop 6%',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(24) < -5 | out TIME_SINCE_ENTRY >= 172800 | sl% 6 tp% 4'],
  ['only trade weekdays, buy btc 1h when price crosses above vwap, stop 1%, take profit 2%, max 3 losses in a row then stop',
    'BTC/USDT 1h long 10% | in PRICE x> VWAP | maxConsecutiveLosses 3 sl% 1 tp% 2 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['long when 1h rsi above 50 and 5m rsi crosses above 30 on btc, 1% stop, 2% target',
    'BTC/USDT 5m long 10% | in RSI(14)@1h > 50 & RSI(14) x> 30 | sl% 1 tp% 2'],
  ['give me something for solana that makes money when the market is going sideways',
    'SOL/USDT 1h long risk | in PRICE x> BOLLINGER_LOWER(20,2) & RSI(14) < 45 & ADX(14) < 25 | out PRICE >= BOLLINGER_MIDDLE(20,2) OR TIME_SINCE_ENTRY >= 172800 | risk% 1 slAtr 2'],
  ['btc 4h: want to catch the start of big trends early but skip fakeouts, use whatever confirmation you think is best, both directions',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) & VOLUME > VOLUME_SMA(20,1.5)[1] | out PRICE < DONCHIAN_LOW(20) | other in PRICE x< DONCHIAN_LOW(55) & PRICE < EMA(200) & VOLUME > VOLUME_SMA(20,1.5)[1] | other out PRICE > DONCHIAN_HIGH(20) | risk% 1.5 slAtr 3'],
  ['long bnb 1h when price touches lower keltner and closes back above it, tp at the middle line, stop 1.5%',
    'BNB/USDT 1h long 10% | in PRICE.low <= KELTNER_LOWER(20,1.5) & PRICE > KELTNER_LOWER(20,1.5) | out PRICE >= KELTNER_MIDDLE(20) | sl% 1.5'],
  ['buy btc 1d when rsi under 35, close half at 5% and the rest at 10%, stop 4%, after first target move stop to entry',
    'BTC/USDT 1d long 10% | in RSI(14) < 35 | ladder 50@5be/50@10 sl% 4'],
  ['sell btc short on 15m if three red candles in a row and below vwap, 1% stop, 1.5% target',
    'BTC/USDT 15m short 10% | in PRICE < PRICE.open & PRICE[1] < PRICE.open[1] & PRICE[2] < PRICE.open[2] & PRICE < VWAP | sl% 1 tp% 1.5'],
  ['btc 30m williams %r below -90 and price above 200 ema then buy, sell when williams %r above -10, stop 2%',
    'BTC/USDT 30m long 10% | in WILLIAMS_R(14) < -90 & PRICE > EMA(200) | out WILLIAMS_R(14) > -10 | sl% 2'],
  ['buy xrp when 4h trend is up and 15m rsi is oversold, 1.5 atr stop, 3 atr target',
    'XRP/USDT 15m long 10% | in EMA(50)@4h > EMA(200)@4h & RSI(14) < 30 | slAtr 1.5 tpAtr 3'],
  ['trade btc 5m both ways with ema 9 and 21 crossover, 0.8% stop',
    'BTC/USDT 5m long 10% | in EMA(9) x> EMA(21) | other in EMA(9) x< EMA(21) | sl% 0.8'],
  ['doge 1h buy when bollinger width is at its lowest in 100 bars and price breaks above the upper band, trail 3 atr',
    'DOGE/USDT 1h long 10% | in BOLLINGER_WIDTH_PERCENTILE(20,2,100) <= 0 & PRICE x> BOLLINGER_UPPER(20,2) | trailAtr 3'],
  ['buy sol 2h when parabolic sar flips bullish and mfi above 50, exit when sar flips, max daily loss 3%',
    'SOL/USDT 2h long 10% | in PRICE x> PSAR(0.02,0.2) & MFI(14) > 50 | out PRICE x< PSAR(0.02,0.2) | daily% 3'],
  ['fade eth 1h moves when price stretches too far from its mean and momentum is rolling over, tight risk',
    'ETH/USDT 1h long risk | in PRICE x> BOLLINGER_LOWER(20,2) & RSI(14) < 45 & ADX(14) < 25 | out PRICE >= BOLLINGER_MIDDLE(20,2) OR TIME_SINCE_ENTRY >= 172800 | other in PRICE x< BOLLINGER_UPPER(20,2) & RSI(14) > 55 & ADX(14) < 25 | other out PRICE <= BOLLINGER_MIDDLE(20,2) OR TIME_SINCE_ENTRY >= 172800 | risk% 0.5 slAtr 1.5'],
  ['buy btc at 60000 and sell at 65000',
    'BTC/USDT 1h long 10% | in PRICE <= 60000 | out PRICE >= 65000'],
  ['short sol 30m when price loses the daily open and rsi < 45, sl 1.2%, tp 3%',
    'SOL/USDT 30m short 10% | in PRICE x< PRICE@1d & RSI(14) < 45 | sl% 1.2 tp% 3'],
  ['buy btc 15m when price holds above this week\'s open and macd crosses up',
    'BTC/USDT 15m long 10% | in PRICE > PRICE@1w & MACD x> MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy eth 1h when price is above the open of the day and below yesterday\'s high',
    'ETH/USDT 1h long 10% | in PRICE > PRICE@1d & PRICE < PRICE.high@1d | slAtr 2 tpR 2'],
  ['buy btc 1h when price crosses above last week\'s high',
    'BTC/USDT 1h long 10% | in PRICE x> PRICE.high@1w | slAtr 2 tpR 2'],
  ['buy btc 4h when daily close is above the daily open and rsi < 60',
    'BTC/USDT 4h long 10% | in PRICE@1d > PRICE.open@1d & RSI(14) < 60 | slAtr 2 tpR 2'],
  ['price prints lower lows but rsi prints higher lows on eth 1h, buy it, 2 atr stop',
    'ETH/USDT 1h long 10% | in RSI_DIVERGENCE(14,30) = 1 | slAtr 2'],
  ['short btc 4h when price makes higher highs and rsi makes lower highs, stop 2%',
    'BTC/USDT 4h short 10% | in RSI_DIVERGENCE(14,30) = -1 | sl% 2'],
  ['buy btc 1h when price keeps making lower lows while rsi is making higher lows and volume above average',
    'BTC/USDT 1h long 10% | in RSI_DIVERGENCE(14,30) = 1 & VOLUME > VOLUME_SMA(20) | slAtr 2 tpR 2'],
  ['if macd crosses up on sol and rsi is below 60 on the 1h then go long, stop 2%, target 5%',
    'SOL/USDT 1h long 10% | in MACD x> MACD_SIGNAL & RSI(14) < 60 | sl% 2 tp% 5'],
  ['sell when rsi above 75 and buy when rsi below 25, btc 1h, stop 3%',
    'BTC/USDT 1h long 10% | in RSI(14) < 25 | out RSI(14) > 75 | sl% 3'],
  ['on eth 15m, buy once the 9 ema crosses the 21 ema and exit once it crosses back',
    'ETH/USDT 15m long 10% | in EMA(9) x> EMA(21) | out EMA(9) x< EMA(21)'],
  ['for bnb on the 4h chart: long above the 200 ema when rsi crosses 40, risk 1%, 2.5 atr stop',
    'BNB/USDT 4h long risk | in RSI(14) x> 40 & PRICE > EMA(200) | risk% 1 slAtr 2.5'],
  ['15m btc long if rsi < 30, close at rsi 55, stop 1%',
    'BTC/USDT 15m long 10% | in RSI(14) < 30 | out RSI(14) >= 55 | sl% 1'],
  ['rsi below 25 on btc 1h -> buy, rsi above 65 -> sell, stop 2.5%',
    'BTC/USDT 1h long 10% | in RSI(14) < 25 | out RSI(14) > 65 | sl% 2.5'],
  ['eth/usdt, 1h, ema 20 crosses above ema 50, sl 2%, tp 4%',
    'ETH/USDT 1h long 10% | in EMA(20) x> EMA(50) | sl% 2 tp% 4'],
  ['I\'d like to go long ltc whenever the 4h supertrend turns bullish and get out when it turns bearish',
    'LTC/USDT 4h long 10% | in PRICE x> SUPERTREND(10,3) | out PRICE x< SUPERTREND(10,3)'],
  ['short doge on the 15 minute when price touches the upper bollinger band and closes back below it, take profit at the middle band, stop 1%',
    'DOGE/USDT 15m short 10% | in PRICE.high >= BOLLINGER_UPPER(20,2) & PRICE < BOLLINGER_UPPER(20,2) | out PRICE <= BOLLINGER_MIDDLE(20,2) | sl% 1'],
  ['buy eth 2h when atr is at its lowest in 50 candles and price breaks the 20 bar high',
    'ETH/USDT 2h long 10% | in ATR_PERCENTILE(14,50) <= 0 & PRICE x> DONCHIAN_HIGH(20) | slAtr 2 tpR 2'],
  ['buy ada 1h when stochastic crosses up from oversold, sell when overbought, stop 2%',
    'ADA/USDT 1h long 10% | in STOCHASTIC_K(14,3,3) x> 20 | out STOCHASTIC_K(14,3,3) > 80 | sl% 2'],
  ['bitcoin 4h long short with supertrend, 2.5 atr stop',
    'BTC/USDT 4h long risk | in PRICE x> SUPERTREND(20,4) | out PRICE < SUPERTREND(20,4) | other in PRICE x< SUPERTREND(20,4) | other out PRICE > SUPERTREND(20,4) | risk% 1.5 slAtr 2.5'],
  ['make something for eth when the market is choppy',
    'ETH/USDT 1h long risk | in PRICE x> BOLLINGER_LOWER(20,2) & RSI(14) < 45 & ADX(14) < 25 | out PRICE >= BOLLINGER_MIDDLE(20,2) OR TIME_SINCE_ENTRY >= 172800 | risk% 1 slAtr 2'],
  ['i want to ride big moves on sol and avoid whipsaws',
    'SOL/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) & VOLUME > VOLUME_SMA(20,1.5)[1] | out PRICE < DONCHIAN_LOW(20) | risk% 1.5 slAtr 3'],
  ['trade the range on bnb 1h',
    'BNB/USDT 1h long risk | in PRICE x> BOLLINGER_LOWER(20,2) & RSI(14) < 45 & ADX(14) < 25 | out PRICE >= BOLLINGER_MIDDLE(20,2) OR TIME_SINCE_ENTRY >= 172800 | risk% 1 slAtr 2'],
  ['btc bot that avoids false breakouts, 4h',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) & VOLUME > VOLUME_SMA(20,1.5)[1] | out PRICE < DONCHIAN_LOW(20) | risk% 1.5 slAtr 3'],
  ['strategy for doge that catches early trends, small risk',
    'DOGE/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 0.5 slAtr 1.5'],
  ['buy sol at 150 and sell at 180, stop 5%',
    'SOL/USDT 1h long 10% | in PRICE <= 150 | out PRICE >= 180 | sl% 5'],
  ['short btc at 100000, cover at 90000',
    'BTC/USDT 1h short 10% | in PRICE >= 100000 | out PRICE <= 90000'],
  ['long btc 1h when price above 50 ema and exit half at 3%, other half at 6%, stop loss at 2%, move sl to be once tp1 is hit',
    'BTC/USDT 1h long 10% | in PRICE > EMA(50) | ladder 50@3be/50@6 sl% 2'],
  ['buy btc 1h when rsi < 30, after +2% move the stop to breakeven, target 6%, stop 2%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | breakEvenTriggerPct 2 sl% 2 tp% 6'],
  ['eth 4h, both sides, ema 50 cross 200, stop 3 atr',
    'ETH/USDT 4h long 10% | in EMA(50) x> EMA(200) | other in EMA(50) x< EMA(200) | slAtr 3'],
  ['long-short btc bot using macd on 1h',
    'BTC/USDT 1h long risk | in MACD x> MACD_SIGNAL & PRICE > EMA(200) & ADX(14) > 20 | out MACD x< MACD_SIGNAL | other in MACD x< MACD_SIGNAL & PRICE < EMA(200) & ADX(14) > 20 | other out MACD x> MACD_SIGNAL | risk% 1 slAtr 2'],
  ['buy link 15m when price drops 3% in 2 hours and rsi under 30, out after 8 hours or +2%, stop 2.5%',
    'LINK/USDT 15m long 10% | in CHANGE_PCT(8) < -3 & RSI(14) < 30 | out TIME_SINCE_ENTRY >= 28800 | sl% 2.5 tp% 2'],
  ['whenever btc 1h closes above the upper keltner with volume 2x average go long, stop 2 atr, exit on close below the middle line',
    'BTC/USDT 1h long 10% | in PRICE > KELTNER_UPPER(20,1.5) & VOLUME > VOLUME_SMA(20,2) | out PRICE < KELTNER_MIDDLE(20) | slAtr 2'],
  ['if the 1h macd turns negative while price is under the 50 ema, short sol, tp 4%, sl 2%',
    'SOL/USDT 1h short 10% | in MACD_HISTOGRAM@1h x< 0 & PRICE < EMA(50) | sl% 2 tp% 4'],
  ['buy the first green candle after three red candles on btc 15m',
    'BTC/USDT 15m long 10% | in PRICE > PRICE.open & PRICE[1] < PRICE.open[1] & PRICE[2] < PRICE.open[2] & PRICE[3] < PRICE.open[3] | slAtr 2 tpR 2'],
  ['btc 5m: ema 8 > ema 21 > ema 55 and rsi between 50 and 70, sl 0.6%, tp 1.2%',
    'BTC/USDT 5m long 10% | in EMA(8) > EMA(21) & EMA(21) > EMA(55) & RSI(14) > 50 & RSI(14) < 70 | sl% 0.6 tp% 1.2'],
  ['buy doge when it rips 5% in an hour with heavy volume, trail 3%',
    'DOGE/USDT 1h long 10% | in CHANGE_PCT(1) > 5 & VOLUME > VOLUME_SMA(20,1.5)[1] | trail% 3'],
  ['sell sol when it gets overbought on the 4h',
    'SOL/USDT 4h short 10% | in RSI(14) > 70 | slAtr 2 tpR 2'],
  ['buy btc weekly when price is above the 20 week sma',
    'BTC/USDT 1w long 10% | in PRICE > SMA(20)@1w | slAtr 2 tpR 2'],
  ['buy btc when the daily rsi is below 40 and the 1h macd crosses up, stop 3%, take profit 9%, risk 1%',
    'BTC/USDT 1h long risk | in RSI(14)@1d < 40 & MACD x> MACD_SIGNAL | risk% 1 sl% 3 tp% 9'],
  ['buy near 1h when near crosses above its 50 ema',
    'NEAR/USDT 1h long 10% | in PRICE x> EMA(50) | slAtr 2 tpR 2'],
  ['long op 1h when rsi < 30',
    'OP/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2'],
  ['buy btc 1h when price above ema 200 for 5 candles and rsi < 45',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200) & PRICE[1] > EMA(200)[1] & PRICE[2] > EMA(200)[2] & PRICE[3] > EMA(200)[3] & PRICE[4] > EMA(200)[4] & RSI(14) < 45 | slAtr 2 tpR 2'],
  ['hold btc while price is above the 200 day ma',
    'BTC/USDT 1d long 10% | in PRICE > SMA(200) | out PRICE <= SMA(200)'],
  ['stay long btc as long as supertrend is green on 4h',
    'BTC/USDT 4h long 10% | in PRICE > SUPERTREND(10,3) | out PRICE <= SUPERTREND(10,3)'],
  ['be in btc only when price is above the 50 week moving average',
    'BTC/USDT 1w long 10% | in PRICE > SMA(50) | out PRICE <= SMA(50)'],
  ['btc 1h: buy rsi 30, sell rsi 70, stop 3%, no leverage, 20% of balance',
    'BTC/USDT 1h long 20% | in RSI(14) <= 30 | out RSI(14) >= 70 | sl% 3'],
  ['use 5% of my account, buy ada 4h if golden cross, exit on death cross',
    'ADA/USDT 4h long 5% | in SMA(50) x> SMA(200) | out SMA(50) x< SMA(200)'],
  ['buy eth 1h when rsi<30 and exit when rsi>70 or loss 3%',
    'ETH/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 | sl% 3'],
  ['scalp xrp 1m with tight stop',
    'XRP/USDT 1m long risk | in EMA(9) x> EMA(21) & PRICE > EMA(200) & EMA(50)@15m > EMA(200)@15m | out EMA(9) x< EMA(21) | risk% 0.5 slAtr 1.5 tpR 2'],
  ['buy btc if it breaks 70000 with volume',
    'BTC/USDT 1h long 10% | in PRICE x> 70000 & VOLUME > VOLUME_SMA(20,1.5)[1] | slAtr 2 tpR 2'],
  ['short if btc falls below 55000, stop 4%, target 8%',
    'BTC/USDT 1h short 10% | in PRICE x< 55000 | sl% 4 tp% 8'],
  ['buy btc 1h when price breaks out of a 20 candle range',
    'BTC/USDT 1h long 10% | in PRICE x> DONCHIAN_HIGH(20) | slAtr 2 tpR 2'],
  ['buy btc 1h at the lower bollinger band and sell at the upper band',
    'BTC/USDT 1h long 10% | in PRICE.low <= BOLLINGER_LOWER(20,2) | out PRICE >= BOLLINGER_UPPER(20,2)'],
  ['short eth 1h at the upper band, cover at the middle band, stop 2%',
    'ETH/USDT 1h short 10% | in PRICE.high >= BOLLINGER_UPPER(20,2) | out PRICE <= BOLLINGER_MIDDLE(20,2) | sl% 2'],
  ['mean revert on ada 30m, long and short, 1 atr stop',
    'ADA/USDT 30m long risk | in PRICE x> BOLLINGER_LOWER(20,2) & RSI(14) < 45 & ADX(14) < 25 | out PRICE >= BOLLINGER_MIDDLE(20,2) OR TIME_SINCE_ENTRY >= 86400 | other in PRICE x< BOLLINGER_UPPER(20,2) & RSI(14) > 55 & ADX(14) < 25 | other out PRICE <= BOLLINGER_MIDDLE(20,2) OR TIME_SINCE_ENTRY >= 86400 | risk% 1 slAtr 1'],
  ['low risk eth swing strategy that only buys above the 200 ema',
    'ETH/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 risk% 0.5 slAtr 3'],
  ['buy btc when price is at its lowest in 30 days',
    'BTC/USDT 1h long 10% | in PRICE < DONCHIAN_LOW(30)@1d | slAtr 2 tpR 2'],
  ['sell btc when it hits a new 50 day high',
    'BTC/USDT 1h short 10% | in PRICE > DONCHIAN_HIGH(50)@1d | slAtr 2 tpR 2'],
  ['bnb 15m breakout above yesterday\'s high with volume, stop 1.5%, target 3%',
    'BNB/USDT 15m long 10% | in PRICE x> PRICE.high@1d & VOLUME > VOLUME_SMA(20,1.5)[1] | sl% 1.5 tp% 3'],
  ['short eth 1h if we close under today\'s open and macd negative, stop 1%',
    'ETH/USDT 1h short 10% | in PRICE < PRICE@1d & MACD_HISTOGRAM < 0 | sl% 1'],
  ['long xrp 1h when it closes above the 20 and 50 ema, exit when it closes below the 20 ema',
    'XRP/USDT 1h long 10% | in PRICE > EMA(20) & PRICE > EMA(50) | out PRICE < EMA(20)'],
  ['trade sol in both directions on 15m: long when rsi crosses above 55, short when rsi crosses below 45, 1.2% stop',
    'SOL/USDT 15m long 10% | in RSI(14) x> 55 | other in RSI(14) x< 45 | sl% 1.2'],
  ['buy btc 1h after a pullback to the 21 ema in an uptrend, stop 1.5 atr, 2.5R target',
    'BTC/USDT 1h long 10% | in PRICE.low <= EMA(21) & PRICE.high >= EMA(21) & EMA(50) > EMA(200) | slAtr 1.5 tpR 2.5'],
  ['only longs on eth 4h, enter on macd cross up, leave on macd cross down, risk 0.75%',
    'ETH/USDT 4h long risk | in MACD x> MACD_SIGNAL | out MACD x< MACD_SIGNAL | risk% 0.75 slAtr 2'],
  ['buy btc 1h if rsi is between 30 and 45 and rising, take profit at the upper bollinger band, stop 2%',
    'BTC/USDT 1h long 10% | in RSI(14) > 30 & RSI(14) < 45 & RSI(14) > RSI(14)[1] | out PRICE >= BOLLINGER_UPPER(20,2) | sl% 2'],
  ['when eth 4h closes above cloud and tenkan above kijun buy, when it closes below kijun sell',
    'ETH/USDT 4h long 10% | in PRICE > ICHIMOKU_SENKOU_A(9,26) & PRICE > ICHIMOKU_SENKOU_B(52,26) & ICHIMOKU_TENKAN(9,26) > ICHIMOKU_KIJUN(9,26) | out PRICE < ICHIMOKU_KIJUN(9,26)'],
  ['buy btc 15m: vwap reclaim with rsi above 50, sl 0.7%, tp 1.4%, max 2 losses in a row, no weekends',
    'BTC/USDT 15m long 10% | in PRICE x> VWAP & RSI(14) > 50 | maxConsecutiveLosses 2 sl% 0.7 tp% 1.4 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['sell bnb 4h if bearish divergence shows up, 2.5% stop, 6% target',
    'BNB/USDT 4h short 10% | in RSI_DIVERGENCE(14,30) = -1 | sl% 2.5 tp% 6'],
  ['i want a bot for avax that shorts pumps',
    'AVAX/USDT 1h short risk | in PRICE x< BOLLINGER_UPPER(20,2) & RSI(14) > 55 & ADX(14) < 25 | out PRICE <= BOLLINGER_MIDDLE(20,2) OR TIME_SINCE_ENTRY >= 172800 | risk% 1 slAtr 2'],
  ['make me money on btc',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 1.5 slAtr 3'],
  ['a calm strategy for eth i can leave alone for weeks',
    'ETH/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 risk% 0.5 slAtr 3'],
  ['something aggressive for pepe on 5m',
    'PEPE/USDT 5m long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 2 slAtr 3'],
  ['buy btc 1h when price closes below lower bollinger band twice in a row',
    'BTC/USDT 1h long 10% | in PRICE < BOLLINGER_LOWER(20,2) & PRICE[1] < BOLLINGER_LOWER(20,2)[1] | slAtr 2 tpR 2'],
  ['buy eth 1h if price stays above vwap for 4 candles, get out if it loses vwap',
    'ETH/USDT 1h long 10% | in PRICE > VWAP & PRICE[1] > VWAP[1] & PRICE[2] > VWAP[2] & PRICE[3] > VWAP[3] | out PRICE x< VWAP'],
  ['buy btc 4h when weekly rsi is under 50 and daily macd histogram turns green, target 12%, stop 5%',
    'BTC/USDT 4h long 10% | in RSI(14)@1w < 50 & MACD_HISTOGRAM@1d x> 0 | sl% 5 tp% 12'],
  ['btc 1h rsi 30/70 strategy long only 2% sl',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 | sl% 2'],
  ['buy ltc when 15m ema 9 crosses above ema 21 and hourly close above hourly ema 50, exit on the opposite cross, 1% stop',
    'LTC/USDT 15m long 10% | in EMA(9) x> EMA(21) & PRICE@1h > EMA(50)@1h | out EMA(9) x< EMA(21) | sl% 1'],
  ['short btc if it closes below 90000 on the 4h, stop 3%, take half off at 5% and the rest at 10%',
    'BTC/USDT 4h short 10% | in PRICE < 90000 | ladder 50@5/50@10 sl% 3'],
  ['buy eth 1h when candle closes above the previous candle\'s high and volume is higher than the previous candle',
    'ETH/USDT 1h long 10% | in PRICE > PRICE.high[1] & VOLUME > VOLUME[1] | slAtr 2 tpR 2'],
  ['buy btc 30m when rsi crosses above its 50 level, trail 1.5 atr, exit latest after 24 hours',
    'BTC/USDT 30m long 10% | in RSI(14) x> 50 | out TIME_SINCE_ENTRY >= 86400 | trailAtr 1.5'],
  ['long eth 1h when stoch rsi is oversold and turning up, stop 1.5%',
    'ETH/USDT 1h long 10% | in STOCH_RSI_K(14,14,3,3) < 20 & STOCH_RSI_K(14,14,3,3) > STOCH_RSI_K(14,14,3,3)[1] | sl% 1.5'],
  ['sell eth 1h at rsi 75 and buy back at rsi 50',
    'ETH/USDT 1h short 10% | in RSI(14) >= 75 | out RSI(14) <= 50'],
  ['buy btc 1h when rsi under 35 or the stochastic is oversold, and we\'re above the 200 ema',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & PRICE > EMA(200) OR STOCHASTIC_K(14,3,3) < 20 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h if price is over ema 50 and macd is positive, or if rsi is under 20',
    'BTC/USDT 1h long 10% | in PRICE > EMA(50) & MACD_HISTOGRAM > 0 OR RSI(14) < 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when (price > ema 200 and rsi < 40) or (macd crosses up and adx > 25), stop 2%',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200) & RSI(14) < 40 OR MACD x> MACD_SIGNAL & ADX(14) > 25 | sl% 2'],
  ['buy btc 1h: rsi < 30 or cci < -100; price above ema 200',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) OR CCI(20) < -100 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['sell btc 1h when rsi > 70 or mfi > 80, and price below vwap, tp 3% sl 1%',
    'BTC/USDT 1h short 10% | in RSI(14) > 70 & PRICE < VWAP OR MFI(14) > 80 & PRICE < VWAP | sl% 1 tp% 3'],
  ['buy btc 1h when rsi < 30 and volume above average, or price drops 5% in 12 hours, or bullish engulfing',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & VOLUME > VOLUME_SMA(20) OR CHANGE_PCT(12) < -5 OR BULLISH_ENGULFING = 1 | slAtr 2 tpR 2'],
  ['buy btc 1h when price above ema 200 and rsi < 40, exit when price below ema 200, or rsi > 70 and macd crosses down',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200) & RSI(14) < 40 | out PRICE < EMA(200) OR RSI(14) > 70 & MACD x< MACD_SIGNAL'],
  ['buy btc 1h when a 20/50 golden cross happens and adx > 20',
    'BTC/USDT 1h long 10% | in SMA(20) x> SMA(50) & ADX(14) > 20 | slAtr 2 tpR 2'],
  ['exit btc long when death cross, enter when golden cross, 4h',
    'BTC/USDT 4h long 10% | in SMA(50) x> SMA(200) | out SMA(50) x< SMA(200)'],
  ['buy btc on the golden cross but not when rsi is above 80',
    'BTC/USDT 1h long 10% | in SMA(50) x> SMA(200) & RSI(14) <= 80 | slAtr 2 tpR 2'],
  ['buy eth 1h as soon as macd crosses its signal line upwards',
    'ETH/USDT 1h long 10% | in MACD x> MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy eth 1h when macd crosses upward and histogram is positive',
    'ETH/USDT 1h long 10% | in MACD x> MACD_SIGNAL & MACD_HISTOGRAM > 0 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi crosses 30 upwards',
    'BTC/USDT 1h long 10% | in RSI(14) x> 30 | slAtr 2 tpR 2'],
  ['buy btc 1h when price has fallen at least 7% over 3 days',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(72) < -7 | slAtr 2 tpR 2'],
  ['buy sol 1h when 4h change is less than -4%',
    'SOL/USDT 1h long 10% | in CHANGE_PCT(4) < -4 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30. close it after 3 days or at 10% profit',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 259200 | tp% 10'],
  ['buy btc 1h when rsi < 30; sell 48 hours later',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 172800'],
  ['buy btc 1h when rsi < 30 and exit within 6 hours',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 21600'],
  ['buy btc 1h when volume is 200% of average',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,2) | slAtr 2 tpR 2'],
  ['buy btc 1h when volume is above 2 times the 30 bar average',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(30,2) | slAtr 2 tpR 2'],
  ['buy btc 1h when there is an engulfing candle and price above ema 200',
    'BTC/USDT 1h long 10% | in BULLISH_ENGULFING = 1 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, halt trading for the day after 3 consecutive losses',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | maxConsecutiveLosses 3 slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, skip saturdays and sundays',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['buy btc 1h when rsi < 30, only during london and new york sessions',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"sessions":["LONDON","NEW_YORK"]}]'],
  ['buy btc 1h when rsi < 30, use a 10 percent trailing stop',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trail% 10'],
  ['buy btc 1h when rsi < 30, trailing stop loss of 5%, no take profit',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trail% 5'],
  ['with 200 dollars, buy btc 1h when rsi < 30',
    'BTC/USDT 1h long $200 | in RSI(14) < 30 | slAtr 2 tpR 2'],
  ['500 dollars hain mere paas, btc ke liye kam risk wali strategy do',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 maxPositionSizeUSD 500 risk% 0.5 slAtr 3'],
  ['btc 1h pe rsi 30 se neeche aur price 200 ema se upar ho tabhi kharido, 2% sl 4% tp',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) | sl% 2 tp% 4'],
  ['eth 15m rsi 30 ke neeche jaye to buy, 70 ke upar jaye to sell, stop loss 2%',
    'ETH/USDT 15m long 10% | in RSI(14) x< 30 | out RSI(14) >= 70 | sl% 2'],
  ['jab btc ka rsi 1h pe 30 se kam ho to kharido',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2'],
  ['btc kharido jab macd bullish cross ho, 5% neeche jaye to bech do',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL | sl% 5'],
  ['buy btc when 15m macd crosses up and daily price above daily 50 ema and 4h rsi below 60',
    'BTC/USDT 15m long 10% | in MACD x> MACD_SIGNAL & PRICE@1d > EMA(50)@1d & RSI(14)@4h < 60 | slAtr 2 tpR 2'],
  ['4h ema 50 above 4h ema 200, 15m rsi crosses above 35, buy btc, sl 1.5 atr tp 3 atr',
    'BTC/USDT 15m long 10% | in EMA(50)@4h > EMA(200)@4h & RSI(14) x> 35 | slAtr 1.5 tpAtr 3'],
  ['buy btc 15m when hourly rsi above 50 and rsi crosses above 40',
    'BTC/USDT 15m long 10% | in RSI(14)@1h > 50 & RSI(14) x> 40 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, stop 2%, sell a third at 1R, a third at 2R, rest at 4R',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 33.33@2/33.33@4/33.34@8 sl% 2'],
  ['buy btc 1h when rsi < 30, stop 2%, take half off at 1R then move stop to breakeven',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 50@2be sl% 2'],
  ['buy btc 1h when rsi < 30, stop 2%, move stop to breakeven at 1R, target 3R',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | breakEvenTriggerPct 2 sl% 2 tpR 3'],
  ['buy btc 1h when price bounces off vwap and volume is above average, sl 1%',
    'BTC/USDT 1h long 10% | in PRICE.low <= VWAP & PRICE > VWAP & VOLUME > VOLUME_SMA(20) | sl% 1'],
  ['buy btc 1h when the 50 ema acts as support',
    'BTC/USDT 1h long 10% | in PRICE.low <= EMA(50) & PRICE > EMA(50) | slAtr 2 tpR 2'],
  ['exit longs when macd crosses down, enter longs when macd crosses up, btc 1h',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL | out MACD x< MACD_SIGNAL'],
  ['buy eth when either the rsi is oversold or price closes under the lower bollinger, and the 4h trend is up',
    'ETH/USDT 1h long 10% | in RSI(14) < 30 & EMA(50)@4h > EMA(200)@4h OR PRICE < BOLLINGER_LOWER(20,2) & EMA(50)@4h > EMA(200)@4h | slAtr 2 tpR 2'],
  ['long btc 1h when ema 9 > ema 21 or macd > signal, but adx must be above 25',
    'BTC/USDT 1h long 10% | in EMA(9) > EMA(21) & ADX(14) > 25 OR MACD > MACD_SIGNAL & ADX(14) > 25 | slAtr 2 tpR 2'],
  ['short eth 4h when price below ema 200, and rsi crosses below 50 or macd crosses down, stop 2.5 atr',
    'ETH/USDT 4h short 10% | in PRICE < EMA(200) & RSI(14) x< 50 OR PRICE < EMA(200) & MACD x< MACD_SIGNAL | slAtr 2.5'],
  ['buy btc 4h when rsi < 30 and mfi < 20, or cci < -200 and price above vwap',
    'BTC/USDT 4h long 10% | in RSI(14) < 30 & MFI(14) < 20 OR CCI(20) < -200 & PRICE > VWAP | slAtr 2 tpR 2'],
  ['buy btc 1h when price > ema 50, volume > average, and rsi < 60 or stochastic < 50',
    'BTC/USDT 1h long 10% | in PRICE > EMA(50) & VOLUME > VOLUME_SMA(20) & RSI(14) < 60 OR PRICE > EMA(50) & VOLUME > VOLUME_SMA(20) & STOCHASTIC_K(14,3,3) < 50 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30 or stochastic < 20 or williams r < -90, but not when price is below ema 200, exit when rsi > 60',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE >= EMA(200) OR STOCHASTIC_K(14,3,3) < 20 & PRICE >= EMA(200) OR WILLIAMS_R(14) < -90 & PRICE >= EMA(200) | out RSI(14) > 60'],
  ['sell eth 1h when rsi > 70, no shorts while the 4h trend is up',
    'ETH/USDT 1h short 10% | in RSI(14) > 70 & EMA(50)@4h <= EMA(200)@4h | slAtr 2 tpR 2'],
  ['buy btc 1h when macd crosses up, provided rsi is below 60',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & RSI(14) < 60 | slAtr 2 tpR 2'],
  ['buy sol 30m if rsi crosses back up through 30 from below',
    'SOL/USDT 30m long 10% | in RSI(14) x> 30 | slAtr 2 tpR 2'],
  ['buy sol 30m when price climbs from below the 50 ema',
    'SOL/USDT 30m long 10% | in PRICE x> EMA(50) | slAtr 2 tpR 2'],
  ['buy btc 1h when macd line crosses up through the signal line',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy btc 1h when macd goes bullish',
    'BTC/USDT 1h long 10% | in MACD_HISTOGRAM x> 0 | slAtr 2 tpR 2'],
  ['buy btc 1h if btc loses 6% within 48 hours, sell after 5 days, stop 8%',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(48) < -6 | out TIME_SINCE_ENTRY >= 432000 | sl% 8'],
  ['buy btc 1h when price has pumped more than 4% over the past 6 hours',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(6) > 4 | slAtr 2 tpR 2'],
  ['buy btc 1h when volume exceeds 3x its average',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,3) | slAtr 2 tpR 2'],
  ['short btc 4h when a bearish engulfing candle prints, tp 5% sl 2%',
    'BTC/USDT 4h short 10% | in BEARISH_ENGULFING = 1 | sl% 2 tp% 5'],
  ['buy btc 1h when rsi < 30, take a break after 3 back-to-back losses',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | maxConsecutiveLosses 3 slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, only trade monday through friday',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['buy btc 1h when rsi < 30, trade only in the london session',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"sessions":["LONDON"]}]'],
  ['buy btc 1h when rsi < 30, trail the stop 6%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trail% 6'],
  ['buy btc 1h when rsi < 30, 6% trailing',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trail% 6'],
  ['i have about 750 usd, conservative sol strategy please',
    'SOL/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 maxPositionSizeUSD 750 risk% 0.5 slAtr 3'],
  ['got 2k to trade, aggressive btc momentum',
    'BTC/USDT 1h long risk | in !EMA(50)@4h > EMA(200)@4h & RSI(14) > 55 & MACD_HISTOGRAM > 0 & ADX(14) > 20 & VOLUME > VOLUME_SMA(20,1.2) score 3 | out PRICE < EMA(50) | maxPositionSizeUSD 2000 risk% 2 slAtr 2.5'],
  ['btc 4h pe golden cross pe kharido, 3% stop loss rakho, 10% profit pe nikal jao',
    'BTC/USDT 4h long 10% | in SMA(50) x> SMA(200) | sl% 3 tp% 10'],
  ['eth 1h jab rsi 28 se neeche ho lekin price 200 ema se upar ho tab buy karo',
    'ETH/USDT 1h long 10% | in RSI(14) < 28 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['btc 15m pe jab volume average se 3 guna ho aur close open se upar ho to kharido',
    'BTC/USDT 15m long 10% | in VOLUME > VOLUME_SMA(20,3) & PRICE > PRICE.open | slAtr 2 tpR 2'],
  ['buy btc when 30m macd crosses up and 4h ema 50 > 4h ema 200, stop 2 atr target 3r',
    'BTC/USDT 30m long 10% | in MACD x> MACD_SIGNAL & EMA(50)@4h > EMA(200)@4h | slAtr 2 tpR 3'],
  ['hourly rsi over 55 plus 5m close above 5m ema 20, go long eth, sl 0.8% tp 1.6%',
    'ETH/USDT 5m long 10% | in RSI(14)@1h > 55 & PRICE > EMA(20) | sl% 0.8 tp% 1.6'],
  ['buy btc 1h when rsi < 30, sl 3%, cash out 40% at 1.5R and the remainder at 3R',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 40@4.5/60@9 sl% 3'],
  ['buy btc 1h when rsi < 30, sl 2%, sell half at 2R and let the rest run with a 4% trail',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 50@4t4 sl% 2'],
  ['buy btc 1h when rsi < 30 or stochastic < 20, and price above ema 200, sl 2 tp 4',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) OR STOCHASTIC_K(14,3,3) < 20 & PRICE > EMA(200) | sl% 2 tp% 4'],
  ['buy btc 1h when rsi < 30 and price above ema 200, or macd crosses up, sl 2 tp 4',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) OR MACD x> MACD_SIGNAL | sl% 2 tp% 4'],
  ['buy btc 1h when rsi < 30 or macd crosses up and price above ema 200, sl 2 tp 4',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 OR MACD x> MACD_SIGNAL & PRICE > EMA(200) | sl% 2 tp% 4'],
  ['buy btc 1h when price above ema 200, and rsi < 30 or stochastic < 20, sl 2',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200) & RSI(14) < 30 OR PRICE > EMA(200) & STOCHASTIC_K(14,3,3) < 20 | sl% 2'],
  ['buy btc 1h when rsi < 30, exit when rsi > 70 or macd crosses down, and price below ema 20',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 & PRICE < EMA(20) OR MACD x< MACD_SIGNAL & PRICE < EMA(20)'],
  ['buy btc 1h when rsi < 30, exit when rsi > 70 and price below ema 20, or after 2 days',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 & PRICE < EMA(20) OR TIME_SINCE_ENTRY >= 172800'],
  ['buy btc 1h if either rsi < 30 or cci < -100, but price must be above ema 200',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) OR CCI(20) < -100 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30 or mfi < 20, plus adx > 20, plus volume above average',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & ADX(14) > 20 & VOLUME > VOLUME_SMA(20) OR MFI(14) < 20 & ADX(14) > 20 & VOLUME > VOLUME_SMA(20) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, or stochastic < 20, and price above ema 200',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) OR STOCHASTIC_K(14,3,3) < 20 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30 or stochastic < 20 or cci < -100, and price above ema 200 and adx < 25',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) & ADX(14) < 25 OR STOCHASTIC_K(14,3,3) < 20 & PRICE > EMA(200) & ADX(14) < 25 OR CCI(20) < -100 & PRICE > EMA(200) & ADX(14) < 25 | slAtr 2 tpR 2'],
  ['momentum strategy eth daily, aggressive',
    'ETH/USDT 1d long risk | in !EMA(50)@1w > EMA(200)@1w & RSI(14) > 55 & MACD_HISTOGRAM > 0 & ADX(14) > 20 & VOLUME > VOLUME_SMA(20,1.2) score 3 | out PRICE < EMA(50) | risk% 2 slAtr 2.5'],
  ['BTC 4h turtle but with 2% risk and only longs',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 2 slAtr 3'],
  ['buy eth 4h when price bounces off the 50 ema with a hammer, exit below the 50 ema, 2 atr stop',
    'ETH/USDT 4h long 10% | in PRICE.low <= EMA(50) & PRICE > EMA(50) & HAMMER = 1 | out PRICE < EMA(50) | slAtr 2'],
  ['buy btc 1h when price bounces off ema 200',
    'BTC/USDT 1h long 10% | in PRICE.low <= EMA(200) & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['short btc 1h when price rejects the 200 ema',
    'BTC/USDT 1h short 10% | in PRICE.high >= EMA(200) & PRICE < EMA(200) | slAtr 2 tpR 2'],
  ['buy btc on a golden cross 4h, exit on death cross',
    'BTC/USDT 4h long 10% | in SMA(50) x> SMA(200) | out SMA(50) x< SMA(200)'],
  ['buy btc 4h when golden cross happens',
    'BTC/USDT 4h long 10% | in SMA(50) x> SMA(200) | slAtr 2 tpR 2'],
  ['short eth 4h on death cross',
    'ETH/USDT 4h short 10% | in SMA(50) x< SMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when macd crosses up, exit when macd crosses down',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL | out MACD x< MACD_SIGNAL'],
  ['buy btc 1h when rsi < 40, don\'t buy if price is below ema 200',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 & PRICE >= EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 40 but not when adx > 40',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 & ADX(14) <= 40 | slAtr 2 tpR 2'],
  ['buy btc 1h when macd crosses up unless rsi > 70',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & RSI(14) <= 70 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi crossing up from below 20',
    'BTC/USDT 1h long 10% | in RSI(14) x> 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi crosses up from below 30',
    'BTC/USDT 1h long 10% | in RSI(14) x> 30 | slAtr 2 tpR 2'],
  ['buy btc 1h when stochastic is crossing up from below 20',
    'BTC/USDT 1h long 10% | in STOCHASTIC_K(14,3,3) x> 20 | slAtr 2 tpR 2'],
  ['buy btc 15m when price drops 5% in 24 hours, stop 3%',
    'BTC/USDT 15m long 10% | in CHANGE_PCT(96) < -5 | sl% 3'],
  ['buy btc 1h when price drops 5% in 24 hours',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(24) < -5 | slAtr 2 tpR 2'],
  ['buy btc 4h when price is down 8% in 2 days',
    'BTC/USDT 4h long 10% | in CHANGE_PCT(12) < -8 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, sell after 2 days',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 172800'],
  ['buy btc 1h when volume is 3x average and close > open',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,3) & PRICE > PRICE.open | slAtr 2 tpR 2'],
  ['buy btc 1h when candle is bullish engulfing',
    'BTC/USDT 1h long 10% | in BULLISH_ENGULFING = 1 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, max 3 losses in a row',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | maxConsecutiveLosses 3 slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, only trade weekdays',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['buy btc 1h when rsi < 30, only london session',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"sessions":["LONDON"]}]'],
  ['buy btc 1h when rsi < 30, trail 10%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trail% 10'],
  ['btc 1h pe rsi 30 se neeche jaye to kharido, 3% stop loss lagao aur 9% pe profit lo',
    'BTC/USDT 1h long 10% | in RSI(14) x< 30 | sl% 3 tp% 9'],
  ['i have 500 dollars, make a low risk bot for bitcoin',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 maxPositionSizeUSD 500 risk% 0.5 slAtr 3'],
  ['buy btc when 1h rsi above 50 and 5m rsi crosses above 30',
    'BTC/USDT 5m long 10% | in RSI(14)@1h > 50 & RSI(14) x> 30 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, stop 2%, sell half at 2R and trail the rest',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 50@4t2 sl% 2'],
  ['buy btc 1h when rsi < 30, stop 2%, sell half at 2R and trail the rest by 3%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 50@4t3 sl% 2'],
  ['buy eth 15m when macd crosses up or rsi crosses above 30, and adx > 25, sl 1%',
    'ETH/USDT 15m long 10% | in MACD x> MACD_SIGNAL & ADX(14) > 25 OR RSI(14) x> 30 & ADX(14) > 25 | sl% 1'],
  ['long sol 1h if price > 200 ema, and either rsi < 35 or mfi < 25',
    'SOL/USDT 1h long 10% | in PRICE > EMA(200) & RSI(14) < 35 OR PRICE > EMA(200) & MFI(14) < 25 | slAtr 2 tpR 2'],
  ['buy btc 4h when supertrend is bullish and adx > 20, or rsi < 25',
    'BTC/USDT 4h long 10% | in PRICE > SUPERTREND(10,3) & ADX(14) > 20 OR RSI(14) < 25 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30 or cci < -100, and volume is above average, and price above vwap',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & VOLUME > VOLUME_SMA(20) & PRICE > VWAP OR CCI(20) < -100 & VOLUME > VOLUME_SMA(20) & PRICE > VWAP | slAtr 2 tpR 2'],
  ['short eth 1h when rsi > 70 or stochastic > 80, and price below ema 200, sl 2%',
    'ETH/USDT 1h short 10% | in RSI(14) > 70 & PRICE < EMA(200) OR STOCHASTIC_K(14,3,3) > 80 & PRICE < EMA(200) | sl% 2'],
  ['buy btc 1h when price above ema 50 and price above ema 200, or rsi < 20, stop 3%',
    'BTC/USDT 1h long 10% | in PRICE > EMA(50) & PRICE > EMA(200) OR RSI(14) < 20 | sl% 3'],
  ['buy btc 1h when (rsi < 30 or mfi < 20) and adx > 20',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & ADX(14) > 20 OR MFI(14) < 20 & ADX(14) > 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when adx > 20 and (rsi < 30 or mfi < 20)',
    'BTC/USDT 1h long 10% | in ADX(14) > 20 & RSI(14) < 30 OR ADX(14) > 20 & MFI(14) < 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when adx > 20 and either rsi < 30 or mfi < 20',
    'BTC/USDT 1h long 10% | in ADX(14) > 20 & RSI(14) < 30 OR ADX(14) > 20 & MFI(14) < 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30 or mfi < 20 while adx > 20',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & ADX(14) > 20 OR MFI(14) < 20 & ADX(14) > 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, or mfi < 20 and adx > 20',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 OR MFI(14) < 20 & ADX(14) > 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30 or mfi < 20 but only if price is above 200 ema',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) OR MFI(14) < 20 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30 or mfi < 20, stop 2%, and price above ema 200',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) OR MFI(14) < 20 & PRICE > EMA(200) | sl% 2'],
  ['buy btc 1h when rsi < 30, mfi < 20 or cci < -100, and price above ema 200',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) OR MFI(14) < 20 & PRICE > EMA(200) OR CCI(20) < -100 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 40, exit when rsi > 70, or price below ema 50 and macd crosses down',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 | out RSI(14) > 70 OR PRICE < EMA(50) & MACD x< MACD_SIGNAL'],
  ['buy btc 1h when rsi < 40, exit when either rsi > 70 or stochastic > 80, and price above upper bollinger',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 | out RSI(14) > 70 & PRICE > BOLLINGER_UPPER(20,2) OR STOCHASTIC_K(14,3,3) > 80 & PRICE > BOLLINGER_UPPER(20,2)'],
  ['buy btc 1h when rsi < 40. sell when macd crosses down or rsi > 75, but only if price is above ema 20',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 | out MACD x< MACD_SIGNAL & PRICE > EMA(20) OR RSI(14) > 75 & PRICE > EMA(20)'],
  ['buy btc 1h when price above 200 ema, rsi < 40 or macd crosses up, and volume above average',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200) & RSI(14) < 40 & VOLUME > VOLUME_SMA(20) OR PRICE > EMA(200) & MACD x> MACD_SIGNAL & VOLUME > VOLUME_SMA(20) | slAtr 2 tpR 2'],
  ['buy btc 1h when a golden cross forms',
    'BTC/USDT 1h long 10% | in SMA(50) x> SMA(200) | slAtr 2 tpR 2'],
  ['long btc daily on the 50/200 golden cross, get out on the death cross',
    'BTC/USDT 1d long 10% | in SMA(50) x> SMA(200) | out SMA(50) x< SMA(200)'],
  ['buy btc 4h when we get a golden cross and rsi > 50',
    'BTC/USDT 4h long 10% | in SMA(50) x> SMA(200) & RSI(14) > 50 | slAtr 2 tpR 2'],
  ['buy eth 4h when 50 and 200 ema golden cross',
    'ETH/USDT 4h long 10% | in EMA(50) x> EMA(200) | slAtr 2 tpR 2'],
  ['buy eth when there is a golden cross on the 4h chart',
    'ETH/USDT 4h long 10% | in SMA(50) x> SMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when golden cross of 20 and 50 ema',
    'BTC/USDT 1h long 10% | in EMA(20) x> EMA(50) | slAtr 2 tpR 2'],
  ['buy btc 1h when macd is crossing up',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy btc 1h when macd line crosses over signal line, sell when it crosses back down',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL | out MACD x< MACD_SIGNAL'],
  ['buy btc 1h when bullish macd crossover',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy btc 1h on a macd cross up with rsi > 50',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & RSI(14) > 50 | slAtr 2 tpR 2'],
  ['short btc 1h when macd crosses down',
    'BTC/USDT 1h short 10% | in MACD x< MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy btc 1h when macd turns up',
    'BTC/USDT 1h long 10% | in MACD_HISTOGRAM x> 0 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 35, but never when price is under the 200 ema',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & PRICE >= EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 35 and don\'t enter if volume is below average',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & VOLUME >= VOLUME_SMA(20) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 35. do not trade when adx is under 15',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & ADX(14) >= 15 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 35, skip if macd histogram is negative, stop 2%',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & MACD_HISTOGRAM >= 0 | sl% 2'],
  ['buy btc 1h when rsi < 35, except when price is below ema 200, exit when rsi > 60',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & PRICE >= EMA(200) | out RSI(14) > 60'],
  ['buy btc 1h when rsi < 35, avoid entries when adx > 40 or atr percentile above 90',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & ADX(14) <= 40 & ATR_PERCENTILE(14,100) <= 90 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 35, not if there is a bearish divergence',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & RSI_DIVERGENCE(14,30) > -1 | slAtr 2 tpR 2'],
  ['buy btc 1h when price crosses above ema 50 and rsi is not overbought',
    'BTC/USDT 1h long 10% | in PRICE x> EMA(50) & RSI(14) <= 70 | slAtr 2 tpR 2'],
  ['buy btc 1h when price crosses above ema 50, no longs if rsi above 70',
    'BTC/USDT 1h long 10% | in PRICE x> EMA(50) & RSI(14) <= 70 | slAtr 2 tpR 2'],
  ['buy btc 1h when price crosses above ema 50, no trades while adx below 20, sl 2%',
    'BTC/USDT 1h long 10% | in PRICE x> EMA(50) & ADX(14) >= 20 | sl% 2'],
  ['don\'t buy btc 1h when rsi > 70, buy when macd crosses up',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & RSI(14) <= 70 | slAtr 2 tpR 2'],
  ['short sol 1h when rsi > 70, don\'t short if price is above ema 200',
    'SOL/USDT 1h short 10% | in RSI(14) > 70 & PRICE <= EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when stoch rsi k crosses up from under 20',
    'BTC/USDT 1h long 10% | in STOCH_RSI_K(14,14,3,3) x> 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi comes back up from below 30',
    'BTC/USDT 1h long 10% | in RSI(14) x> 30 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi turns up from below 25',
    'BTC/USDT 1h long 10% | in RSI(14) x> 25 | slAtr 2 tpR 2'],
  ['buy btc 1h when price crosses the 200 ema from below',
    'BTC/USDT 1h long 10% | in PRICE x> EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when price breaks up through ema 50 from below',
    'BTC/USDT 1h long 10% | in PRICE x> EMA(50) | slAtr 2 tpR 2'],
  ['short btc 1h when rsi crosses down from above 70',
    'BTC/USDT 1h short 10% | in RSI(14) x< 70 | slAtr 2 tpR 2'],
  ['short btc 1h when rsi drops from above 70',
    'BTC/USDT 1h short 10% | in RSI(14) x< 70 | slAtr 2 tpR 2'],
  ['buy btc 1h when mfi rises from under 20',
    'BTC/USDT 1h long 10% | in MFI(14) x> 20 | slAtr 2 tpR 2'],
  ['buy btc 5m if it dumps more than 3% in an hour',
    'BTC/USDT 5m long 10% | in CHANGE_PCT(12) < -3 | slAtr 2 tpR 2'],
  ['buy sol 4h when price falls 10% within 3 days, stop 5%',
    'SOL/USDT 4h long 10% | in CHANGE_PCT(18) < -10 | sl% 5'],
  ['buy btc 1h when price is down 5% over the last 24h',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(24) < -5 | slAtr 2 tpR 2'],
  ['buy btc 1h when price has dropped by 4% in the last 12 hours',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(12) < -4 | slAtr 2 tpR 2'],
  ['buy btc daily when price loses 10% in a week',
    'BTC/USDT 1d long 10% | in CHANGE_PCT(7) < -10 | slAtr 2 tpR 2'],
  ['short btc 1h when price pumps 6% in 24h',
    'BTC/USDT 1h short 10% | in CHANGE_PCT(24) > 6 | slAtr 2 tpR 2'],
  ['buy btc 15m when -3% in 4 hours',
    'BTC/USDT 15m long 10% | in CHANGE_PCT(16) < -3 | slAtr 2 tpR 2'],
  ['buy btc 1h when 24h change below -5%',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(24) < -5 | slAtr 2 tpR 2'],
  ['buy btc 1h when price drops 2% in 3 candles',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(3) < -2 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, close the trade after 48 hours',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 172800'],
  ['buy btc 1h when rsi < 30, hold for 2 days',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 172800'],
  ['buy btc 1h when rsi < 30, get out after a day',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 86400'],
  ['buy btc 1h when rsi < 30, exit after two days or when rsi > 65',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 172800 OR RSI(14) > 65'],
  ['buy btc 1h when rsi < 30 and hold 12 hours max',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 43200'],
  ['buy btc 1h when rsi < 30, sell after 36h',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out TIME_SINCE_ENTRY >= 129600'],
  ['buy btc 1h when volume is 3 times the average',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,3) | slAtr 2 tpR 2'],
  ['buy btc 1h when volume at least 2x its 50 period average',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(50,2) | slAtr 2 tpR 2'],
  ['buy btc 1h when volume more than double the average and rsi > 50',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,2) & RSI(14) > 50 | slAtr 2 tpR 2'],
  ['buy btc 1h when volume triple the average',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,3) | slAtr 2 tpR 2'],
  ['buy btc 1h when volume surges to 4x normal average',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,4) | slAtr 2 tpR 2'],
  ['buy btc 1h when volume > 2.5x avg',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,2.5) | slAtr 2 tpR 2'],
  ['buy btc 1h when candle closes as a bullish engulfing',
    'BTC/USDT 1h long 10% | in BULLISH_ENGULFING = 1 | slAtr 2 tpR 2'],
  ['buy btc 1h when we see a bullish engulfing candle above the 200 ema',
    'BTC/USDT 1h long 10% | in BULLISH_ENGULFING = 1 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when there\'s a hammer candle and rsi < 40',
    'BTC/USDT 1h long 10% | in HAMMER = 1 & RSI(14) < 40 | slAtr 2 tpR 2'],
  ['buy btc 1h when the last candle is a hammer',
    'BTC/USDT 1h long 10% | in HAMMER = 1 | slAtr 2 tpR 2'],
  ['short btc 1h when candle is a shooting star',
    'BTC/USDT 1h short 10% | in SHOOTING_STAR = 1 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, stop trading after 4 straight losses',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | maxConsecutiveLosses 4 slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, no more than 2 consecutive losses',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | maxConsecutiveLosses 2 slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, pause after three losses in a row',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | maxConsecutiveLosses 3 slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, if 3 losses in a row stop trading',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | maxConsecutiveLosses 3 slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, max 5 losing trades in a row, sl 1%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | maxConsecutiveLosses 5 sl% 1'],
  ['buy btc 1h when rsi < 30, monday to friday only',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['buy btc 1h when rsi < 30, don\'t trade weekends',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['buy btc 1h when rsi < 30, weekdays only please',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['buy btc 1h when rsi < 30, mon-fri',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['buy btc 1h when rsi < 30, only on weekdays during new york session',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"sessions":["NEW_YORK"],"daysOfWeek":[1,2,3,4,5]}]'],
  ['buy btc 1h when rsi < 30, only trade london hours',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"sessions":["LONDON"]}]'],
  ['buy btc 1h when rsi < 30, only during the asian session',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"sessions":["TOKYO"]}]'],
  ['buy btc 1h when rsi < 30, trade the ny session only',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"sessions":["NEW_YORK"]}]'],
  ['buy btc 15m in london session when rsi < 30',
    'BTC/USDT 15m long 10% | in RSI(14) < 30 | slAtr 2 tpR 2 | [{"sessions":["LONDON"]}]'],
  ['buy btc 1h when rsi < 30, trail by 5%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trail% 5'],
  ['buy btc 1h when rsi < 30 with a 4% trail',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trail% 4'],
  ['buy btc 1h when rsi < 30, trailing 3%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trail% 3'],
  ['buy btc 1h when rsi < 30, trail it 2 atr',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trailAtr 2'],
  ['buy btc 1h when rsi < 30, let it trail 8%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | trail% 8'],
  ['eth pe 4h mein macd upar cross kare to kharido, 2% stop loss lagao aur 6% profit pe becho',
    'ETH/USDT 4h long 10% | in MACD x> MACD_SIGNAL | sl% 2 tp% 6'],
  ['btc 15m pe jab rsi 25 se neeche jaye to buy karo, 5% profit ho to bech do, 2% loss pe nikal jao',
    'BTC/USDT 15m long 10% | in RSI(14) x< 25 | sl% 2 tp% 5'],
  ['mere paas 300 dollar hai, sol ke liye safe strategy banao',
    'SOL/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 maxPositionSizeUSD 300 risk% 0.5 slAtr 3'],
  ['btc 1h me rsi 35 se neeche ho aur price 200 ema se upar ho tab kharido, 4% profit book karo, 2% stop loss',
    'BTC/USDT 1h long 10% | in RSI(14) < 35 & PRICE > EMA(200) | sl% 2 tp% 4'],
  ['btc 4h jab golden cross ho to kharido, death cross pe becho',
    'BTC/USDT 4h long 10% | in SMA(50) x> SMA(200) | out SMA(50) x< SMA(200)'],
  ['i\'ve got $1000, build me an aggressive sol bot',
    'SOL/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | maxPositionSizeUSD 1000 risk% 2 slAtr 3'],
  ['my budget is 250 usd, safe eth strategy',
    'ETH/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 maxPositionSizeUSD 250 risk% 0.5 slAtr 3'],
  ['with a capital of $2000 make a btc trend strategy',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | maxPositionSizeUSD 2000 risk% 1.5 slAtr 3'],
  ['I only have 100 bucks, simple btc bot please',
    'BTC/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | maxPositionSizeUSD 100 risk% 1.5 slAtr 3'],
  ['buy btc when 4h price above 200 ema and 15m macd crosses up',
    'BTC/USDT 15m long 10% | in PRICE@4h > EMA(200)@4h & MACD x> MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy btc when the 1d trend is up and 1h rsi crosses above 40',
    'BTC/USDT 1h long 10% | in EMA(50)@1d > EMA(200)@1d & RSI(14) x> 40 | slAtr 2 tpR 2'],
  ['buy eth when 15m rsi < 30 and 4h rsi > 50',
    'ETH/USDT 15m long 10% | in RSI(14) < 30 & RSI(14)@4h > 50 | slAtr 2 tpR 2'],
  ['buy btc if the daily close is above the daily 50 sma and hourly rsi drops below 35',
    'BTC/USDT 1h long 10% | in PRICE@1d > SMA(50)@1d & RSI(14) x< 35 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, stop 1.5%, take 50% off at 1R and the rest at 3R',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 50@1.5/50@4.5 sl% 1.5'],
  ['buy btc 1h when rsi < 30, stop 2%, take a third at 1R, a third at 2R and trail the rest by 2%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 33.33@2/33.33@4t2 sl% 2'],
  ['short btc 1h when price gets rejected at the 50 ema',
    'BTC/USDT 1h short 10% | in PRICE.high >= EMA(50) & PRICE < EMA(50) | slAtr 2 tpR 2'],
  ['short btc 1h when price rejects vwap and rsi > 60',
    'BTC/USDT 1h short 10% | in PRICE.high >= VWAP & PRICE < VWAP & RSI(14) > 60 | slAtr 2 tpR 2'],
  ['buy btc 4h when price finds support at the 200 ema',
    'BTC/USDT 4h long 10% | in PRICE.low <= EMA(200) & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 4h when price bounces from the lower bollinger band',
    'BTC/USDT 4h long 10% | in PRICE.low <= BOLLINGER_LOWER(20,2) & PRICE > BOLLINGER_LOWER(20,2) | slAtr 2 tpR 2'],
  ['buy btc 4h when price touches ema 50 and closes green',
    'BTC/USDT 4h long 10% | in PRICE.low <= EMA(50) & PRICE.high >= EMA(50) & PRICE > PRICE.open | slAtr 2 tpR 2'],
  ['buy btc 1h when price holds above the 50 ema and rsi < 45',
    'BTC/USDT 1h long 10% | in PRICE > EMA(50) & RSI(14) < 45 | slAtr 2 tpR 2'],
  ['buy btc 1h when price crosses above ema 50 and rsi not above 70',
    'BTC/USDT 1h long 10% | in PRICE x> EMA(50) & RSI(14) <= 70 | slAtr 2 tpR 2'],
  ['buy btc when rsi<30, take profit 4%, 2% stop loss',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | sl% 2 tp% 4'],
  ['buy btc when rsi<30, tp 6%, 2% sl, 3% trailing stop',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | sl% 2 tp% 6 trail% 3'],
  ['buy btc 1h when price above 200 ema, rsi < 40 or macd crosses up',
    'BTC/USDT 1h long 10% | in PRICE > EMA(200) & RSI(14) < 40 OR PRICE > EMA(200) & MACD x> MACD_SIGNAL | slAtr 2 tpR 2'],
  ['buy btc 1h when volume 3 times higher than average',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,3) | slAtr 2 tpR 2'],
  ['btc 4h me golden cross hote hi buy karo, bearish engulfing pe becho',
    'BTC/USDT 4h long 10% | in SMA(50) x> SMA(200) | out BEARISH_ENGULFING = 1'],
  ['buy btc 1h when the 9 and 21 ema cross',
    'BTC/USDT 1h long 10% | in EMA(9) x> EMA(21) | slAtr 2 tpR 2'],
  ['buy btc 1h on a cross of the 9 and 21 ema',
    'BTC/USDT 1h long 10% | in EMA(9) x> EMA(21) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, stop 2%, sell 25% at 1R, 25% at 2R and trail the rest by 1.5%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | ladder 25@2/25@4t1.5 sl% 2'],
  ['buy btc 1h when rsi < 30 or stoch < 20, and price above ema 200, but don\'t buy if adx > 40',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & PRICE > EMA(200) & ADX(14) <= 40 OR STOCHASTIC_K(14,3,3) < 20 & PRICE > EMA(200) & ADX(14) <= 40 | slAtr 2 tpR 2'],
  ['buy btc 1h when price above the 50 ema, don\'t buy when rsi > 70 or volume below average',
    'BTC/USDT 1h long 10% | in PRICE > EMA(50) & RSI(14) <= 70 & VOLUME >= VOLUME_SMA(20) | slAtr 2 tpR 2'],
  ['buy btc 1h when price above the 50 ema unless rsi > 70 and adx > 40',
    'BTC/USDT 1h long 10% | in PRICE > EMA(50) & RSI(14) <= 70 OR PRICE > EMA(50) & ADX(14) <= 40 | slAtr 2 tpR 2'],
  ['buy btc 1h unless rsi is above 70 when macd crosses up',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & RSI(14) <= 70 | slAtr 2 tpR 2'],
  ['buy btc 1h when ema 20 crosses above ema 50 and not when price is below the 200 ema, stop 2 atr',
    'BTC/USDT 1h long 10% | in EMA(20) x> EMA(50) & PRICE >= EMA(200) | slAtr 2'],
  ['buy btc 1h when rsi < 30, don\'t sell until rsi > 70',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70'],
  ['buy btc 1h when rsi < 30, never sell before rsi is above 60, stop 2%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 60 | sl% 2'],
  ['buy btc 1h when rsi < 30, exit when rsi > 70 unless adx > 40',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 & ADX(14) <= 40'],
  ['buy btc 1h when rsi < 30, exit when rsi > 70 or macd crosses down unless adx > 40',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 & ADX(14) <= 40 OR MACD x< MACD_SIGNAL & ADX(14) <= 40'],
  ['buy btc 1h when rsi < 30, exit when rsi > 70, don\'t buy if adx > 40',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 & ADX(14) <= 40 | out RSI(14) > 70'],
  ['buy btc 1h when rsi < 30. exit when rsi > 70 but not when price is above upper bollinger',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 & PRICE <= BOLLINGER_UPPER(20,2)'],
  ['buy btc 1h when rsi < 40. only if price is above the 200 ema',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 40. price must be above the 200 ema. stop 2%',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 & PRICE > EMA(200) | sl% 2'],
  ['buy btc 1h when rsi < 40. also volume must be above average',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 & VOLUME > VOLUME_SMA(20) | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 40 and price not below ema 200',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 & PRICE >= EMA(200) | slAtr 2 tpR 2'],
  ['buy btc 1h when no bearish divergence and rsi < 40',
    'BTC/USDT 1h long 10% | in RSI_DIVERGENCE(14,30) > -1 & RSI(14) < 40 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 40 with no stop loss, exit when rsi > 60',
    'BTC/USDT 1h long 10% | in RSI(14) < 40 | out RSI(14) > 60'],
  ['buy btc 1h when macd crosses up, avoid when rsi is overbought',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & RSI(14) <= 70 | slAtr 2 tpR 2'],
  ['buy btc 1h when macd crosses up. No new trades if price is below vwap.',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & PRICE >= VWAP | slAtr 2 tpR 2'],
  ['short btc 1h when macd crosses down, not when rsi is oversold',
    'BTC/USDT 1h short 10% | in MACD x< MACD_SIGNAL & RSI(14) >= 30 | slAtr 2 tpR 2'],
  ['buy btc 1h when macd crosses up, stay out if adx < 20',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & ADX(14) >= 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when macd crosses up, ignore signals when volume is below average',
    'BTC/USDT 1h long 10% | in MACD x> MACD_SIGNAL & VOLUME >= VOLUME_SMA(20) | slAtr 2 tpR 2'],
  ['buy btc 1h when price crosses above ema 20, no buying below the 200 ema',
    'BTC/USDT 1h long 10% | in PRICE x> EMA(20) & PRICE >= EMA(200) | slAtr 2 tpR 2'],
  ['go long btc 1h when ema 9 crosses above ema 21 and go short when ema 9 crosses below ema 21, but not when adx < 20',
    'BTC/USDT 1h long 10% | in EMA(9) x> EMA(21) & ADX(14) >= 20 | other in EMA(9) x< EMA(21) & ADX(14) >= 20 | slAtr 2 tpR 2'],
  ['long eth 1h if stochastic is under 20 or williams r below -80, and macd histogram above 0, stop 1.5%, target 4%',
    'ETH/USDT 1h long 10% | in STOCHASTIC_K(14,3,3) < 20 & MACD_HISTOGRAM > 0 OR WILLIAMS_R(14) < -80 & MACD_HISTOGRAM > 0 | sl% 1.5 tp% 4'],
  ['go long sol on the 15m whenever rsi dips under 25 or price tags the lower bollinger band, but only while price is above the 200 ema',
    'SOL/USDT 15m long 10% | in RSI(14) x< 25 & PRICE > EMA(200) OR PRICE.low <= BOLLINGER_LOWER(20,2) & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['enter long btc 4h: ema 20 above ema 50 and adx over 25, or a golden cross',
    'BTC/USDT 4h long 10% | in EMA(20) > EMA(50) & ADX(14) > 25 OR SMA(50) x> SMA(200) | slAtr 2 tpR 2'],
  ['buy bnb 1h when price is above ema 100, and rsi crosses above 40 or macd crosses above zero, sl 3% tp 9%',
    'BNB/USDT 1h long 10% | in PRICE > EMA(100) & RSI(14) x> 40 OR PRICE > EMA(100) & MACD x> 0 | sl% 3 tp% 9'],
  ['sell short btc 15m when rsi > 75 and price above upper bollinger, or bearish engulfing, tp 2% sl 1%',
    'BTC/USDT 15m short 10% | in RSI(14) > 75 & PRICE > BOLLINGER_UPPER(20,2) OR BEARISH_ENGULFING = 1 | sl% 1 tp% 2'],
  ['buy xrp 1h when mfi < 20 or rsi < 25, and also volume above average',
    'XRP/USDT 1h long 10% | in MFI(14) < 20 & VOLUME > VOLUME_SMA(20) OR RSI(14) < 25 & VOLUME > VOLUME_SMA(20) | slAtr 2 tpR 2'],
  ['buy avax 1h when macd crosses up and don\'t buy if rsi is over 75, stop 2 atr',
    'AVAX/USDT 1h long 10% | in MACD x> MACD_SIGNAL & RSI(14) <= 75 | slAtr 2'],
  ['buy link 1h when rsi crosses above 30, but not if price is below the 200 ema, tp 5%',
    'LINK/USDT 1h long 10% | in RSI(14) x> 30 & PRICE >= EMA(200) | tp% 5'],
  ['buy doge 15m after price falls 4% in 6 hours, sell after 12 hours',
    'DOGE/USDT 15m long 10% | in CHANGE_PCT(24) < -4 | out TIME_SINCE_ENTRY >= 43200'],
  ['buy ltc 4h when price rallies 5% in 2 days and volume is 2x average',
    'LTC/USDT 4h long 10% | in CHANGE_PCT(12) > 5 & VOLUME > VOLUME_SMA(20,2) | slAtr 2 tpR 2'],
  ['eth daily breakout strategy, low risk',
    'ETH/USDT 1d long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 risk% 0.5 slAtr 3'],
  ['sol 1h trend following bot, risk 1%, only longs',
    'SOL/USDT 1h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 1 slAtr 3'],
  ['btc 15m scalping, 0.5% risk, both directions',
    'BTC/USDT 15m long risk | in EMA(9) x> EMA(21) & PRICE > SESSION_VWAP & EMA(50)@4h > EMA(200)@4h | out EMA(9) x< EMA(21) | other in EMA(9) x< EMA(21) & PRICE < SESSION_VWAP & EMA(50)@4h < EMA(200)@4h | other out EMA(9) x> EMA(21) | risk% 0.5 slAtr 1.5 tpR 2'],
  ['turtle for eth on the daily, risk 1% per trade, no shorts',
    'ETH/USDT 1d long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | risk% 1 slAtr 3'],
  ['supertrend strategy sol 1h, 3 losses in a row max, weekdays only',
    'SOL/USDT 1h long risk | in PRICE x> SUPERTREND(20,4) | out PRICE < SUPERTREND(20,4) | maxConsecutiveLosses 3 risk% 1.5 slAtr 3 | [{"daysOfWeek":[1,2,3,4,5]}]'],
  ['i got $250 and want a conservative eth bot',
    'ETH/USDT 4h long risk | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | daily% 3 maxPositionSizeUSD 250 risk% 0.5 slAtr 3'],
  ['invest 1000 usd in a btc swing strategy',
    'BTC/USDT 4h long $1000 | in PRICE x> DONCHIAN_HIGH(55) & PRICE > EMA(200) | out PRICE < DONCHIAN_LOW(20) | slAtr 3'],
  ['buy btc 1h when candle is a hammer at the lower bollinger band',
    'BTC/USDT 1h long 10% | in HAMMER = 1 & PRICE.low <= BOLLINGER_LOWER(20,2) | slAtr 2 tpR 2'],
  ['buy btc 1h when price dips to the 50 ema and closes above it',
    'BTC/USDT 1h long 10% | in PRICE.low <= EMA(50) & PRICE > EMA(50) | slAtr 2 tpR 2'],
  ['buy btc 1h when price retests the 200 ema and rsi > 50',
    'BTC/USDT 1h long 10% | in PRICE.low <= EMA(200) & PRICE.high >= EMA(200) & RSI(14) > 50 | slAtr 2 tpR 2'],
  ['buy eth 1h when 9 ema crosses 21 ema, sell when it crosses back, trail 4%',
    'ETH/USDT 1h long 10% | in EMA(9) x> EMA(21) | out EMA(9) x< EMA(21) | trail% 4'],
  ['buy btc 30m when stochastic k crosses above d from below 20',
    'BTC/USDT 30m long 10% | in STOCHASTIC_K(14,3,3) x> STOCHASTIC_D(14,3,3) & STOCHASTIC_K(14,3,3)[1] < 20 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi climbs back above 30',
    'BTC/USDT 1h long 10% | in RSI(14) x> 30 | slAtr 2 tpR 2'],
  ['buy btc 4h when macd histogram flips green and price is above ema 200',
    'BTC/USDT 4h long 10% | in MACD_HISTOGRAM x> 0 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['eth 1h pe rsi 35 se neeche ho ya stochastic 20 se neeche ho, aur price 200 ema se upar ho to kharido',
    'ETH/USDT 1h long 10% | in RSI(14) < 35 & PRICE > EMA(200) OR STOCHASTIC_K(14,3,3) < 20 & PRICE > EMA(200) | slAtr 2 tpR 2'],
  ['btc 1h jab macd neeche cross kare to short karo, sl 2% tp 5%',
    'BTC/USDT 1h short 10% | in MACD x< MACD_SIGNAL | sl% 2 tp% 5'],
  ['sol 4h pe supertrend green ho to kharido aur red ho to becho',
    'SOL/USDT 4h long 10% | in PRICE > SUPERTREND(10,3) | out PRICE < SUPERTREND(10,3)'],
  ['btc ka 4h trend up ho aur 15m rsi 30 se upar cross kare to long lo',
    'BTC/USDT 15m long 10% | in EMA(50)@4h > EMA(200)@4h & RSI(14) x> 30 | slAtr 2 tpR 2'],
  ['buy btc 1h when rsi < 30, cut losses at 3%, take profits at 8%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | sl% 3 tp% 8'],
  ['buy btc 1h when rsi < 30 (stop 2%, target 6%)',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | sl% 2 tp% 6'],
  ['buy btc on 1h, rsi under 30, stop loss 2 percent, take profit 5 percent',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | sl% 2 tp% 5'],
  ['btc 1h buy rsi<30 sell rsi>70 sl 2%',
    'BTC/USDT 1h long 10% | in RSI(14) < 30 | out RSI(14) > 70 | sl% 2'],
  ['buy btc 1h rsi 30 sell rsi 70',
    'BTC/USDT 1h long 10% | in RSI(14) <= 30 | out RSI(14) >= 70'],
  ['buy btc when 5m rsi crosses above 30 while 1h trend is up and 4h trend is up',
    'BTC/USDT 5m long 10% | in RSI(14) x> 30 & EMA(50)@1h > EMA(200)@1h & EMA(50)@4h > EMA(200)@4h | slAtr 2 tpR 2'],
  ['buy btc 1h when price is up 3% in a day but rsi is under 60',
    'BTC/USDT 1h long 10% | in CHANGE_PCT(24) > 3 & RSI(14) < 60 | slAtr 2 tpR 2'],
  ['buy btc 1h when volume is at least three times the average',
    'BTC/USDT 1h long 10% | in VOLUME > VOLUME_SMA(20,3) | slAtr 2 tpR 2'],
  ['buy btc 1h when adx is rising and above 20',
    'BTC/USDT 1h long 10% | in ADX(14) > ADX(14)[1] & ADX(14) > 20 | slAtr 2 tpR 2'],
]

test('other wordings of the same rules compile to the same rules, without a provider', async t => {
  for (const [prompt, expected] of paraphrases) {
    const { data } = await build(t, prompt)
    assert.equal(data.status, 'SUCCESS', `${prompt}: ${JSON.stringify(data)}`)
    assert.equal(data.isAi, false, prompt)
    assert.equal(summary(data.strategy), expected, prompt)
    assert.equal(auditCompiledStrategy(data.strategy), undefined, prompt)
    t.mock.restoreAll()
  }
})

test('an ambiguous grouping is disclosed and a comma settles it', () => {
  const open = compiled('buy btc 1h when rsi < 30 or macd crosses up and price above ema 200')
  assert.match(open.assumptions.join(' '), /is read as \(rsi < 30\) or \(macd crosses up and price above ema 200\)/)
  for (const prompt of ['buy btc 1h when rsi < 30 or macd crosses up, and price above ema 200', 'buy btc 1h when (rsi < 30 or macd crosses up) and price above ema 200', 'buy btc 1h when rsi < 30 and price above ema 200, or macd crosses up']) {
    assert.doesNotMatch(compiled(prompt).assumptions.join(' '), /is read as \(/, prompt)
  }
  assert.match(compiled('buy btc 1h when price above 200 ema, rsi < 40 or macd crosses up').assumptions.join(' '), /together with either/)
})

test('exceptions apply to the side they were written for', () => {
  assert.ok('clarification' in compilePlainEnglish("buy btc 1h when rsi < 30, don't sell if adx > 40"))
  assert.ok('clarification' in compilePlainEnglish('buy btc 1h when macd crosses up unless macd crosses down'))
  assert.ok('clarification' in compilePlainEnglish("don't buy btc when rsi > 70"))
})

test('partial exits in R need a percentage stop, and the nearest exact version is one reply away', async t => {
  for (const prompt of ['buy btc 1h when rsi < 30, stop 2 atr, sell half at 2R and trail the rest by 3%', 'buy btc 1h when rsi < 30, sell half at 2R and trail the rest', 'buy btc 1h when rsi < 30, 2 atr stop, close half at 1.5R, trail the runner']) {
    const { data } = await build(t, prompt)
    assert.equal(data.status, 'NEEDS_CLARIFICATION', prompt)
    assert.match(data.clarificationMessage, /exact only with a percentage stop.*nearest version/)
    t.mock.restoreAll()
    const accepted = await build(t, 'yes', { extra: { pendingStrategy: data.pendingStrategy } })
    assert.equal(accepted.data.status, 'SUCCESS', `${prompt}: ${JSON.stringify(accepted.data)}`)
    const risk = accepted.data.strategy.riskParameters
    assert.equal(risk.stopLossPercentage, 2, prompt)
    assert.equal(risk.stopLossAtrMultiple, undefined, prompt)
    assert.equal(risk.takeProfitLadder[0].allocationPercentage, 50, prompt)
    assert.ok(risk.takeProfitLadder[0].trailingStopPct > 0, prompt)
    t.mock.restoreAll()
  }
})

function withEnvironment(t: TestContext, values: Record<string, string | undefined>) {
  const before = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]))
  const apply = (next: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(next)) if (value === undefined) delete process.env[name]; else process.env[name] = value
  }
  apply(values)
  t.after(() => apply(before))
}

test('without AI, loose requests still build and only unreadable ones get a question', async t => {
  const send = (text: string, address: string, origin = 'http://localhost') => POST(new Request(`${origin}/api/parse-strategy`, {
    method: 'POST', headers: { origin, 'x-forwarded-for': address }, body: JSON.stringify({ text, model: 'groq-gpt-120b' }),
  }))
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const providerCalls = () => upstream.mock.calls.filter(call => String(call.arguments[0]).includes('api.groq.com')).length
  const check = async (address: string, origin?: string) => {
    for (const text of ['momentum strategy eth daily, aggressive', 'BTC 4h turtle but with 2% risk and only longs', 'sol breakout bot 1h']) {
      const response = await send(text, address, origin)
      assert.equal(response.status, 200, text)
      assert.equal((await response.json()).status, 'SUCCESS', text)
    }
    const unread = await send('buy btc 1h when the chart looks sleepy', address, origin)
    assert.equal(unread.status, 200)
    const data = await unread.json()
    assert.equal(data.status, 'NEEDS_CLARIFICATION')
    assert.match(data.clarificationMessage, /AI reader is not available/)
  }
  withEnvironment(t, { AI_REQUESTS_PER_MINUTE: '0', REDIS_URL: undefined, GROQ_API_KEY: 'platform', ANTHROPIC_API_KEY: undefined, CLAUDE_API_KEY: undefined, GEMINI_API_KEY: undefined, GOOGLE_API_KEY: undefined, NODE_ENV: process.env.NODE_ENV })
  await check('10.8.0.1')
  withEnvironment(t, { NODE_ENV: 'production' })
  await check('10.8.0.2', 'https://localhost')
  assert.equal(providerCalls(), 0)
})

test('a provider draft that loses loose wording is repaired once, then used with the loss named', async t => {
  const request = 'buy btc on 1h when rsi < 40 and price bounces nicely around the 50 ema, stop 2%'
  const lossy = compiled('buy btc on 1h when rsi < 40 and price above ema 50, stop 2%').strategy
  const feedback: string[] = []
  const disclosed = await build(t, request, { reply: body => {
    feedback.push(body.messages.at(-1)!.content)
    return completion({ status: 'SUCCESS', strategy: lossy, assumptions: ['1h candles'] })
  } })
  assert.equal(disclosed.calls, 2)
  assert.match(feedback[1], /“bounces.*no rule in the draft represents/)
  assert.equal(disclosed.data.status, 'SUCCESS')
  assert.match(disclosed.data.assumptions.join(' '), /No rule in this draft represents “bounces/)
  t.mock.restoreAll()
  let calls = 0
  const interrupted = await build(t, request, { reply: () => ++calls === 1 ? completion({ status: 'SUCCESS', strategy: lossy }) : Response.json({}, { status: 503 }) })
  assert.match(interrupted.data.assumptions.join(' '), /No rule in this draft represents “bounces/)
  t.mock.restoreAll()
  const faithful = compiled('buy btc on 1h when rsi < 40 and price bounces off the 50 ema, stop 2%').strategy
  const kept = await build(t, request, { reply: () => completion({ status: 'SUCCESS', strategy: faithful }) })
  assert.equal(kept.calls, 1)
  assert.doesNotMatch(kept.data.assumptions.join(' '), /No rule in this draft/)
})

const base = 'Buy BTC on 15m when 20 EMA crosses above 50 EMA and RSI < 60, exit when 20 ema crosses below 50 ema, stop loss 2%, take profit 6%'
const entry = 'EMA(20) x> EMA(50) & RSI(14) < 60'
const exit = 'EMA(20) x< EMA(50)'

test('an edit changes only what it names', async t => {
  const current = compiled(base).strategy
  const edits: Array<[string, string]> = [
    ['make the stop 2 ATR', `BTC/USDT 15m long 10% | in ${entry} | out ${exit} | slAtr 2 tp% 6`],
    ['stop loss 3%', `BTC/USDT 15m long 10% | in ${entry} | out ${exit} | sl% 3 tp% 6`],
    ['add a 4h trend filter', `BTC/USDT 15m long 10% | in ${entry} & EMA(50)@4h > EMA(200)@4h | out ${exit} | sl% 2 tp% 6`],
    ['also short it', `BTC/USDT 15m long 10% | in ${entry} | out ${exit} | other in EMA(20) x< EMA(50) & RSI(14) > 40 | other out EMA(20) x> EMA(50) | sl% 2 tp% 6`],
    ['make it short', `BTC/USDT 15m short 10% | in EMA(20) x< EMA(50) & RSI(14) > 40 | out EMA(20) x> EMA(50) | sl% 2 tp% 6`],
    ['remove the RSI rule', `BTC/USDT 15m long 10% | in EMA(20) x> EMA(50) | out ${exit} | sl% 2 tp% 6`],
    ['switch to ETH', `ETH/USDT 15m long 10% | in ${entry} | out ${exit} | sl% 2 tp% 6`],
    ['use 1h candles', `BTC/USDT 1h long 10% | in ${entry} | out ${exit} | sl% 2 tp% 6`],
    ['change rsi threshold to 50', `BTC/USDT 15m long 10% | in EMA(20) x> EMA(50) & RSI(14) < 50 | out ${exit} | sl% 2 tp% 6`],
    ['change the 20 ema to 9 ema', `BTC/USDT 15m long 10% | in EMA(9) x> EMA(50) & RSI(14) < 60 | out EMA(9) x< EMA(50) | sl% 2 tp% 6`],
    ['take profit 3R instead', `BTC/USDT 15m long 10% | in ${entry} | out ${exit} | sl% 2 tpR 3`],
    ['3x leverage', `BTC/USDT 15m long 10% 3x | in ${entry} | out ${exit} | sl% 2 tp% 6`],
    ['risk 1% per trade', `BTC/USDT 15m long risk | in ${entry} | out ${exit} | risk% 1 sl% 2 tp% 6`],
    ['use $500 per trade', `BTC/USDT 15m long $500 | in ${entry} | out ${exit} | sl% 2 tp% 6`],
    ['exit when rsi > 80', `BTC/USDT 15m long 10% | in ${entry} | out ${exit} OR RSI(14) > 80 | sl% 2 tp% 6`],
    ['remove take profit and add adx above 25', `BTC/USDT 15m long 10% | in ${entry} & ADX(14) > 25 | out ${exit} | sl% 2`],
    ["don't buy if price is below the 200 ema", `BTC/USDT 15m long 10% | in ${entry} & PRICE >= EMA(200) | out ${exit} | sl% 2 tp% 6`],
    ['only trade london session', `BTC/USDT 15m long 10% | in ${entry} | out ${exit} | sl% 2 tp% 6 | [{"sessions":["LONDON"]}]`],
    ['keep everything the same but make the stop 1%', `BTC/USDT 15m long 10% | in ${entry} | out ${exit} | sl% 1 tp% 6`],
  ]
  for (const [prompt, expected] of edits) {
    const { data, calls } = await build(t, prompt, { extra: { currentStrategy: current } })
    assert.equal(data.status, 'SUCCESS', `${prompt}: ${JSON.stringify(data)}`)
    assert.equal(summary(data.strategy), expected, prompt)
    assert.equal(auditCompiledStrategy(data.strategy), undefined, prompt)
    assert.match(data.reasoning, /^Changed: .* Everything else stays the same\./, prompt)
    assert.equal(calls, 0, prompt)
    t.mock.restoreAll()
  }
  assert.ok('clarification' in compilePlainEnglish('remove the macd rule', current))
  assert.ok('clarification' in compilePlainEnglish('increase the stop by 1%', current))
  const fresh = await build(t, 'make me a turtle strategy for eth', { extra: { currentStrategy: current } })
  assert.equal(fresh.data.strategy.instruments[0].symbol, 'ETH/USDT', 'a new request replaces the open strategy')
})

test('a scored strategy keeps an added filter out of the score', () => {
  const { strategy } = compiled('buy btc on 1h when at least 2 of 3: rsi above 50, macd histogram above 0, adx above 20. stop 2%')
  assert.equal(summary(compiled('add a 4h trend filter', strategy).strategy),
    'BTC/USDT 1h long 10% | in RSI(14) > 50 & MACD_HISTOGRAM > 0 & ADX(14) > 20 & !EMA(50)@4h > EMA(200)@4h score 2 | sl% 2')
})

test('questions stay conversational and descriptions become strategies', async t => {
  for (const question of ['what is RSI?', 'how does a grid bot work?', 'should I use 10x leverage?', 'is it good to buy btc when rsi is below 30?', 'rsi kya hota hai',
    'explain the turtle strategy', 'when should I sell my btc?', 'how do I build a strategy here?', 'what is a good strategy for btc?', 'hi', 'thanks']) {
    assert.equal(isBuildRequest(question), false, question)
    const { data } = await build(t, question)
    assert.equal(data.status, 'CONVERSATIONAL', question)
    t.mock.restoreAll()
  }
  assert.equal(isQuestion('when rsi is above 70, sell btc'), false)
  for (const request of ['bollinger squeeze breakout on btc 1h', 'can you make me a sol bot?', 'how about a turtle strategy for eth?', 'eth scalper', 'I want to buy btc when rsi is low']) {
    assert.equal(isBuildRequest(request), true, request)
  }
})

test('unsupported requests explain why and offer an alternative that builds', async t => {
  for (const [prompt, reason] of [
    ['grid bot for sol between 100 and 150 with 10 grids', /resting orders/], ['martingale btc bot', /losing run/], ['arbitrage bot between binance and kraken', /single market pair/],
    ['trade btc on breaking news', /candles only/], ['dca into eth every week', /schedule/],
  ] as const) {
    const { data, calls } = await build(t, prompt)
    assert.equal(data.status, 'NEEDS_CLARIFICATION', prompt)
    assert.match(data.clarificationMessage, reason)
    assert.equal(calls, 0)
    t.mock.restoreAll()
    const accepted = await build(t, 'yes', { extra: { pendingStrategy: data.pendingStrategy } })
    assert.equal(accepted.data.status, 'SUCCESS', `${prompt}: ${JSON.stringify(accepted.data)}`)
    t.mock.restoreAll()
  }
})

test('near-miss provider drafts are repaired only where the meaning is certain', () => {
  const draft = salvageStrategy({
    instruments: ['ETHUSDT'], timeframe: '1H', action: { type: 'long', quantityType: 'risk_percent', quantityValue: '1' },
    entryConditions: [{ left: { type: 'bb_lower', period: '20', stdDev: 2 }, comparator: '>', right: { type: 'close' } }, { left: { type: 'rsi', parameters: { length: 14 } }, comparator: 'cross_above', right: '30' }],
    riskParameters: { stopLossAtrMultiple: '2', takeProfitPercentage: 0, trailingStopPercentage: null }, oppositeSide: null, filters: [{}],
  }) as StrategyDSL
  assert.equal(summary({ ...draft, exitConditions: draft.exitConditions }), 'ETH/USDT 1h long risk | in BOLLINGER_LOWER(20,2) > PRICE & RSI(14) x> 30 | risk% 1 slAtr 2')
  const unclear = salvageStrategy({ timeframe: '1M', entryConditions: [{ left: { type: 'MAGIC_TREND' }, comparator: 'NEAR', right: 'support' }] }) as unknown as { timeframe: string; entryConditions: Array<{ left: { type: string }; comparator: string; right: unknown }> }
  assert.deepEqual([unclear.timeframe, unclear.entryConditions[0].left.type, unclear.entryConditions[0].comparator, unclear.entryConditions[0].right], ['1M', 'MAGIC_TREND', 'NEAR', 'support'])
})

const loose = 'buy btc on 1h when rsi < 30 and the candle looks strong, stop 2%'
const draft = () => ({ ...compiled('buy btc on 1h when rsi < 30 and price above open, stop 2%').strategy })

test('a provider draft that loses a stated rule gets one repair and is then refused', async t => {
  const wrong = { ...draft(), entryConditions: draft().entryConditions.slice(1) }
  const feedback: string[] = []
  const refused = await build(t, loose, { reply: body => {
    feedback.push(body.messages.at(-1)!.content)
    return completion({ status: 'SUCCESS', strategy: wrong })
  } })
  assert.equal(refused.data.status, 'NEEDS_CLARIFICATION')
  assert.equal(refused.calls, 2)
  assert.match(feedback[1], /Use the requested RSI rule/)
  t.mock.restoreAll()
  const accepted = await build(t, loose, { reply: () => completion({ status: 'SUCCESS', strategy: draft(), reasoning: 'It has a high win rate. It buys oversold candles.' }) })
  assert.equal(accepted.data.status, 'SUCCESS', JSON.stringify(accepted.data))
  assert.doesNotMatch(accepted.data.reasoning, /win rate/)
  assert.match(accepted.data.reasoning, /It buys oversold candles/)
})

test('rules that can never match, or that lost their trigger to loose grouping, are not accepted', async t => {
  const stochastic = (offset?: number) => ({ type: 'STOCHASTIC_K' as const, parameters: { period: 14 }, ...(offset ? { offset } : {}) })
  const entries: Array<Array<Omit<Condition, 'id'>>> = [
    [{ left: stochastic(), comparator: 'LESS_THAN', right: 20, logicalOperator: 'AND' }, { left: stochastic(), comparator: 'CROSSES_ABOVE', right: 20 }],
    [{ left: stochastic(), comparator: 'CROSSES_ABOVE', right: 20, logicalOperator: 'OR' }, { left: stochastic(2), comparator: 'LESS_THAN', right: 20 }],
  ]
  for (const entryConditions of entries) {
    const { data } = await build(t, 'buy btc on 1h when the stochastic looks washed out, stop 2%', { reply: () => completion({ status: 'SUCCESS', strategy: { ...draft(), entryConditions } }) })
    assert.equal(data.status, 'NEEDS_CLARIFICATION')
    assert.equal(data.strategy, undefined)
    t.mock.restoreAll()
  }
})

test('the running day or week opens at the last finished close, also in a provider draft', async t => {
  const request = 'buy btc on 1h when price looks strong above the weekly open, stop 2%'
  const weekly = (source: 'open' | 'close') => ({ ...draft(), entryConditions: [{ id: 'a', left: { type: 'PRICE' as const }, comparator: 'GREATER_THAN' as const, right: { type: 'PRICE' as const, source, timeframe: '1w' as const } }] })
  const { data } = await build(t, request, { reply: () => completion({ status: 'SUCCESS', strategy: weekly('open') }) })
  assert.equal(data.status, 'SUCCESS', JSON.stringify(data))
  assert.equal(data.strategy.entryConditions[0].right.source, 'close')
  assert.match(data.assumptions.join(' '), /This week’s open is read as the close of the week before it/)
  const past = alignPeriodOpen("buy btc 1h when price is above last week's open", weekly('open'))
  assert.equal(past.note, undefined)
})

test('an exit on its own changes the open strategy or asks what opens one', async t => {
  const current = compiled(base).strategy
  for (const [request, added] of [['exit my btc long when rsi hits 80', 'RSI(14) >= 80'], ['close my long if macd crosses down', 'MACD x< MACD_SIGNAL'], ['get out of my btc position after 2 days', 'TIME_SINCE_ENTRY >= 172800']] as const) {
    const edited = await build(t, request, { extra: { currentStrategy: current } })
    assert.equal(edited.data.status, 'SUCCESS', `${request}: ${JSON.stringify(edited.data)}`)
    assert.equal(summary(edited.data.strategy), `BTC/USDT 15m long 10% | in ${entry} | out ${exit} OR ${added} | sl% 2 tp% 6`)
    t.mock.restoreAll()
    const alone = await build(t, request)
    assert.equal(alone.data.status, 'NEEDS_CLARIFICATION', request)
    assert.equal(alone.data.strategy, undefined)
    t.mock.restoreAll()
  }
  assert.ok('clarification' in compilePlainEnglish('close my eth short if rsi drops to 25', current))
})

test('chart-level stops and clock times are explained, with a version that builds', async t => {
  for (const [request, reason] of [
    ['btc 4h cci crosses above -100, stop at the lowest low of last 10 candles', /chart level.*not supported/], ['buy btc 1h when rsi < 30, stop below the recent swing low, target 2R', /not supported/],
    ['buy eth at 9am every day', /not at a clock time/], ['buy btc every hour', /not at a clock time/],
  ] as const) {
    const { data } = await build(t, request)
    assert.equal(data.status, 'NEEDS_CLARIFICATION', request)
    assert.match(data.clarificationMessage, reason)
    t.mock.restoreAll()
    const accepted = await build(t, 'yes', { extra: { pendingStrategy: data.pendingStrategy } })
    assert.equal(accepted.data.status, 'SUCCESS', `${request}: ${JSON.stringify(accepted.data)}`)
    t.mock.restoreAll()
  }
})

test('an exit that is true on the entry candle is questioned instead of shipped', async t => {
  for (const request of ['buy btc 1h when rsi < 30, exit when rsi < 40', 'buy btc 1h when price above ema 50 and rsi > 50, exit when price above ema 50']) {
    const { data } = await build(t, request)
    assert.equal(data.status, 'NEEDS_CLARIFICATION', request)
    assert.match(data.clarificationMessage, /already true when the trade opens/)
    t.mock.restoreAll()
  }
})

test('unknown indicators from a provider are never replaced with another one', async t => {
  const invented = { ...draft(), entryConditions: [{ left: { type: 'MAGIC_TREND' }, comparator: 'GREATER_THAN', right: 1 }] }
  const { data } = await build(t, loose, { reply: () => completion({ status: 'SUCCESS', strategy: invented }) })
  assert.equal(data.status, 'NEEDS_CLARIFICATION')
  assert.equal(data.strategy, undefined)
})

test('provider edits receive the open strategy and may not change anything else', async t => {
  const current = compiled(base).strategy
  const request = 'only enter when the previous daily candle was green'
  const changed: Condition = { id: 'entry-3', left: { type: 'PRICE', timeframe: '1d' }, comparator: 'GREATER_THAN', right: { type: 'PRICE', source: 'open', timeframe: '1d' } }
  const good = { ...current, entryConditions: [...current.entryConditions, changed] }
  let prompt = ''
  const accepted = await build(t, request, { extra: { currentStrategy: current }, reply: body => {
    prompt = body.messages.at(-1)!.content
    return completion({ status: 'SUCCESS', strategy: good })
  } })
  assert.match(prompt, /Current strategy JSON[\s\S]*"EMA"/)
  assert.equal(accepted.data.status, 'SUCCESS', JSON.stringify(accepted.data))
  t.mock.restoreAll()
  const meddled = { ...good, riskParameters: { ...good.riskParameters, stopLossPercentage: 5 } }
  const refused = await build(t, request, { extra: { currentStrategy: current }, reply: () => completion({ status: 'SUCCESS', strategy: meddled }) })
  assert.equal(refused.data.status, 'NEEDS_CLARIFICATION')
})

test('rate limits fail over once, then use the library, and every request fits the token allowance', async t => {
  const models: string[] = []
  const limited = await build(t, 'eth scalper', { reply: body => {
    models.push(body.model)
    assert.ok(body.messages.reduce((sum, message) => sum + message.content.length, 0) / 3.6 + body.max_completion_tokens <= 8_000)
    return Response.json({ error: { message: 'Rate limit reached. Please try again in 21.5s.' } }, { status: 429 })
  } })
  assert.equal(limited.data.status, 'SUCCESS')
  assert.equal(limited.data.modelUsed, 'Local strategy template')
  assert.equal(new Set(models).size, 2)
  assert.equal(models.length, 2)
  t.mock.restoreAll()
  const history = Array.from({ length: 10 }, () => ({ role: 'user', content: 'x'.repeat(4_000) }))
  await build(t, `${loose} ${'and more detail '.repeat(300)}`, { extra: { chatHistory: history }, reply: body => {
    assert.ok(body.messages.reduce((sum, message) => sum + message.content.length, 0) / 3.6 + body.max_completion_tokens <= 8_000)
    return Response.json({}, { status: 413 })
  } })
})

test('repetitive input stays fast', () => {
  const started = performance.now()
  for (const unit of ['-', '->', ') ', 'a ', 'ema 20, ', 'sell when price ', 'unless ', 'price above ', '50 ema ', 'when ', 'buy btc when ', 'rsi 30 se neeche ', '(', 'stop loss ', 'sell half at 3% and ']) {
    const text = `buy btc on 1h when rsi < 30 ${unit.repeat(5_900 / unit.length)}`
    compilePlainEnglish(text)
    designStrategy(text)
  }
  assert.ok(performance.now() - started < 3_000)
})

test('a timeframe written beside the market is the chart, unless the text names another one', () => {
  const build = (text: string) => {
    const result = compilePlainEnglish(text)
    assert.ok('strategy' in result, text)
    return result.strategy
  }
  const single = [
    ['long btc 4h rsi above 50 and either macd above signal or price above ema 50, sl 3 tp 6', '4h'],
    ['buy eth 15m rsi below 30 and price above ema 200, stop 2%, take profit 4%', '15m'],
    ['short sol 1d rsi above 70 and macd below signal, stop 5%, take profit 10%', '1d'],
  ] as const
  for (const [text, timeframe] of single) {
    const strategy = build(text)
    const used = strategy.entryConditions.flatMap(rule => typeof rule.right === 'object' ? [rule.left, rule.right] : [rule.left]).map(operand => operand.timeframe ?? strategy.timeframe)
    assert.deepEqual([strategy.timeframe, [...new Set(used)]], [timeframe, [timeframe]], text)
  }
})

test('a provider draft that reads yesterday one day too early is corrected', () => {
  const draft = (operand: object) => ({
    name: 'x', description: '', instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }], timeframe: '1h',
    entryConditions: [{ id: 'a', left: { type: 'PRICE' }, comparator: 'GREATER_THAN', right: { type: 'PRICE', source: 'high', timeframe: '1d', ...operand } }],
    action: { type: 'BUY' }, riskParameters: { stopLossPercentage: 2 },
  }) as StrategyDSL
  const offset = (text: string) => (alignPastPeriod(text, draft({ offset: 1 })).strategy.entryConditions[0].right as { offset?: number }).offset
  assert.equal(offset('btc 1h go long once price breaks yesterdays high'), undefined)
  assert.equal(offset("buy btc above the previous day's high"), undefined)
  assert.equal(offset('buy btc above the high of two days ago, not yesterdays high'), 1)
  assert.equal(offset('buy btc when price rises'), 1)
})

test('long runs of joining words cannot stall the compiler', () => {
  for (const separator of [',and', ',then', ',and,then', 'and', ', and ', ',', ' and then ']) {
    for (const start of ['buy btc 1h when rsi < 30, take profit 50% at 2%, 50% at 4%', 'buy btc 1h when rsi < 30, sell half at 4%', 'change the exit to']) {
      const text = (start + separator.repeat(2_000)).slice(0, 5_990) + ' x'
      const startedAt = performance.now()
      compilePlainEnglish(text)
      assert.ok(performance.now() - startedAt < 3_000, `${start}${separator}`)
    }
  }
})
