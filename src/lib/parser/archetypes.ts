import { StrategyDSLSchema, TimeframeSchema, type Condition, type Indicator, type RiskParameters, type StrategyDSL, type Timeframe } from '@/lib/types/strategy'
import { normalizeRequest, timePattern } from './language'
import { ruleText } from './explain'
import { bothSidesPattern, chandelierExit, normalizeVerbs, removeMarket, splitClauses } from './plainEnglish'
import { asTimeframe, mirrorConditions, parseGroups, toConditions, toGroups, type Atom, type RuleContext, type Side } from './rules'
import { extractSettings, getMarkets } from './settings'

const higherFrame: Record<Timeframe, Timeframe> = { '1m': '15m', '3m': '1h', '5m': '1h', '15m': '4h', '30m': '4h', '1h': '4h', '2h': '1d', '4h': '1d', '1d': '1w', '1w': '1w' }

interface Archetype {
  title: string
  style: RegExp
  frame: Timeframe
  /** Rules for the long side in the compiler's own wording. Shorts mirror them. */
  entry: (frames: { frame: Timeframe; higher: Timeframe; periods: number[] }) => string[]
  score?: { threshold: number; rules: string[] }
  exit: string[]
  /** Exits that take profit are dropped when the request names its own target. */
  profitExit?: string[]
  risk: RiskParameters
  holdBars?: number
  chandelier?: boolean
  idea: string
}

/** Session VWAP needs several candles a day, and no more than a paper run can load. */
const dayFrames = /^(?:3|5|15|30)m$|^1h$/
const trendRule = (higher: Timeframe) => `${higher} 50 ema above ${higher} 200 ema`

