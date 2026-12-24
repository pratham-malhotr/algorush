import { getInstrument } from './settings'
import { normalizeRequest, timePattern } from './language'

const reasons: Array<[RegExp, string, (market: string, frame: string) => string]> = [
  [/\bgrid(?: bot| trad\w*| strategy)?\b/, 'A grid keeps many resting orders at once, and this builder opens one position at a time from candle signals.',
    (market, frame) => `Build a ${market} mean reversion strategy on ${frame || '1h'}`],
  [/\b(?:martingale|double down|doubl\w+ (?:the )?(?:position|size|bet|lot)|averag\w+ down)\b/, 'Increasing the size after a loss is not supported, because one losing run can empty the account.',
    (market, frame) => `Build a ${market} trend pullback strategy on ${frame || '1h'}`],
  [/\b(?:dca|dollar[- ]cost)\b/, 'Dollar-cost averaging adds to a position on a schedule, and this builder opens and closes one position at a time.',
    (market, frame) => `Build a long-only ${market} pullback strategy on ${frame || '4h'}`],
  [/\b(?:arbitrage|arb bot|delta[- ]neutral|cash and carry|basis trad\w*|pairs? trading|stat arb)\b/, 'Arbitrage needs simultaneous orders on two markets, and each strategy here trades a single market pair.',
    (market, frame) => `Build a ${market} mean reversion strategy on ${frame || '1h'}`],
  [/\b(?:news|tweets?|twitter|sentiment|fear (?:and|&) greed|elon|fomc|cpi|headlines?)\b/, 'News and sentiment are not available to the strategy engine. It reads price and volume candles only.',
    (market, frame) => `Build a ${market} volatility squeeze strategy on ${frame || '1h'}`],
  [/\b(?:funding rates?|order ?book|order ?flow|liquidation (?:map|levels?|data|heatmap)|open interest|on-?chain|whales?|cvd|footprint)\b/, 'That signal needs data beyond closed candles, which the strategy engine does not receive.',
    (market, frame) => `Build a ${market} trend breakout strategy with volume confirmation on ${frame || '4h'}`],
  [/\b(?:copy trad\w*|copy other traders|machine learning|neural net\w*|lstm|predict\w* (?:the )?(?:price|future)|ai prediction)\b/, 'Strategies here run fixed candle rules, so they cannot copy accounts or use a trained prediction model.',
    (market, frame) => `Build a ${market} trend strategy on ${frame || '4h'}`],
  [/\b(?:hft|high[- ]frequency|market[- ]mak\w*|tick data|\d+ ?(?:ms|milliseconds?|sec(?:ond)?s? (?:candles?|chart)))\b/, 'The shortest supported candle is one minute, so order-by-order strategies cannot run here.',
    market => `Build a ${market} scalping strategy on 1m`],
  [/\b(?:options?|calls? and puts?|straddle|iron condor|covered calls?)\b(?= (?:strategy|trading|selling)|$)/, 'Options are not supported. Strategies here buy or short one market.',
    (market, frame) => `Build a ${market} trend strategy on ${frame || '4h'}`],
  [/\b(?:buy|sell|enter|trade|long|short)\b[^.;]{0,40}?\b(?:(?:at |@ ?|by )?\d{1,2}(?::\d{2})? ?(?:am|pm|utc|ist|est|gmt|o'?clock)\b|at \d{1,2}:\d{2}|(?:at )?(?:midnight|noon)\b|every (?:day|morning|evening|night|hour|week|month|\d+ (?:minutes?|hours?|days?))\b(?! (?:when|if|that|low|high)))/, 'Trades here open on a candle signal, not at a clock time or on a schedule. A rule can be limited to a trading session, but it still needs a signal.',
    (market, frame) => `Build a ${market} trend strategy on ${frame || '1h'} during the london session`],
  [/\b(?:gold|xau\w*|silver|xag\w*|crude|oil|nifty|bank ?nifty|sensex|nasdaq|s&p|forex|eurusd|gbpusd)\b/, 'Backtests and paper trading here use Binance Spot crypto pairs, so there are no candles for that market.',
    (_market, frame) => `Build a BTC/USDT trend strategy on ${frame || '4h'}`],
]

/** Explains why a request cannot run here and proposes the nearest strategy that can. */
export function unsupportedRequest(prompt: string): { message: string; alternative: string } | undefined {
  const text = normalizeRequest(prompt)
  const reason = reasons.find(([pattern]) => pattern.test(text))
  if (!reason) return
  const market = getInstrument(text)?.symbol ?? 'BTC/USDT'
  const alternative = reason[2](market, text.match(new RegExp(timePattern))?.[0].replace(/^daily$/, '1d') ?? '')
  return { alternative, message: `${reason[1]} The nearest supported version: “${alternative}”. Reply “yes” to build it, or describe the candle rules you want.` }
}