const archetypes = {
  turtle: {
    title: 'Donchian trend breakout', style: /\b(?:turtle|donchian|breakouts?|trend[- ]?follow\w*|trend|position trading|swing)\b/, frame: '4h',
    entry: () => ['close crosses above donchian high(55)', 'close above 200 ema'], exit: ['close below donchian low(20)'],
    risk: { stopLossAtrMultiple: 3, riskPerTradePct: 1.5 },
    idea: 'It waits for a close beyond the highest high of the previous 55 candles, joins only when price is on the right side of the 200 EMA, and holds until the 20-candle channel breaks the other way.',
  },
  supertrend: {
    title: 'Supertrend reversal', style: /\bsupertrend\b/, frame: '4h',
    entry: () => ['close crosses above supertrend(20, 4)'], exit: ['close below supertrend(20, 4)'],
    risk: { stopLossAtrMultiple: 3, riskPerTradePct: 1.5 },
    idea: 'It enters when price closes across a slow Supertrend line and leaves when price closes back on the other side.',
  },
  ichimoku: {
    title: 'Ichimoku trend', style: /\b(?:ichimoku|cloud|kumo|tenkan)\b/, frame: '4h',
    entry: () => ['tenkan crosses above kijun', 'price above senkou a', 'price above senkou b'], exit: ['close below kijun'],
    risk: { stopLossAtrMultiple: 2, riskPerTradePct: 1 },
    idea: 'It takes the Tenkan/Kijun cross only when price is already clear of both cloud lines and exits on a close through the Kijun.',
  },
  squeeze: {
    title: 'Volatility squeeze breakout', style: /\b(?:squeeze|volatility (?:breakout|expansion|contraction)|coil\w*|consolidat\w*|tight range|ttm)\b/, frame: '1h',
    entry: () => ['bollinger squeeze', 'close crosses above donchian high(20)', 'close above 200 ema'], exit: [], chandelier: true,
    risk: { stopLossAtrMultiple: 2, riskPerTradePct: 1 },
    idea: 'It waits for Bollinger Bands to contract inside Keltner Channels, then enters when price breaks the 20-candle range with the longer trend.',
  },
  divergence: {
    title: 'RSI divergence reversal', style: /\bdivergence\b/, frame: '1h',
    entry: () => ['bullish rsi divergence', 'adx below 35'], exit: [], profitExit: ['rsi above 65'],
    risk: { stopLossAtrMultiple: 2, takeProfitRMultiple: 2, riskPerTradePct: 1 },
    idea: 'It looks for price making a new extreme that RSI does not confirm, and skips strong trends where divergences often fail.',
  },
  reversion: {
    title: 'Range mean reversion', style: /\b(?:mean[- ]?rever\w*|reversion|revert\w*|range|ranging|sideways|choppy|bollinger|oversold bounce|bounce)\b/, frame: '1h',
    entry: () => ['price crosses above lower bollinger(20, 2)', 'rsi below 45', 'adx below 25'], exit: [], profitExit: ['price >= middle bollinger(20, 2)'], holdBars: 48,
    risk: { stopLossAtrMultiple: 2, riskPerTradePct: 1 },
    idea: 'It enters when price closes back inside the outer Bollinger Band while ADX says the market is ranging, and exits at the middle band.',
  },
  pullback: {
    title: 'Trend pullback', style: /\b(?:pull ?backs?|dips?|retrace\w*|retest)\b/, frame: '1h',
    entry: ({ higher }) => [trendRule(higher), 'rsi crosses above 40'], exit: ['close below 200 ema'], profitExit: ['rsi above 70'],
    risk: { stopLossAtrMultiple: 2, riskPerTradePct: 1 },
    idea: 'It buys weakness inside a larger uptrend: RSI has to fall below 40 and turn back up while the higher timeframe is still rising.',
  },
  vwap: {
    title: 'Session VWAP reclaim', style: /\bvwap\b/, frame: '15m',
    entry: ({ higher }) => ['close crosses above session vwap', trendRule(higher), 'volume above 20 bar average volume'], exit: [], holdBars: 48,
    risk: { stopLossAtrMultiple: 1.5, takeProfitRMultiple: 2, riskPerTradePct: 1 },
    idea: 'It enters when price reclaims the day’s volume-weighted average price in the direction of the higher-timeframe trend.',
  },
  scalp: {
    title: 'Intraday momentum', style: /\b(?:scalp\w*|day ?trad\w*|intraday|quick trades|fast)\b/, frame: '5m',
    // Outside the timeframes VWAP suits, the 200 EMA takes its place.
    entry: ({ frame, higher }) => ['9 ema crosses above 21 ema', dayFrames.test(frame) ? 'close above session vwap' : 'close above 200 ema', trendRule(higher)], exit: ['9 ema crosses below 21 ema'],
    risk: { stopLossAtrMultiple: 1.5, takeProfitRMultiple: 2, riskPerTradePct: 0.5 },
    idea: 'It takes short EMA crosses that agree with the longer intraday average and the higher-timeframe trend.',
  },
  score: {
    title: 'Momentum score', style: /\b(?:momentum|confluence|scor\w*|multi[- ]?(?:indicator|factor|timeframe|confirmation)|mtf)\b/, frame: '1h',
    entry: ({ higher }) => [trendRule(higher)], score: { threshold: 3, rules: ['rsi above 55', 'macd histogram above 0', 'adx above 20', 'volume above 1.2x 20-bar average volume'] },
    exit: ['close below 50 ema'], risk: { stopLossAtrMultiple: 2.5, riskPerTradePct: 1 },
    idea: 'It needs the higher-timeframe trend plus at least three of four momentum checks before entering, and leaves when price loses the 50 EMA.',
  },
  macd: {
    title: 'MACD trend', style: /\bmacd\b/, frame: '1h',
    entry: () => ['macd crosses above macd signal', 'close above 200 ema', 'adx above 20'], exit: ['macd crosses below macd signal'],
    risk: { stopLossAtrMultiple: 2, riskPerTradePct: 1 },
    idea: 'It takes MACD signal-line crosses in the direction of the 200 EMA when ADX shows a trend.',
  },
  average: {
    title: 'Moving-average trend', style: /\b(?:ema|sma|cross ?over|golden cross)\b/, frame: '1h',
    entry: ({ periods: [fast = 20, slow = 50] }) => [`${fast} ema crosses above ${slow} ema`, ...(slow < 200 ? ['close above 200 ema'] : [])], exit: ['OPPOSITE'],
    risk: { stopLossAtrMultiple: 2, riskPerTradePct: 1 },
    idea: 'It enters when the fast average crosses the slow one on the right side of the 200 EMA and exits on the reverse cross.',
  },
  candle: {
    title: 'Engulfing continuation', style: /\b(?:engulfing|candle ?stick|price action|hammer)\b/, frame: '4h',
    entry: () => ['bullish engulfing', 'close above 200 ema'], exit: [],
    risk: { stopLossAtrMultiple: 2, takeProfitRMultiple: 2, riskPerTradePct: 1 },
    idea: 'It takes engulfing candles only in the direction of the 200 EMA.',
  },
  oscillator: {
    title: 'RSI pullback', style: /\b(?:rsi|stoch(?:astic)?|oversold|overbought)\b/, frame: '1h',
    entry: () => ['rsi crosses above 30', 'close above 200 ema'], exit: [], profitExit: ['rsi above 65'],
    risk: { stopLossAtrMultiple: 2, riskPerTradePct: 1 },
    idea: 'It buys when RSI leaves oversold territory while price holds above the 200 EMA.',
  },
} satisfies Record<string, Archetype>

export type ArchetypeName = keyof typeof archetypes
export const archetypeNames = Object.keys(archetypes) as ArchetypeName[]
const styleOrder: ArchetypeName[] = ['squeeze', 'divergence', 'ichimoku', 'supertrend', 'vwap', 'pullback', 'reversion', 'scalp', 'candle', 'score', 'turtle', 'macd', 'average', 'oscillator']

/** Everyday descriptions of a market or a wish, with the design or rule each one stands for. */
const loose: Array<{ words: RegExp; style?: ArchetypeName; rule?: string; note?: string }> = [
  { words: /\b(?:short|sell|fade)(?:s|ing)? (?:the |any |every )?(?:pumps?|spikes?|rall(?:y|ies)|rips?|tops?|euphoria)\b/, style: 'reversion', note: 'A pump means price stretched to the upper Bollinger Band' },
  { words: /\b(?:buy|catch)(?:s|ing)? (?:the |any |every )?(?:crash(?:es)?|dumps?|panic|blood|bottoms?|knives|capitulation)\b/, style: 'reversion', note: 'A crash means price stretched to the lower Bollinger Band' },
  { words: /\b(?:(?:market |price )?(?:is |goes |going |moves |moving |trades |trading )*(?:sideways|ranging|range[- ]?bound|choppy|flat|nowhere)|no (?:clear )?(?:trend|direction))\b/, style: 'reversion' },
  { words: /\bfad(?:e|es|ing)\b(?: (?:the )?(?:moves?|spikes?|pumps?|extremes?|rips?))?/, style: 'reversion', note: 'Fading means trading against stretched moves in both directions' },
  { words: /\b(?:(?:price |it )?(?:stretch\w*|extend\w*|moves?|goes|gets|strays?|deviates?)(?: too| very| really)* (?:far )?(?:away )?from (?:its |the )?(?:mean|average|fair value|norm)|over ?(?:stretched|extended|done)|stretched|too far(?: away)? from (?:its |the )?(?:mean|average)|snaps? back|reverts?(?: back)? to (?:its |the )?(?:mean|average))\b/, style: 'reversion' },
  { words: /\bmomentum (?:is |starts |starting |begins |to )*(?:roll(?:s|ing)? over|fad(?:es|ing)|turn(?:s|ing)?(?: over| around)?|slow(?:s|ing)?(?: down)?|dying|dies|exhaust\w*|weaken\w*)\b/, rule: 'rsi rising', note: 'Fading momentum means RSI has turned against the stretched move on the signal candle' },
  { words: /\b(?:catch\w*|ride|riding|get(?:ting)? in(?:to)?|join\w*|jump(?:ing)? on|spot\w*)?(?: on)?(?: the)? ?(?:start|beginning|birth|early (?:part|stages?)) of (?:a |the )?(?:big |new |strong |major |large )*(?:trends?|moves?|runs?|rall(?:y|ies))(?: early)?\b|\b(?:big|major|large|new) (?:trends?|moves?|runs?)(?: early)?\b|\bearly (?:trends?|moves?|entr(?:y|ies))\b/, style: 'turtle' },
  { words: /\b(?:(?:but |and )?(?:skip|avoid|filter(?: out)?|ignore|without|no|dodge|less)(?:ing|s)? (?:the |any )?)?(?:fake ?-?outs?|false (?:breakouts?|breaks?|signals?|starts?)|whipsaws?|bull traps?|bear traps?|noise)\b/, rule: 'volume above 1.5x 20-bar average volume 1 bar ago', note: 'False moves are filtered by requiring volume 1.5 times its average' },
  { words: /\b(?:tight|small|minimal|limited) (?:risk|stops?|stop loss|sl)\b/, note: 'Tight risk means a 1.5 ATR stop and 0.5% of equity at risk per trade' },
  { words: /\b(?:whatever|any|the best|your (?:best|own)|use|some)? ?(?:confirmations?|indicators?|filters?|settings|rules)(?: (?:that )?you (?:think|like|want|prefer|feel)(?: (?:is|are|works?) )?(?:best|good|right)?)\b|\b(?:whatever|however) you (?:think|like|want|prefer)(?: is)?(?: best)?\b|\byou (?:decide|choose|pick)\b/ },
]

const definedSystems = /\b(?:turtle|supertrend|ichimoku|squeeze|divergence|donchian|vwap|macd|ema|sma|golden cross|engulfing|pull ?backs?|dips?)\b/

/** What a bare indicator name adds to a design. */
const mentions: Array<[RegExp, RegExp, string, string?]> = [
  [/\bstoch(?:astic)? ?rsi\b/, /^STOCH_RSI/, 'stoch rsi k above stoch rsi d'], [/\bstoch(?:astic)?\b(?! ?rsi)/, /^STOCHASTIC/, 'stochastic k above stochastic d'],
  [/(?<!stoch |stochastic )\brsi\b/, /^RSI/, 'rsi above 50', 'rsi below 45'], [/\bmacd\b/, /^MACD/, 'macd histogram above 0'], [/\badx\b/, /^ADX$/, 'adx above 20', 'adx below 25'],
  [/\bvolume\b/, /^VOLUME/, 'volume above 1.5x 20-bar average volume 1 bar ago'], [/\bvwap\b/, /VWAP$/, 'price above session vwap'],
  [/\bsupertrend\b/, /^SUPERTREND$/, 'price above supertrend(10, 3)'], [/\bbollinger\b/, /^BOLLINGER/, 'price above middle bollinger(20, 2)', 'price crosses above lower bollinger(20, 2)'],
  [/\bkeltner\b/, /^KELTNER/, 'price above middle keltner(20, 2)'], [/\b(?:ichimoku|cloud)\b/, /^ICHIMOKU/, 'price above senkou a and price above senkou b'],
  [/\b(?:ema|sma)\b/, /^[SE]MA$/, 'close above 200 ema'], [/\bobv\b/, /^OBV$/, 'obv rising'], [/\bmfi\b/, /^MFI$/, 'mfi above 50', 'mfi below 40'],
  [/\bcmf\b/, /^CMF$/, 'cmf above 0'], [/\bcci\b/, /^CCI$/, 'cci above 0', 'cci below 0'], [/\bpsar\b/, /^PSAR$/, 'price above psar'], [/\bdonchian\b/, /^DONCHIAN/, 'close crosses above donchian high(20)'],
  [/\bdivergence\b/, /^RSI_DIVERGENCE$/, 'bullish rsi divergence'], [/\bengulfing\b/, /ENGULFING$/, 'bullish engulfing'],
]
const adjectives = /\b(?:really|very|super|best|great|awesome|amazing|perfect|killer|powerful|proper|good|better|advance|advanced|professional|pro|pro-level|institutional|grade|complex|sophisticated|smart|strong|robust|solid|complete|full|decent|profitable|winning|high|win|rate|quality|safe|safer|low|risk|risky|conservative|careful|defensive|protective|beginner|beginners|friendly|easy|aggressive|degen|yolo|simple|calm|chill|relaxed|steady|leave|alone|weeks?|months?|money|pays?|paying|classic|automated|automatic|algorithmic|algorithm|crypto|quant|quantitative|style|based|type|kind|something|anything|some|one|any|nice|cool|works|work|working|well|make|makes|making|money|earn|profits?|gains?|daily|entries|entry|exits|exit|rules|signals?|indicators?|channels?|bands?|lines?|filters?|confirmation|confirmed|management|proper|clear|reversal|reversals|catch|catches|catching|big|moves?|ride|rides|riding|trends?|trending|system|market|markets|bull|bear|bearish|bullish|falling|crashing|rising|volatile|volatility|whatever|choose|pick|decide|yourself|everything|surprise|idea|ideas|suggest|recommend|help|from|scratch|own|all|as|by|be|has|have|having|uses?|goes?|both|sides?|ways?|directions?|two[- ]sided|do|does|not|too|much|losses|loss|small|minimal|drawdown|low-risk|high-risk|mid|medium|moderate|balanced|normal|long term|short term|term|day|days|hold|holding|please|thanks|bhai)\b/g
const filler = /\b(?:i'd|i'm|i've|i'll|i|we|my|me|you|your|please|want|wanna|need|can|could|would|should|will|like|let's|to|for|the|a|an|new|create|build|write|make|give|get|backtest|test|simulate|run|deploy|bot|strategy|strategies|algorithm|algo|setup|only|buy|sell|long|short|go|enter|on|in|using|with|use|of|trade|trades|trading|plan|candles?|charts?|bars?|timeframe|pair|coin|spot|and|then|also|that|which|it|this|is|are|at|just|so|when|or|but|design|generate|code|draft|propose|develop|long-only|short-only|hey|hi|hello)\b/g

export interface DesignedStrategy {
  strategy: StrategyDSL
  assumptions: string[]
  idea: string
  archetype: ArchetypeName
  /** The request names a defined system or leaves the choice open, so a provider has nothing to add. */
  exact: boolean
  /** Requested details that no rule in this design represents. */
  unmatched: string[]
}

const operandsOf = (rules: Condition[]) => rules.flatMap(rule => typeof rule.right === 'object' ? [rule.left, rule.right] : [rule.left])
const usesFamily = (rules: Condition[], family: RegExp) => operandsOf(rules).some((operand: Indicator) => family.test(operand.type))

/** Designs a complete strategy from a loose request, reporting every choice the request left open. */
export function designStrategy(prompt: string, options: { breakoutPeriod?: number } = {}): DesignedStrategy | { clarification: string; alternative?: string } | undefined {
  const normalized = normalizeVerbs(normalizeRequest(prompt))
    .replace(/\bwhen(?:ever)? (?:it|there(?:'s| is)|(?:the )?(?:price|market)|[a-z]{3,5})(?: is)?(?: an?)? (dips?|dipping|pull ?backs?|pulls back|pulling back|breaks out|breakout)\b/g, (_match, move: string) => /break/.test(move) ? 'on a breakout' : 'on a pullback')
  const settings = extractSettings(normalized)
  if (settings.error) return { clarification: settings.error, alternative: settings.alternative }
  const markets = getMarkets(settings.text)
  if (markets.length > 1) return { clarification: `One strategy trades one market pair. Which should this one use: ${markets.map(market => market.symbol).join(' or ')}?` }
  const { prefix, clauses } = splitClauses(markets.length ? removeMarket(settings.text) : settings.text)
  // A clause with a level or a crossing is the user's own rule. One in loose words describes the kind of design wanted.
  const entries = clauses.filter(clause => clause.kind === 'entry')
  if (entries.some(clause => /\d|[<>]|\b(?:cross\w*|above|below)\b/.test(clause.body) || !loose.some(({ words }) => words.test(clause.body)))) return
  const exits = clauses.filter(clause => clause.kind === 'exit')
  if (exits.length && !entries.length && !/\b(?:strategy|bot|system|setup|algo|algorithm|something|buy|dips?|breakouts?)\b/.test(prefix) && !styleOrder.some(candidate => archetypes[candidate].style.test(prefix))) return
  const assumptions = [...settings.notes]
  const symbol = markets[0]?.symbol ?? 'BTC/USDT'
  if (!markets.length) assumptions.push('BTC/USDT, because no market was named')

  let text = [prefix, ...entries.flatMap(clause => [clause.header, clause.body, clause.loose]), ...exits.map(clause => clause.loose)].join(' . ')
  const single = text.match(/\b(?:(long|short)s?[- ]only|only (?:go |take )?(long|short)s?|no (long|short)(?:s|ing)?|without (long|short)(?:s|ing))\b/)
  const singleSide: Side | undefined = single ? (single[1] ?? single[2]) === 'short' || (single[3] ?? single[4]) === 'long' ? 'SELL' : 'BUY' : undefined
  if (single) text = text.replace(single[0], ' ')
  const wantsBoth = !single && !/\b(?:buy|long|short|sell)\b(?! term| and| or|\/)/.test(text.replace(/\b(?:longs? (?:and|&|or|\/) (?:go )?shorts?)\b/, '')) && /\bfad(?:e|es|ing)\b/.test(text) || !single && bothSidesPattern.test(text)
  const falling = /\b(?:bear(?:ish)? market|falling market|crash(?:ing)?|down ?trend(?:ing)? market)\b/.test(text)
  const side: Side = singleSide ?? (!wantsBoth && (/\b(?:short|sell)(?:s|ing)? (?:the |any |every )?(?:pumps?|spikes?|rall|rips?|tops?|euphoria)|\bshort(?:[- ]only| selling| strategy| side)?\b(?! term)/.test(text) || falling) && !/\b(?:buy|long)\b(?! term)/.test(text) ? 'SELL' : 'BUY')
  const described = loose.filter(({ words }) => words.test(text))
  const named = described.find(item => item.style)?.style ?? styleOrder.find(candidate => archetypes[candidate].style.test(text))
  const name = named ?? (wantsBoth ? 'supertrend' : 'turtle')
  const archetype: Archetype = archetypes[name]

  const frames = [...text.matchAll(new RegExp(`${timePattern}(?! (?:\\d+ )?(?:ema|sma|trend(?![ -]?(?:follow|strategy|bot|trad|system|break|rid))|regime|rsi|supertrend|macd|atr|uptrend|downtrend|higher))(?! profits?| gains?| income)`, 'g'))].map(match => match[0]).filter(frame => frame !== 'daily' || !/\bdaily (?:profits?|gains?|income|returns?|money|cash|earnings?|wage)\b/.test(text))
  if (new Set(frames.map(asTimeframe)).size > 1) return
  const pace: Array<[RegExp, Timeframe]> = [[/\bscalp/, '5m'], [/\b(?:intraday|day ?trad\w*)\b/, '15m'], [/\bswing\b/, '4h'], [/\b(?:long[- ]term|position trading|invest\w*)\b/, '1d']]
  const timeframe = frames.length ? asTimeframe(frames[0]) : pace.find(([pattern]) => pattern.test(text))?.[1] ?? archetype.frame
  if (!frames.length) assumptions.push(`${timeframe} candles`)
  if (name === 'vwap' && !dayFrames.test(timeframe)) return { clarification: 'Session VWAP restarts every day, so it works on candles from 3m to 1h. Which timeframe should this strategy use?' }
  const higher = higherFrame[timeframe]
  if (frames.length) text = text.replace(new RegExp(frames[0].replace(/[-]/g, '\\-')), ' ')

  const periods: number[] = []
  const averages = text.match(/\b(\d+)(?: ?(?:ema|sma))?\s*(?:,|and|\/|x|-)\s*(\d+) ?(?:ema|sma)s?\b|\b(?:ema|sma)s? ?\(?(\d+)\)?\s*(?:,|and|\/|x|-)\s*(?:(?:ema|sma) ?)?\(?(\d+)\)?(?! ?(?:%|x))/)
  const crossing = /\bcross/.test(text)
  if (name === 'average' && averages && !crossing) {
    periods.push(...[Number(averages[1] ?? averages[3]), Number(averages[2] ?? averages[4])].sort((a, b) => a - b))
    text = text.replace(averages[0], ' ema ')
  }

  const notes: string[] = []
  const context = (kind: 'entry' | 'exit'): RuleContext => ({ kind, side: 'BUY', trailing: [], notes, timeframe })
  const read = (rule: string, kind: 'entry' | 'exit' = 'entry'): Atom[][] => {
    const groups = parseGroups(rule, { ...context(kind), notes: [] })
    if (!groups) throw new Error(`The strategy library has an unreadable rule: ${rule}`)
    return groups
  }
  let entry = archetype.entry({ frame: timeframe, higher, periods }).flatMap(rule => read(rule)[0])
  if (options.breakoutPeriod && name === 'turtle') {
    entry = entry.map(rule => typeof rule.right === 'object' && rule.right.type === 'DONCHIAN_HIGH' ? { ...rule, right: { ...rule.right, parameters: { period: options.breakoutPeriod! } } } : rule)
  }

  const libraryEntry = entry
  const custom: Atom[] = []
  for (const item of described) {
    if (item.rule && !(item.rule.startsWith('volume') && settings.filter?.volumeFilterMinSMA)) {
      const rule = read(item.rule)[0]
      if (![...entry, ...custom].some(existing => existing.left.type === rule[0].left.type && !existing.comparator.startsWith('CROSSES_'))) custom.push(...rule)
    }
    if (item.note) assumptions.push(item.note)
    text = text.replace(new RegExp(item.words.source, 'g'), ' ')
  }
  const unmatched: string[] = []
  const reversion = name === 'reversion' || name === 'oscillator'
  let detailed = false
  // Comparisons without any word like "strategy" are the whole request, not hints for a design.
  const asksDesign = /\b(?:strategy|strategies|bot|system|setup|algo|algorithm|design|scalp\w*|turtle)\b/.test(normalized)
  let triggered = false
  const userRules = (phrase: string, rules: Atom[]) => {
    detailed ||= /\d/.test(phrase) && /\b(?:above|below|over|under|cross\w*)\b|[<>]/.test(phrase)
    // A stated rule replaces the design's own rule on the same indicator.
    const isTrend = (rule: Atom) => /^(?:[SE]MA|PRICE)$/.test(rule.left.type) && typeof rule.right === 'object' && /^[SE]MA$/.test(rule.right.type) && !rule.comparator.startsWith('CROSSES_')
    for (const rule of rules) {
      entry = entry.filter(existing => isTrend(rule) ? !isTrend(existing) : existing.left.type !== rule.left.type || /^PRICE$/.test(rule.left.type) || existing.comparator.startsWith('CROSSES_'))
    }
    // A stated trigger is the entry, so none of the design's own entry rules are added to it.
    if (rules.some(rule => rule.comparator.startsWith('CROSSES_') || rule.comparator === 'EQUAL') || (detailed && !asksDesign)) { triggered = true; entry = [] }
    custom.push(...rules)
  }
  for (const raw of text.split(/\s*[,.;:]\s*|\b(?:with|using|and|but|plus|that|which|use|while)\b/)) {
    const piece = raw.replace(/^(?:\s|\b(?:only|a|an|the|in|enter|buy|long|trade|trades|when|if|also|on|include|including|has|have|require|requires)\b)+/, '').replace(/(?:\s|\b(?:on|for|in|at|of)\b)+$/, '').trim()
    if (!piece) continue
    // Sides are handled by mirroring, so the phrase is read for longs even in a short request.
    const spoken = side === 'SELL' ? undefined : parseGroups(piece, context('entry'))
    if (spoken?.length === 1) { userRules(piece, spoken[0]); continue }
    if (side === 'SELL') {
      const short = parseGroups(piece, { ...context('entry'), side: 'SELL' })
      const long = short?.length === 1 ? mirrorConditions(toConditions(short, 'x'), 'x') : undefined
      if (long) { userRules(piece, long); continue }
    }
    let words = piece.replace(new RegExp(archetype.style.source, 'g'), ' ')
    for (const [pattern] of mentions) words = words.replace(new RegExp(pattern.source, 'g'), ' ')
    for (const [pattern] of pace) words = words.replace(new RegExp(pattern.source, 'g'), ' ')
    const timed = /\btimed\b/.test(words)
    if (timed && !settings.maxHold) { settings.maxHold = '24 candles'; assumptions.push('A timed exit after 24 candles') }
    words = words.replace(/\btimed\b/g, ' ').replace(/\b(?:trend|breakouts?|momentum|swing|lower|upper|atr|session|indicators?|risk management|stop(?: loss)?|take profit|targets?|multi|higher|timeframes?|following|follow)\b/g, ' ')
      .replace(filler, ' ').replace(adjectives, ' ').replace(/[^a-z0-9%$]+/g, ' ').trim()
    if (words) unmatched.push(words)
  }

  // An order the library cannot read is a rule of the user's own, so no default design stands in for it.
  if (!named && !asksDesign && unmatched.length) return
  const stepsBelow = custom.some(rule => [rule.left, rule.right].some(operand => typeof operand === 'object' && operand.timeframe &&
    TimeframeSchema.options.indexOf(operand.timeframe) < TimeframeSchema.options.indexOf(timeframe)))
  if (stepsBelow) return { clarification: 'Which timeframe should produce the signals? It has to be the shortest one the rules use.' }

  const exitGroups: Atom[][] = []
  const explicitExit = exits.length > 0
  for (const clause of exits) {
    const level = /^\$?\d[\d,.]*$/.test(clause.body) ? `it hits ${clause.body}` : clause.body
    const groups = parseGroups(level, { ...context('exit'), side, subject: { type: 'RSI', parameters: { period: 14 } } })
    const long = side === 'SELL' && groups ? mirrorConditions(toConditions(groups, 'x'), 'x') : undefined
    if (!groups || (side === 'SELL' && !long)) unmatched.push(`exit when ${clause.body}`)
    else exitGroups.push(...(long ? toGroups(long) : groups))
  }

  let scored = triggered ? [] : archetype.score?.rules.flatMap(rule => read(rule)[0]) ?? []
  const customTypes = new Set(custom.map(rule => rule.left.type))
  scored = scored.filter(rule => !customTypes.has(rule.left.type))
  const threshold = archetype.score ? Math.min(archetype.score.threshold, Math.max(1, scored.length - (scored.length > 2 ? 1 : 0))) : undefined
  let entryRules = toConditions([[...entry, ...custom]], 'entry')
  for (const [pattern, family, rule, reverting] of mentions) {
    if (!pattern.test(text) || usesFamily([...entryRules, ...toConditions([scored], 'x')], family)) continue
    if (family.source.includes('VOLUME') && settings.filter?.volumeFilterMinSMA) continue
    const added = read(reversion && reverting ? reverting : rule)[0]
    entryRules = toConditions([[...toGroups(entryRules)[0], ...added]], 'entry')
    notes.push(`The ${pattern.source.replace(/\\b|\(\?:|\(\?<!.*?\)|\(\?!.*?\)|[()?]/g, '').split('|')[0].toUpperCase()} check requires ${(reversion && reverting ? reverting : rule).replace(/ and .*/, '')}`)
  }
  if (scored.length) entryRules = toConditions([[...toGroups(entryRules)[0].map(rule => ({ ...rule, required: true })), ...scored]], 'entry')

  const { risk } = settings
  const ownTarget = risk.takeProfitAtrMultiple !== undefined || risk.takeProfitPercentage !== undefined || risk.takeProfitRMultiple !== undefined || !!risk.takeProfitLadder
  for (const rule of explicitExit || (triggered && ownTarget) ? [] : [...archetype.exit, ...(ownTarget ? [] : archetype.profitExit ?? [])]) {
    if (rule === 'OPPOSITE') exitGroups.push(mirrorConditions(entryRules.filter(condition => condition.comparator.startsWith('CROSSES_')).slice(0, 1), 'exit')!)
    else exitGroups.push(...read(rule, 'exit'))
  }
  if (settings.maxHold || (archetype.holdBars && !explicitExit && !(triggered && ownTarget))) {
    const hold = settings.maxHold ?? `${archetype.holdBars} candles`
    const held = parseGroups(`after ${hold}`, context('exit'))
    if (held) exitGroups.push(...held)
    if (!settings.maxHold) assumptions.push(`Positions close after ${hold} at the latest`)
  }
  if (settings.chandelier || (archetype.chandelier && !explicitExit && !ownTarget)) {
    if (!settings.chandelier) assumptions.push('A chandelier exit 3 ATR from the 22-candle extreme')
    exitGroups.push([chandelierExit('BUY', { chandelier: settings.chandelier ?? { period: 22, multiplier: 3 } })])
  }
  const exitRules = toConditions(exitGroups, 'exit')

  const tight = described.some(item => item.note?.startsWith('Tight'))
  const cautious = /\b(?:calm|chill|relaxed|steady|safe|safer|conservative|careful|defensive|low[- ]risk|beginners?|small losses|minimal drawdown|low drawdown)\b/.test(normalized)
  const bold = /\b(?:aggressive|risky|high[- ]risk|degen|yolo)\b/.test(normalized)
  const base = archetype.risk
  const merged: RiskParameters = { ...risk }
  if (risk.stopLossPercentage === undefined && risk.stopLossAtrMultiple === undefined && !settings.removed.has('stop')) {
    merged.stopLossAtrMultiple = tight ? 1.5 : base.stopLossAtrMultiple
    if (!tight) assumptions.push(`A stop loss ${base.stopLossAtrMultiple} ATR from the entry`)
  }
  if (!ownTarget && !explicitExit && base.takeProfitRMultiple && !settings.removed.has('target') && merged.stopLossAtrMultiple !== undefined) {
    merged.takeProfitRMultiple = base.takeProfitRMultiple
    assumptions.push(`A target ${base.takeProfitRMultiple} times the stop distance`)
  }
  const stopped = merged.stopLossAtrMultiple !== undefined || merged.stopLossPercentage !== undefined
  const action: StrategyDSL['action'] = { type: side, orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 10, leverage: risk.leverage ?? 1 }
  if (settings.action.quantityType) {
    Object.assign(action, settings.action)
  } else if (stopped) {
    const amount = risk.riskPerTradePct ?? (cautious || tight ? 0.5 : bold ? 2 : base.riskPerTradePct!)
    merged.riskPerTradePct = amount
    Object.assign(action, { quantityType: 'VOLATILITY_RISK_PCT', quantityValue: amount })
    if (risk.riskPerTradePct === undefined) assumptions.push(`${amount}% of equity at risk per trade`)
  } else assumptions.push('10% of paper account equity for position sizing')
  if (cautious && merged.maxDailyDrawdownPct === undefined) {
    merged.maxDailyDrawdownPct = 3
    assumptions.push('No new entries after a 3% loss in one day')
  }
  if (risk.leverage === undefined) assumptions.push('No leverage')

  let main = { entryConditions: entryRules, exitConditions: exitRules }
  const flippedEntry = mirrorConditions(entryRules, 'entry')
  const flippedExit = mirrorConditions(exitRules, 'exit')
  const flipped = flippedEntry && flippedExit && { entryConditions: flippedEntry, exitConditions: flippedExit }
  if ((side === 'SELL' || wantsBoth) && !flipped) return { clarification: 'What exact rule should open the short side? A fixed price level has no mirrored version.' }
  if (side === 'SELL') main = flipped!
  const stated = !!singleSide || /\b(?:buy|long|short|sell)\b(?! term)/.test(normalized)
  if (wantsBoth) assumptions.push('The short side mirrors the long rules')
  else if (side === 'SELL') { if (falling && !/\bshort\b/.test(normalized)) assumptions.push('Short only, because the request describes a falling market') }
  else if (!stated) assumptions.push('Long only, because no direction was named')

  const kept = libraryEntry.filter(rule => entry.includes(rule))
  const chosen = side === 'SELL' ? mirrorConditions(toConditions([kept], 'x'), 'x')! : toConditions([kept], 'x')
  if (chosen.length) assumptions.push(`Entry rules chosen for you: ${chosen.map(rule => ruleText(rule, timeframe)).join('; ')}`)
  if (scored.length) assumptions.push(`At least ${threshold} of ${scored.length} momentum checks`)
  if (!explicitExit && main.exitConditions.length) assumptions.push(`Exit rules chosen for you: ${main.exitConditions.filter(rule => rule.left.type !== 'TIME_SINCE_ENTRY').map(rule => ruleText(rule, timeframe)).join('; ') || 'a time limit'}`)

  const direction = wantsBoth ? 'Long/Short' : side === 'SELL' ? 'Short' : 'Long'
  const strategy = StrategyDSLSchema.parse({
    name: `${symbol} ${timeframe} ${archetype.title} ${direction}`,
    description: prompt.trim(),
    instruments: [{ symbol, assetClass: markets[0]?.assetClass ?? 'CRYPTO' }],
    timeframe, action, ...main,
    ...(wantsBoth ? { oppositeSide: flipped } : {}),
    riskParameters: merged,
    filters: settings.filter ? [settings.filter] : undefined,
    ...(scored.length ? { logicGates: [{ id: 'gate-1', operator: 'WEIGHTED_SCORE', threshold }] } : {}),
  })
  return { strategy, assumptions: [...new Set([...assumptions, ...notes])], idea: archetype.idea, archetype: name, unmatched,
    exact: !unmatched.length && (!named || detailed || described.length > 0 || explicitExit || definedSystems.test(normalized)) }
}
