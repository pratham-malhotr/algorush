import type { Condition, Indicator, IndicatorType, Timeframe } from '@/lib/types/strategy'
import { numberPattern, parseNumber, timePattern } from './language'

export type Side = 'BUY' | 'SELL'
export type Atom = Omit<Condition, 'id' | 'logicalOperator'>
export interface RuleContext {
  side?: Side
  kind: 'entry' | 'exit'
  timeframe?: Timeframe
  /** Timeframes that closed a rule, such as "... on 15m", instead of qualifying one indicator. */
  trailing: Timeframe[]
  notes: string[]
  /** The indicator that "it" and bare levels refer to in a later clause. */
  subject?: Indicator
  /** The level that opened the trade, which tells on which side a later exit level lies. */
  subjectLevel?: number
  /** The left side of the previous rule, which "and below 70" continues. */
  previous?: Indicator
  /** The entry already sits past the channel's middle, so reaching that line again means giving the move back. */
  brokeOut?: boolean
  /** The rule was introduced by "at" or "on", as in "buy at the lower band", so a bare line means reaching it. */
  atLine?: boolean
}

const comparators: Record<string, Condition['comparator']> = {
  'cross above': 'CROSSES_ABOVE', 'cross below': 'CROSSES_BELOW',
  'at least': 'GREATER_THAN_OR_EQUAL', 'at most': 'LESS_THAN_OR_EQUAL',
  '>=': 'GREATER_THAN_OR_EQUAL', '<=': 'LESS_THAN_OR_EQUAL',
  'greater than': 'GREATER_THAN', 'higher than': 'GREATER_THAN', 'above': 'GREATER_THAN', 'over': 'GREATER_THAN', '>': 'GREATER_THAN',
  'less than': 'LESS_THAN', 'lower than': 'LESS_THAN', 'below': 'LESS_THAN', 'under': 'LESS_THAN', '<': 'LESS_THAN',
  'equals': 'EQUAL', '==': 'EQUAL', '=': 'EQUAL',
}
const comparatorSource = Object.keys(comparators).map(key => /[a-z]/.test(key) ? `\\b${key}\\b` : key).join('|')
const comparatorPattern = new RegExp(comparatorSource)

export function asTimeframe(value: string): Timeframe {
  if (value === 'hourly') return '1h'
  if (value === 'daily') return '1d'
  if (value === 'weekly') return '1w'
  return value.replace(/^(\d+)[ -]?([mhdw]).*$/, '$1$2') as Timeframe
}

const movingAverages = 'ema|sma|wma|hma|dema|tema'
const singlePeriod: Record<string, { type: IndicatorType; period: number }> = {
  ema: { type: 'EMA', period: 20 }, sma: { type: 'SMA', period: 20 }, wma: { type: 'WMA', period: 20 }, hma: { type: 'HMA', period: 20 },
  dema: { type: 'DEMA', period: 20 }, tema: { type: 'TEMA', period: 20 },
  rsi: { type: 'RSI', period: 14 }, atr: { type: 'ATR', period: 14 }, adx: { type: 'ADX', period: 14 }, cci: { type: 'CCI', period: 20 },
  mfi: { type: 'MFI', period: 14 }, cmf: { type: 'CMF', period: 20 }, supertrend: { type: 'SUPERTREND', period: 10 },
  'williams r': { type: 'WILLIAMS_R', period: 14 }, 'williams %r': { type: 'WILLIAMS_R', period: 14 },
  'stochastic k': { type: 'STOCHASTIC_K', period: 14 }, 'stochastic d': { type: 'STOCHASTIC_D', period: 14 },
  zscore: { type: 'ZSCORE', period: 20 }, 'z-score': { type: 'ZSCORE', period: 20 }, 'z score': { type: 'ZSCORE', period: 20 },
  slope: { type: 'SLOPE', period: 20 }, choppiness: { type: 'CHOPPINESS', period: 14 }, 'choppiness index': { type: 'CHOPPINESS', period: 14 },
  'aroon up': { type: 'AROON_UP', period: 25 }, 'aroon down': { type: 'AROON_DOWN', period: 25 },
  '+di': { type: 'PLUS_DI', period: 14 }, 'di+': { type: 'PLUS_DI', period: 14 }, 'plus di': { type: 'PLUS_DI', period: 14 },
  '-di': { type: 'MINUS_DI', period: 14 }, 'di-': { type: 'MINUS_DI', period: 14 }, 'minus di': { type: 'MINUS_DI', period: 14 },
  'atr %': { type: 'ATR_PERCENT', period: 14 }, 'atr percent': { type: 'ATR_PERCENT', period: 14 },
  'atr percentile': { type: 'ATR_PERCENTILE', period: 14 },
}
const studyNames = Object.keys(singlePeriod).sort((a, b) => b.length - a.length).map(name => name.replace(/[+%]/g, '\\$&')).join('|')
const studyPattern = new RegExp(`^(?:(\\d+)[ -](?:period[ -]|bar[ -]|candle[ -])?)?(${studyNames})(?:\\s*\\(\\s*(\\d+)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)|\\s+(\\d+))?(?:\\s+line)?(?:\\s+(?:of|using)\\s+(close|open|high|low|hl2|hlc3|ohlc4))?$`)
const pair = String.raw`(?:\s*\(\s*(\d+)\s*,\s*(\d+(?:\.\d+)?)\s*\))?`

/** The open of the day or week still running, which "yesterday's open" is not. */
export function currentOpen(text: string): Timeframe | undefined {
  const named = text.trim().match(/^(?:the )?(?:(?:current |new )?(day|daily|week|weekly|session|1d|1w)(?:'?s)?|(today)'?s?|this (day|week)'?s?) (?:candle'?s? |session )?open(?:ing)?(?: price)?$|^(?:the )?open(?:ing)?(?: price)? of (?:the |this )?(?:current )?(day|week|session)$/)
  const period = named && (named[1] ?? named[2] ?? named[3] ?? named[4])
  return period ? /w/.test(period) ? '1w' : '1d' : undefined
}

export const openNote = (frame: Timeframe) => `${frame === '1w' ? 'This week' : 'Today'}’s open is read as the close of the ${frame === '1w' ? 'week' : 'day'} before it, because the market never closes and only finished candles are read`

export function parseOperand(raw: string, notes?: string[]): Condition['right'] | undefined {
  let text = raw.trim().replace(/^the\s+/, '').replace(/\s+(?:is|are|to be|gets?|goes|has|value|level)$/, '').replace(/^(?:its|a|an|current)\s+/, '')
  const finished = text.match(/^(?:(yesterday)'?s?|(?:previous|prior|last) (day|week)'?s?)\s+(high|low|close|open)$/)
  if (finished) return { type: 'PRICE', timeframe: finished[2] === 'week' ? '1w' : '1d', source: finished[3] as Indicator['source'] }
  const recent = text.match(/^(?:previous|prior|last) (\d+) (?:candle|bar)s?'? (high|low)s?$/)
  if (recent) return { type: recent[2] === 'high' ? 'DONCHIAN_HIGH' : 'DONCHIAN_LOW', timeframe: undefined, parameters: { period: Number(recent[1]) } }
  const lag = text.match(/\s+(\d+)\s+(?:candle|bar)s? ago$|^(?:previous|prior)\s+/)
  const offset = lag ? Number(lag[1] ?? 1) : undefined
  if (lag) text = text.replace(lag[0], '').trim().replace(/^(?:candle|bar)(?:'s)?\s+(?=high|low|close|open)/, '')
  const factorMatch = text.match(new RegExp(`^(${numberPattern})\\s*(?:x|times)\\s*(?:the\\s+|its\\s+)?`))
  if (factorMatch) text = text.slice(factorMatch[0].length).trim()
  const factor = factorMatch ? parseNumber(factorMatch[1]) : undefined
  const extreme = text.match(/^(?:new\s+)?(\d+)[ -](min(?:ute)?|hour|day|week)[ -](high|low)$/)
  const unitFrame = { min: '1m', minute: '1m', hour: '1h', day: '1d', week: '1w' } as const
  if (extreme && offset === undefined && factor === undefined) {
    return { type: extreme[3] === 'high' ? 'DONCHIAN_HIGH' : 'DONCHIAN_LOW', timeframe: unitFrame[extreme[2] as keyof typeof unitFrame], parameters: { period: Number(extreme[1]) } }
  }
  const timeframeMatch = text.match(new RegExp(`^(${timePattern})\\s+|\\s+(?:on\\s+(?:the\\s+)?)?(${timePattern})(?:\\s+(?:chart|candles?|bars?|timeframe))?$`))
  const timeframe = timeframeMatch ? asTimeframe(timeframeMatch[1] ?? timeframeMatch[2]) : undefined
  if (timeframeMatch) text = text.replace(timeframeMatch[0], '').trim()
  const number = text.match(new RegExp(`^(-?\\$?${numberPattern}|-?\\.\\d+)\\s*%?$`))
  if (number && !timeframe && factor === undefined && offset === undefined) return parseNumber(number[1].replace('$', ''))
  if (text === 'zero' && !timeframe && factor === undefined) return 0

  const indicator = (type: IndicatorType, parameters?: Indicator['parameters'], extras?: Partial<Indicator>): Indicator => ({
    type, timeframe, ...(offset === undefined ? {} : { offset }), parameters: factor === undefined ? parameters : { ...parameters, factor }, ...extras,
  })
  const standard = (label: string) => notes?.push(`Standard settings for ${label}`)
  const price = text.match(/^(?:current\s+)?(?:(?:candle|bar|market)\s+)?(price|close|closing price|open|opening price|high|low|hl2|hlc3|ohlc4)(?:\s+price)?$/)
  if (price) {
    const source = price[1] === 'price' || price[1] === 'closing price' ? 'close'
      : price[1] === 'opening price' ? 'open' : price[1] as Indicator['source']
    return indicator('PRICE', undefined, { source })
  }
  if (/^(?:trading )?volume$/.test(text)) return indicator('VOLUME')
  const volume = text.match(/^(?:(?:(\d+)[ -](?:period |bar |candle )?)?(?:average volume|volume average|volume sma)|(?:average volume|volume sma|volume average)\s*\(?(\d+)\)?|sma\s*\(?(\d+)\)?\s+(?:of )?volume)$/)
  if (volume) return indicator('VOLUME_SMA', { period: Number(volume[1] ?? volume[2] ?? volume[3] ?? 20) })
  const band = text.match(new RegExp(`^(?:(upper|lower|middle|mid)\\s+(?:bollinger(?: bands?)?|bb|bands?)|(?:bollinger(?: bands?)?|bb)\\s+(upper|lower|middle|mid)(?: bands?)?)${pair}$`))
  if (band) {
    if (!band[3]) standard('Bollinger Bands (20, 2)')
    const edge = (band[1] ?? band[2]).replace(/^mid$/, 'middle').toUpperCase()
    return indicator(`BOLLINGER_${edge}` as IndicatorType, { period: Number(band[3] ?? 20), multiplier: Number(band[4] ?? 2) })
  }
  const keltner = text.match(new RegExp(`^(?:(upper|lower|middle)\\s+keltner(?: channels?| bands?)?|keltner(?: channels?)?\\s+(upper|lower|middle)(?: band)?)${pair}$`))
  if (keltner) {
    if (!keltner[3]) standard('Keltner Channels (20, 1.5)')
    const edge = (keltner[1] ?? keltner[2]).toUpperCase()
    return indicator(`KELTNER_${edge}` as IndicatorType, { period: Number(keltner[3] ?? 20), ...(edge === 'MIDDLE' ? {} : { multiplier: Number(keltner[4] ?? 1.5) }) })
  }
  const channel = text.match(/^(?:new )?(?:(\d+)[ -](?:bar|candle|period)[ -])?(?:donchian(?: channel)? (high|low)|(highest high|lowest low)|(upper|lower|middle) donchian(?: channel| band)?|(high|low)(?=$))(?:\s*\((\d+)\)|\s+(?:of|over) (?:the )?(?:last|past|previous|prior) (\d+) (?:bars?|candles?))?$/)
  const channelPeriod = channel && (channel[1] ?? channel[6] ?? channel[7])
  if (channel && (channelPeriod || !channel[5])) {
    if (!channelPeriod) standard('a 20-candle Donchian channel')
    const type = channel[4] === 'middle' ? 'DONCHIAN_MIDDLE'
      : [channel[2], channel[5]].includes('high') || channel[3] === 'highest high' || channel[4] === 'upper' ? 'DONCHIAN_HIGH' : 'DONCHIAN_LOW'
    return indicator(type, { period: Number(channelPeriod ?? 20) })
  }
  const macd = text.match(/^(?:macd(?: line)?|(macd (?:signal|histogram|hist)(?: line)?|signal(?: line)?|histogram))\s*(?:\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\))?$/)
  if (macd) return indicator(macd[1]?.includes('signal') ? 'MACD_SIGNAL' : macd[1]?.includes('hist') ? 'MACD_HISTOGRAM' : 'MACD',
    macd[2] ? { fast: Number(macd[2]), slow: Number(macd[3]), signal: Number(macd[4]) } : undefined)
  const change = text.match(/^(?:change(?:_pct| percent| %)|rate of change|roc)\s*\(?\s*(\d+)\s*\)?$/)
  if (change) return indicator('CHANGE_PCT', { period: Number(change[1]) })
  const ichimoku = text.match(/^(?:ichimoku\s+)?(tenkan|kijun|conversion line|base line)(?:[- ]?sen)?(?:\s*\(\s*(\d+)\s*,\s*(\d+)\s*\))?$/)
  if (ichimoku) return indicator(/^(?:tenkan|conv)/.test(ichimoku[1]) ? 'ICHIMOKU_TENKAN' : 'ICHIMOKU_KIJUN',
    { conversion: Number(ichimoku[2] ?? 9), base: Number(ichimoku[3] ?? 26) })
  const span = text.match(/^(?:ichimoku\s+)?senkou(?: span)? (a|b)$/)
  if (span) return span[1] === 'a' ? indicator('ICHIMOKU_SENKOU_A', { conversion: 9, base: 26 }) : indicator('ICHIMOKU_SENKOU_B', { spanB: 52, base: 26 })
  const stochastic = text.match(/^(stoch(?:astic)?[ ]?rsi|stoch(?:astic)?)(?:\s+%?(k|d))?(?:\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\))?$/)
  if (stochastic) {
    const rsi = stochastic[1].endsWith('rsi')
    const line = (stochastic[2] ?? 'k').toUpperCase()
    if (!stochastic[2]) notes?.push(`${rsi ? 'Stochastic RSI' : 'Stochastic'} read as its %K line`)
    const smooth = { smoothK: Number(stochastic[4] ?? 3), smoothD: Number(stochastic[5] ?? 3) }
    const period = Number(stochastic[3] ?? 14)
    return indicator(`${rsi ? 'STOCH_RSI' : 'STOCHASTIC'}_${line}` as IndicatorType, rsi ? { period, stochPeriod: 14, ...smooth } : { period, ...smooth })
  }
  const width = text.match(new RegExp(`^(?:bollinger(?: bands?)?|bb)\\s*(width percentile(?: lookback \\d+)?|width|%b|percent b)${pair}$|^(bandwidth|%b|percent b)$`))
  if (width) {
    const span = width[1]?.match(/ lookback (\d+)$/)?.[1]
    const kind = (width[1] ?? width[4]).replace(/ lookback \d+$/, '')
    const type = kind === 'width percentile' ? 'BOLLINGER_WIDTH_PERCENTILE' : /b$/.test(kind) && kind !== 'bandwidth' ? 'BOLLINGER_PERCENT_B' : 'BOLLINGER_WIDTH'
    return indicator(type, { period: Number(width[2] ?? 20), multiplier: Number(width[3] ?? 2), ...(type === 'BOLLINGER_WIDTH_PERCENTILE' ? { lookback: Number(span ?? 100) } : {}) })
  }
  const ranked = text.match(/^atr percentile lookback (\d+)$/)
  if (ranked) return indicator('ATR_PERCENTILE', { period: 14, lookback: Number(ranked[1]) })
  const chandelier = text.match(new RegExp(`^chandelier (long|short)(?: exit| stop)?${pair}$`))
  if (chandelier) return indicator(chandelier[1] === 'long' ? 'CHANDELIER_LONG' : 'CHANDELIER_SHORT', { period: Number(chandelier[2] ?? 22), multiplier: Number(chandelier[3] ?? 3) })
  if (/^(?:psar|sar)$/.test(text)) return indicator('PSAR', { step: 0.02, max: 0.2 })
  if (/^(?:session|intraday) vwap$/.test(text)) return indicator('SESSION_VWAP')
  if (text === 'rsi divergence') return indicator('RSI_DIVERGENCE', { period: 14, lookback: 30 })
  const pattern = text.match(/^(bullish engulfing|bearish engulfing|hammer|shooting star|inside bar)$/)
  if (pattern) return indicator(pattern[1].replace(' ', '_').toUpperCase() as IndicatorType)
  const study = text.match(studyPattern)
  if (study) {
    const { type, period: fallback } = singlePeriod[study[2]]
    const period = study[1] ?? study[3] ?? study[5]
    if (!period) standard(`${type.replaceAll('_', ' ')}(${fallback}${type === 'SUPERTREND' ? ', 3' : ''})`)
    const parameters: Indicator['parameters'] = { period: Number(period ?? fallback) }
    if (study[4] && type !== 'SUPERTREND') return
    if (study[4]) parameters.multiplier = Number(study[4])
    else if (type === 'SUPERTREND') parameters.multiplier = 3
    if (type === 'ATR_PERCENTILE') parameters.lookback = 100
    return indicator(type, parameters, study[6] ? { source: study[6] as Indicator['source'] } : undefined)
  }
  if (text === 'vwap' || text === 'obv') return indicator(text.toUpperCase() as IndicatorType)
}

const oscillators = new Set<IndicatorType>(['RSI', 'STOCHASTIC_K', 'STOCHASTIC_D', 'STOCH_RSI_K', 'STOCH_RSI_D', 'MFI', 'CCI', 'WILLIAMS_R', 'ZSCORE'])

/** Canonical wording for whole phrases. Each pattern matches a complete rule, so no word is skipped. */
function expandPhrase(text: string, context: RuleContext): string | undefined {
  const entering = context.kind === 'entry'
  const long = (context.side ?? 'BUY') === 'BUY'
  const up = long === entering
  const note = (value: string) => { context.notes.push(value) }
  const subject = '(?:the )?(?:price|market|it|coin|btc|eth|sol)'
  const frame = text.match(new RegExp(`^(${timePattern})\\s+(?=(?:up|down)trend|trend|supertrend|macd|psar|golden|death|bullish macd|bearish macd|\\d+ ?(?:/|and) ?\\d+ (?:golden|death))`))
  const tf = frame ? `${frame[1]} ` : ''
  const body = frame ? text.slice(frame[0].length) : text

  if (/^(?:(?:the )?(?:price|market|it|trend|overall trend|bigger trend|major trend)?(?: is)?(?: in)?(?: an?| the)?(?: overall| strong| clear| major| larger)? ?)?(?:uptrend(?:ing|s)?|trending up|trend (?:is )?up|bull(?:ish)? (?:trend|market)|bullish trend|up)$/.test(body) && body !== 'up') {
    note(`An uptrend means the ${tf}50 EMA is above the 200 EMA`)
    return `${tf}50 ema above ${tf}200 ema`
  }
  if (/^(?:(?:the )?(?:price|market|it|trend|overall trend)?(?: is)?(?: in)?(?: an?| the)?(?: overall| strong| clear| major)? ?)?(?:downtrend(?:ing|s)?|trending down|bear(?:ish)? (?:trend|market))$/.test(body)) {
    note(`A downtrend means the ${tf}50 EMA is below the 200 EMA`)
    return `${tf}50 ema below ${tf}200 ema`
  }
  const trendFilter = text.match(new RegExp(`^(?:(${timePattern})\\s+)?(?:(\\d+)\\s+(ema|sma)|(ema|sma)\\s*\\(?(\\d+)\\)?)\\s+(?:(?:trend|regime|direction)(?:\\s+filter)?|filter)$`))
  if (trendFilter) {
    const average = `${trendFilter[1] ? `${trendFilter[1]} ` : ''}${trendFilter[2] ?? trendFilter[5]} ${trendFilter[3] ?? trendFilter[4]}`
    note(`The trend filter requires price ${long ? 'above' : 'below'} the ${average.toUpperCase()}`)
    return `price ${long ? 'above' : 'below'} ${average}`
  }
  const plainFilter = text.match(new RegExp(`^(?:(${timePattern})\\s+)?(?:trend|regime)(?:\\s+filter)$`))
  if (plainFilter) {
    const prefix = plainFilter[1] ? `${plainFilter[1]} ` : ''
    note(`The trend filter requires the ${prefix}50 EMA ${long ? 'above' : 'below'} the 200 EMA`)
    return `${prefix}50 ema ${long ? 'above' : 'below'} ${prefix}200 ema`
  }
  const trendState = body.match(/^supertrend(?:\s*\(\s*(\d+)\s*,\s*(\d+(?:\.\d+)?)\s*\))?\s+(?:is |turns? |flips? |goes |to be )*(?:(just )?)(bullish|bearish|green|red|up|down|buy|sell|long|short)(?: signal)?$/)
  if (trendState) {
    const direction = /^(?:bullish|green|up|buy|long)$/.test(trendState[4]) ? 'above' : 'below'
    const line = `supertrend(${trendState[1] ?? 10}, ${trendState[2] ?? 3})`
    return `price ${/\b(?:turns?|flips?|goes)\b/.test(body) ? 'crosses ' : ''}${direction} ${tf}${line}`
  }
  if (/^(?:stoch(?:astic)?|stoch(?:astic)? ?rsi)?\s*(?:rsi )?(?:is |gets? |it |becomes |market is )*(?:oversold|overbought)$/.test(text) || /^(?:rsi|price|it|market|mfi) (?:is |gets? |becomes |goes |turns )*(?:oversold|overbought)$/.test(text)) {
    const spoken = /\b(?:stoch\w*|mfi|rsi)\b/.test(text) ? text : (context.subject ?? context.previous)?.type.toLowerCase().replaceAll('_', ' ') ?? ''
    const name = /stoch\w* ?rsi/.test(spoken) ? 'stoch rsi k' : /stoch/.test(spoken) ? 'stochastic k' : /mfi/.test(spoken) ? 'mfi' : 'rsi'
    const [low, high] = name.startsWith('stoch') || name === 'mfi' ? [20, 80] : [30, 70]
    const sold = /oversold/.test(text)
    note(`${sold ? 'Oversold' : 'Overbought'} means ${name.toUpperCase()} ${sold ? `below ${low}` : `above ${high}`}`)
    return `${name} ${sold ? `below ${low}` : `above ${high}`}`
  }
  const macdState = body.match(/^macd\s+(?:is |turns? |goes |gives? an? |has an? |flips? )*(bullish|bearish|positive|negative|green|red|up|down)?\s*(cross(?:es|over|ing)?(?: over)?)?(?: (up|down|bullish|bearish|signal(?: line)?|zero(?: line)?))?$/)
  if (macdState && (macdState[1] || macdState[2])) {
    const word = macdState[1] ?? macdState[3]
    const direction = /^(?:bullish|positive|green|up)$/.test(word ?? '') ? 'above' : /^(?:bearish|negative|red|down)$/.test(word ?? '') ? 'below' : up ? 'above' : 'below'
    if (/zero/.test(macdState[3] ?? '')) return `${tf}macd crosses ${direction} 0`
    if (macdState[2]) {
      if (!/^(?:bull|bear|pos|neg|up|down|green|red)/.test(word ?? '')) note(`The MACD cross is read as crossing ${direction} its signal line`)
      return `${tf}macd crosses ${direction} ${tf}macd signal`
    }
    note(`${word === 'positive' || word === 'negative' ? `MACD ${word} means` : `MACD ${word} is read as`} its histogram ${direction} zero`)
    return `${tf}macd histogram ${/\b(?:turns?|flips?|goes)\b/.test(body) ? 'crosses ' : ''}${direction} 0`
  }
  const crossing = text.match(/^(stoch(?:astic)?(?: ?rsi)?)?\s*(?:is |it |and |now )*cross(?:es|ing)? (up|down|above|below)$/)
  const crossed = crossing?.[1] ? (/rsi/.test(crossing[1]) ? 'stoch rsi' : 'stochastic') : { STOCHASTIC_K: 'stochastic', STOCH_RSI_K: 'stoch rsi' }[context.previous?.type as 'STOCHASTIC_K']
  if (crossing && crossed) {
    note(`The ${crossed} cross is read as %K crossing %D`)
    return `${crossed} k crosses ${/^(?:up|above)$/.test(crossing[2]) ? 'above' : 'below'} ${crossed} d`
  }
  const volatility = text.match(/^atr (?:is )?(above|below|higher than|lower than) (?:its |the )?average$/)
  if (volatility) {
    const direction = /^(?:above|higher)/.test(volatility[1]) ? 'above' : 'below'
    note(`ATR ${direction} average means its percentile over the last 100 candles is ${direction} 50`)
    return `atr percentile ${direction} 50`
  }
  const histogram = text.match(/^(?:macd )?histogram (is |turns |flips |goes )?(positive|negative|green|red)$/)
  if (histogram) return `macd histogram ${histogram[1] && histogram[1] !== 'is ' ? 'crosses ' : ''}${/^(?:pos|gre)/.test(histogram[2]) ? 'above' : 'below'} 0`
  if (/^(?:there is |a |an |with )*(?:high |big |strong |huge )?volume(?: (?:spikes?|surges?|expansion|is high|confirmation|confirms|filter|breakout))?$|^(?:high|strong|heavy|rising|above[- ]average) volume$/.test(text)) {
    note('A volume spike means volume above 1.5 times the average of the preceding 20 candles')
    return 'volume above 1.5x 20-bar average volume 1 bar ago'
  }
  const multiple = text.match(new RegExp(`^(?:volume (?:is |spikes? (?:to |of )?|surges? to |hits |reaches )?(?:at least |above |over |more than |>=? ?)?(?:(twice|double)|(${numberPattern})\\s*(?:x|times)) (?:the |its |normal |usual |recent |higher than |bigger than |larger than |above |of )*(?:(\\d+)[- ]?(?:period |bar |candle )?)?average(?: volume)?|(${numberPattern})\\s*(?:x|times) (?:the )?(?:average )?volume)$`))
  if (multiple) return `volume above ${multiple[1] ? 2 : multiple[2] ?? multiple[4]}x ${multiple[3] ?? 20}-bar average volume`
  const lines = text.match(new RegExp(`^(?:the )?(${timePattern} )?(\\d+)(?: (${movingAverages}))?(?:\\s*[/x-]\\s*| and | )(\\d+) (${movingAverages})s?(?: (?:bullish |bearish |golden |death )?cross(?:es|over|overs|ing)?(?: each other)?)$|^(?:the )?(${timePattern} )?(${movingAverages})\\s*\\(?(\\d+)\\)?(?:\\s*[/x-]\\s*| and )(?:(?:${movingAverages})\\s*)?\\(?(\\d+)\\)?(?: (?:bullish |bearish )?cross(?:es|over|ing)?)$`))
  if (lines) {
    const frame = lines[1] ?? lines[6] ?? ''
    const name = lines[5] ?? lines[7]
    const periods = [Number(lines[2] ?? lines[8]), Number(lines[4] ?? lines[9])].sort((a, b) => a - b)
    const direction = /bearish|death/.test(text) ? 'below' : /bullish|golden/.test(text) ? 'above' : up ? 'above' : 'below'
    if (!/bearish|bullish|golden|death/.test(text)) note(`The ${periods.join('/')} ${name.toUpperCase()} cross is read as crossing ${direction}`)
    return `${frame}${periods[0]} ${lines[3] ?? name} crosses ${direction} ${frame}${periods[1]} ${name}`
  }
  const bareCross = text.match(/^(.+?) cross(?:es|ing|over)?\s+(?:over\s+)?(?!above|below|over|under|back|up|down)(?:with )?(?:the |its )?(.+)$/)
  if (bareCross && !/\b(?:up|upwards?|upside|down|downwards?|downside)$/.test(text) && !/\bcross/.test(bareCross[2]) && !comparatorPattern.test(bareCross[1])) {
    const left = parseOperand(bareCross[1])
    if (typeof left !== 'object') return
    const direction = up ? 'above' : 'below'
    note(`“${text}” is read as crossing ${direction}`)
    return `${bareCross[1]} crosses ${direction} ${bareCross[2]}`
  }
  const major = body.match(/^(?:(\d+)(?: day)? ?(?:\/|and|x|-) ?(\d+)(?: day)?(?: (sma|ema))?s? )?(golden|death) cross(?:over)?(?: (?:of|on|between|with)(?: the)? \(?(\d+)(?: day)?(?: (?:sma|ema))? ?(?:\/|and|x|-) ?(\d+)(?: day)?(?: (sma|ema))?s?\)?)?$/)
  if (major) {
    const periods = [Number(major[1] ?? major[5] ?? 50), Number(major[2] ?? major[6] ?? 200)].sort((a, b) => a - b)
    const average = major[3] ?? major[7] ?? 'sma'
    note(`A ${major[4]} cross means the ${periods[0]} ${average.toUpperCase()} crosses ${major[4] === 'golden' ? 'above' : 'below'} the ${periods[1]} ${average.toUpperCase()}`)
    return `${tf}${periods[0]} ${average} crosses ${major[4] === 'golden' ? 'above' : 'below'} ${tf}${periods[1]} ${average}`
  }
  const closing = text.match(/^(?:the )?(?:candle (?:is|turns|goes) |(?:candle |price |it )?(?:closes?|closing|finishes|ends) )(?:in the )?(green|red|bullish|bearish|up|down)$/)
  if (closing) return `close ${/^(?:g|bu|up)/.test(closing[1]) ? 'above' : 'below'} open`
  const zone = text.match(/^(.*\b(rsi|stoch\w*|mfi)\b.*) from (?:an? |the )?(oversold|overbought)(?: (?:territory|zone|area|levels?|region))?$/)
  if (zone) {
    const [low, high] = zone[2] === 'rsi' && !/stoch/.test(zone[1]) ? [30, 70] : [20, 80]
    return `${zone[1]} from ${zone[3] === 'oversold' ? `below ${low}` : `above ${high}`}`
  }
  const lost = text.match(new RegExp(`^(?:${subject} |close )?(loses|gives up|surrenders|falls through|reclaims|regains|recaptures|takes back|clears) (?!\\d+(?:\\.\\d+)?\\s*%)(?:the )?(.+)$`))
  if (lost) return `price crosses ${/^(?:rec|reg|t|cl)/.test(lost[1]) ? 'above' : 'below'} ${lost[2]}`
  const range = text.match(/^(?:price |it )?(?:breaks?|bursts?|pushes) out (?:of|from) (?:the |its |a )?(?:last |previous )?(\d+)[- ](?:candle|bar|period)s? range$/)
  if (range) return `close crosses ${long ? 'above' : 'below'} ${range[1]} bar ${long ? 'high' : 'low'}`
  const record = text.match(/^(?:(?:the )?(?:price|it|close) )?(?:(?:is |are )?(?:at|hits|makes|sets|reaches|prints|near) )?(?:its |the |an? )?(?:new )?(?:(lowest|highest)(?: (?:price|level|point|close))? (?:in|of|over|for) (?:the )?(?:last |past )?(\d+) (bar|candle|day|hour|week)s?|(\d+)[- ](bar|candle|day|hour|week)[- ](high|low))$/)
  if (record && /\b(?:hits|makes|sets|reaches|prints|new|lowest|highest)\b/.test(text)) {
    const high = record[1] === 'highest' || record[6] === 'high'
    return `close ${high ? 'above' : 'below'} ${record[2] ?? record[4]} ${record[3] ?? record[5]} ${high ? 'high' : 'low'}`
  }
  const breaksLevel = text.match(new RegExp(`^(?:price |it )?breaks (?:the )?\\$?(\\d[\\d,]*(?:\\.\\d+)?)(?: level| mark)?$`))
  if (breaksLevel) {
    note(`Breaking ${breaksLevel[1]} is read as crossing ${up ? 'above' : 'below'} it`)
    return `price crosses ${up ? 'above' : 'below'} ${breaksLevel[1]}`
  }
  const count = { one: 1, two: 2, three: 3, four: 4, five: 5 }
  const turned = text.match(/^(?:we get )?(?:the )?(?:first )?(green|red) (?:candle|bar|close) after (\d|one|two|three|four|five) (?:straight |consecutive )?(green|red)(?: candles?| bars?| ones?)?(?: in a row)?$/)
  if (turned && turned[1] !== turned[3]) {
    const earlier = Array.from({ length: count[turned[2] as 'two'] ?? Number(turned[2]) }, (_, index) => `close ${index + 1} bars ago ${turned[3] === 'green' ? 'above' : 'below'} open ${index + 1} bars ago`)
    return [`close ${turned[1] === 'green' ? 'above' : 'below'} open`, ...earlier].join(' and ')
  }
  const line = entering && context.atLine && !/\d$/.test(text.replace(/\(.*\)$/, '').replace(new RegExp(`\\b(?:${movingAverages}) \\d+$`), '')) ? parseOperand(text.replace(/^(?:at|near|on|off) (?:the )?/, '')) : undefined
  if (typeof line === 'object' && kindOf(line.type) === 'price' && line.type !== 'PRICE') {
    const name = text.replace(/^(?:at|near|on|off) (?:the )?/, '')
    note(`Trading at a line means the candle's ${long ? 'low' : 'high'} reached it`)
    return /^(?:BOLLINGER|KELTNER|DONCHIAN)/.test(line.type) ? `${long ? 'low <=' : 'high >='} ${name}` : `low <= ${name} and high >= ${name}`
  }
  const named = text.match(/^(?:an? )?(?:clean |clear |fresh )?(breakout|break|breakdown|cross|move|push|close|reclaim|loss|pull ?back|retest|dip|touch|test|bounce|rejection)(?: (?:above|below|over|under|of|to|off|at|on|from|through))+ (?:the )?(.+)$/)
    ?? text.match(/^(?:the )?(.+?) (reclaim|breakout|breakdown|loss|retest|touch|bounce|rejection)$/)
  if (named) {
    const [event, target] = /^(?:the )?(?:an? )?(?:clean |clear |fresh )?(?:breakout|break|breakdown|cross|move|push|close|reclaim|loss|pull|retest|dip|touch|test|bounce|rejection)/.test(text) ? [named[1], named[2]] : [named[2], named[1]]
    const operand = parseOperand(target)
    if (typeof operand === 'object' && kindOf(operand.type) === 'price') {
      if (/^(?:pull|retest|dip|touch|test)/.test(event)) return `price touches ${target}`
      if (/^(?:bounce|rejection)/.test(event)) return `price ${event === 'bounce' ? 'bounces off' : 'rejects'} ${target}`
      const down = /\b(?:below|under)\b/.test(text) || /^(?:breakdown|loss)/.test(event) ? true : /\b(?:above|over)\b/.test(text) || event === 'reclaim' ? false : !up
      return `price ${event === 'close' ? '' : 'crosses '}${down ? 'below' : 'above'} ${target}`
    }
  }
  const channelBreak = text.match(/^(?:an? )?(?:(\d+)[- ](?:period |bar |candle )?)?(donchian|keltner|bollinger|bb)(?: (?:channel|band)s?)?(?: (\d+))? (?:breakout|break|breakdown)$/)
  if (channelBreak) {
    const period = channelBreak[1] ?? channelBreak[3] ?? '20'
    const down = /breakdown$/.test(text) || !long
    if (channelBreak[2] === 'donchian') return `close crosses ${down ? 'below' : 'above'} ${period} bar donchian ${down ? 'low' : 'high'}`
    return `close crosses ${down ? 'below' : 'above'} ${down ? 'lower' : 'upper'} ${channelBreak[2]}(${period}, ${channelBreak[2] === 'keltner' ? '1.5' : '2'})`
  }
  const colored = body.match(/^(bullish|bearish) macd(?: line)?(?: signal)? cross(?:over|ing)?$/)
  if (colored) return `${tf}macd crosses ${colored[1] === 'bullish' ? 'above' : 'below'} ${tf}macd signal`
  // "From below 20" names the side a crossing starts on, so the crossing itself runs the other way.
  const turning = '(?:is |are |has |comes? |starts? )*(?:cross\\w*|turn\\w*|com(?:es?|ing)|cam?e|ris\\w+|mov\\w+|climb\\w*|bounc\\w+|break\\w*|push\\w*|recover\\w*|go(?:es|ing)|fall\\w*|drop\\w*|roll\\w*|hook\\w*)'
  const started = text.match(new RegExp(`^(.*?)\\s*\\b${turning}(?: back)?(?: (?:up|down|out|above|below|over|under|higher|lower|upwards?|downwards?|through))*(?: from)? from (?:(below|under|beneath|above|over) )(?:the )?(.+)$`))
    ?? text.match(new RegExp(`^(.*?)\\s*\\b${turning}(?: back)?(?: (?:up|down|out))?(?: (?:above|below|over|under|through))? from (?:(below|under|beneath|above|over) )(?:the )?(.+)$`))
  if (started) return `${started[1] || 'it'} crosses ${/^(?:below|under|beneath)$/.test(started[2]) ? 'above' : 'below'} ${started[3]}`
  const passing = text.match(new RegExp(`^(.*?)\\s*\\b${turning}(?: back)?(?: (?:up|down|above|below|over|under|through))* (?:the )?(.+?) from (below|under|beneath|above|over|underneath)$`))
  if (passing) return `${passing[1] || 'it'} crosses ${/^(?:below|under)/.test(passing[3]) || /^beneath$/.test(passing[3]) ? 'above' : 'below'} ${passing[2]}`
  const upward = text.match(/^(.+?) cross\w* (?:its |the )?(.+?) (?:up|upwards?|to the upside|down|downwards?|to the downside)$/)
  if (upward && !/^(?:up|down|above|below|over|under|back)\b/.test(upward[2])) return `${upward[1]} crosses ${/(?:up|upwards?|upside)$/.test(text) ? 'above' : 'below'} ${upward[2]}`
  const acting = text.match(/^(.+?) (?:is )?(?:act(?:s|ing)?|work(?:s|ing)?|hold(?:s|ing)?|serv(?:es|ing)) as (support|resistance)$/)
  if (acting) return `price ${acting[2] === 'support' ? 'bounces off' : 'rejects'} ${acting[1]}`
  const share = text.match(/^volume (?:is |at |reaches |hits )*(?:above |over |at least )?(\d{2,4})% (of|above|over|higher than) (?:the |its )*(?:(\d+)[- ]?(?:period |bar |candle )?)?average(?: volume)?$/)
  if (share) return `volume above ${share[2] === 'of' ? Number(share[1]) / 100 : 1 + Number(share[1]) / 100}x ${share[3] ?? 20}-bar average volume`
  const support = text.match(new RegExp(`^(?:${subject} |candle )?(?:is |gets? )?(bounc\\w+|rebound\\w*|finds? support|support|reject\\w*|fails?|turned away|rejection)(?: up| down| back)?(?: (?:off|from|at|on|by|of|against|above|below))*(?: of)? (?:the )?(.+?)(?: as (?:support|resistance))?$`))
  if (support) {
    const line = parseOperand(support[2])
    if (typeof line === 'object' && kindOf(line.type) === 'price' && line.type !== 'PRICE') {
      const rejected = /^(?:rej|fail|turned)/.test(support[1])
      note(rejected ? `A rejection means the candle reached ${support[2]} and closed below it` : `A bounce means the candle reached ${support[2]} and closed above it`)
      return rejected ? `high >= ${support[2]} and close below ${support[2]}` : `low <= ${support[2]} and close above ${support[2]}`
    }
  }
  const cloud = text.match(new RegExp(`^(?:${subject}|close|candle)?\\s*(?:is |are |closes? |trades? |stays? |breaks? (?:out )?|cross(?:es)? )*(above|below|over|under|out of|into|inside)\\s+(?:the )?(?:ichimoku |kumo )?(?:cloud|kumo)$`))
  if (cloud) {
    const crossing = /\b(?:breaks?|cross)/.test(text)
    const above = /^(?:above|over)$/.test(cloud[1])
    if (/^(?:out of|into|inside)$/.test(cloud[1])) return
    const [near, far] = above ? ['above', 'below'] : ['below', 'above']
    if (!crossing) return `price ${near} senkou a and price ${near} senkou b`
    return `price ${near} senkou a and price ${near} senkou b and (price 1 bar ago ${far} senkou a 1 bar ago or price 1 bar ago ${far} senkou b 1 bar ago)`
  }
  const cloudColor = text.match(/^(?:the )?(?:ichimoku )?(?:cloud|kumo) (?:is |turns )?(green|bullish|red|bearish)$/)
  if (cloudColor) return `senkou a ${/^(?:g|bu)/.test(cloudColor[1]) ? 'above' : 'below'} senkou b`
  if (/^(?:there is |there's |a |an |the |in )*(?:bollinger(?: bands?)? |bb |ttm |volatility )?(?:squeeze|bands? (?:are |is )?(?:squeezing|squeezed))(?: is on| happens| forms| fires)?$/.test(text)) {
    note('A squeeze means Bollinger Bands (20, 2) sat inside Keltner Channels (20, 1.5) on the previous candle')
    return 'upper bollinger(20, 2) 1 bar ago below upper keltner(20, 1.5) 1 bar ago and lower bollinger(20, 2) 1 bar ago above lower keltner(20, 1.5) 1 bar ago'
  }
  const extreme = text.match(/^(?:the )?(?:bollinger(?: bands?)? |bb )?(width|bandwidth|atr|volatility) (?:is |at |hits |reaches |makes |has )*(?:its |the |an? )?(lowest|smallest|tightest|narrowest|highest|widest|largest)(?: (?:level|point|value|reading|width))?(?: (?:in|of|over|for) (?:the )?(?:last |past )?(\d+) (?:bars?|candles?|periods?))?$/)
  if (extreme) {
    const name = /^(?:width|bandwidth)$/.test(extreme[1]) ? 'bb width percentile' : 'atr percentile'
    const low = /^(?:low|sm|t|n)/.test(extreme[2])
    note(`${name === 'atr percentile' ? 'ATR' : 'Bollinger width'} at its ${low ? 'lowest' : 'highest'} is measured against the previous ${extreme[3] ?? 100} candles`)
    return `${name} lookback ${extreme[3] ?? 100} ${low ? '<= 0' : '>= 100'}`
  }
  const flip = body.match(/^psar(?: dots?)? (?:(flips?|turns?|switches|goes|moves|is|are|becomes) )?(?:to )?(bullish|bearish|green|red|up|down|long|short|buy|sell|below price|above price)$/)
  if (flip) return `price ${flip[1] && !/^(?:is|are)$/.test(flip[1]) ? 'crosses ' : ''}${/^(?:bu[ly]|g|u|l|below)/.test(flip[2]) ? 'above' : 'below'} ${tf}psar`
  const reverses = body.match(/^(psar|supertrend)(?: dots?)? (?:flips?|reverses|changes?|switches|turns?)(?: (?:direction|again|back|over|sides?|against (?:us|me|the trade)))?$/)
  if (reverses) return `price crosses ${up ? 'above' : 'below'} ${tf}${reverses[1] === 'psar' ? 'psar' : 'supertrend(10, 3)'}`
  const market = text.match(/^(?:(?:the )?(?:market|price|it|trend)(?: is| gets| goes| looks)?(?: going| moving| trading)?|(?:in )?an?) ?(sideways|ranging|choppy|range[- ]?bound|flat|consolidating|trending(?: strongly)?|strong(?:ly trending)?|weak)(?: market| trend| range)?$/)
  if (market) {
    const quiet = !/^(?:trending|strong)/.test(market[1])
    note(`A ${quiet ? 'sideways' : 'strongly trending'} market means ADX(14) ${quiet ? 'below 20' : 'above 25'}`)
    return `adx ${quiet ? 'below 20' : 'above 25'}`
  }
  const aim = !entering && text.match(/^target (?:the )?(.+)$/)
  if (aim) {
    const line = parseOperand(aim[1])
    if (typeof line === 'object' && kindOf(line.type) === 'price' && !(context.brokeOut && /_(?:MIDDLE|LOWER|UPPER)$/.test(line.type))) return `price ${long ? '>=' : '<='} ${aim[1]}`
    return
  }
  const divergence = text.match(/^(?:there is |there's |a |an |rsi (?:shows |has |forms )?|regular )*(bullish|bearish)(?: rsi)?(?: regular)? divergence(?: (?:on|in|with)(?: the)? rsi| forms| appears| is confirmed)?$/)
  if (/^(?:a |an )?(?:rsi )?divergence$/.test(text)) return `rsi divergence = ${up ? 1 : -1}`
  if (divergence) return `rsi divergence = ${divergence[1] === 'bullish' ? 1 : -1}`
  const pattern = text.match(/^(?:there is |there's |a |an |we get |on )*(bullish engulfing|bearish engulfing|engulfing|hammer|shooting star|inside bar|inside candle)(?: candles?| pattern| bar| forms| appears| prints)*$/)
  if (pattern) {
    const name = pattern[1] === 'engulfing' ? `${up ? 'bullish' : 'bearish'} engulfing` : pattern[1].replace('inside candle', 'inside bar')
    return `${name} = 1`
  }
  const streak = text.match(/^(\d|two|three|four|five)?\s*(?:consecutive |straight )?(green|red|bullish|bearish|up|down) (?:candles?|bars?)(?: in a row| close| closes)?$/)
  if (streak) {
    const count = { two: 2, three: 3, four: 4, five: 5 }[streak[1]] ?? Number(streak[1] ?? 1)
    const direction = /^(?:gr|bu|up)/.test(streak[2]) ? 'above' : 'below'
    return Array.from({ length: count }, (_, index) => index ? `close ${index} bars ago ${direction} open ${index} bars ago` : `close ${direction} open`).join(' and ')
  }
  const span = '(?:(?:or more |or less )?(?:in|within|over|during|inside|across) (?:the |a )?(?:(?:last|past|previous|single) )?|(?:the |a )?(?:last|past) )(?:(\\d+|an?|one|two|three) ?)?(candles?|bars?|minutes?|mins?|hours?|hrs?|days?|weeks?)'
  const move = text.match(new RegExp(`^(?:${subject}\\s+)?(?:has |is |was |went |goes )?(drop(?:s|ped)?|f[ae]ll(?:s|en)?|dump(?:s|ed)?|declines?|loses?|lost|slides?|down|ris(?:es|en)|rose|rall(?:y|ies|ied)|pump(?:s|ed)?|gain(?:s|ed)?|up|jump(?:s|ed)?|crash(?:es|ed)?|rips?|ripped|surges?|surged|spikes?|spiked|moons?|soars?|rockets?|explodes?|tanks?|tanked|plunges?|plunged|slumps?|sinks?|nukes?|moves? up|moves? down)\\s+(?:(?:by|above|at least|over|around)\\s+)*(${numberPattern})\\s*%\\s*${span}$`))
    ?? text.match(new RegExp(`^(?:${subject}\\s+)?(?:is |at )?([+-])(${numberPattern})\\s*%\\s*${span}$`))
  const change = text.match(new RegExp(`^(?:the )?(?:(\\d+) ?)?(h|hours?|d|days?|candles?|bars?|minutes?)(?:ly)? (?:price )?change (?:is )?(above|below|over|under|less than|lower than|greater than|<|>) (-?${numberPattern})\\s*%?$`))
  if (move || change) {
    const word = { an: 1, a: 1, one: 1, two: 2, three: 3 }
    const amount = move ? move[3] : change![1]
    const count = word[amount as 'an'] ?? Number(amount ?? 1)
    const unit = { m: 'minute', h: 'hour', d: 'day', w: 'week', c: 'candle', b: 'candle' }[(move ? move[4] : change![2])[0]]!
    const limit = move ? `${/^(?:dr|f|du|de|do|c|lo|sli|slu|sin|tan|plu|nu|-|moves? d)/.test(move[1]) ? 'below -' : 'above '}${move[2]}` : `${change![3]} ${change![4]}`
    if (unit === 'candle') return `roc(${count}) ${limit}`
    const minutes = { minute: 1, hour: 60, day: 1_440, week: 10_080 }[unit]! * count
    const base = context.timeframe && Number(context.timeframe.slice(0, -1)) * { m: 1, h: 60, d: 1_440, w: 10_080 }[context.timeframe.at(-1) as 'm']
    if (base && minutes % base === 0 && minutes / base <= 500) return `roc(${minutes / base}) ${limit}`
    return `${{ minute: '1m', hour: '1h', day: '1d', week: '1w' }[unit]} roc(${count}) ${limit}`
  }
  const touch = text.match(/^(?:(?:the )?(?:price|it|candle|close) )?(?:touches|taps|tags|hits|reaches|touch|hit|reach)\s+(?:the )?((?:upper|lower) .+|.+ (?:upper|lower)(?: band)?)$/)
  const reached = text.match(new RegExp(`^(?:${subject} |candle )?(?:touch(?:es)?|taps?|tags?|tests?|retests?) (?:the )?(.+)$`))
  if (reached && !touch) {
    const line = parseOperand(reached[1])
    if (typeof line === 'object' && kindOf(line.type) === 'price' && line.type !== 'PRICE') return `low <= ${reached[1]} and high >= ${reached[1]}`
  }
  if (touch) return /upper/.test(touch[1]) ? `high >= ${touch[1]}` : `low <= ${touch[1]}`
  const spread = text.match(new RegExp(`^(.+?)\\s+(?:is\\s+)?(?:above\\s+|at least\\s+)?(${numberPattern})\\s*% (above|below) (.+)$`))
  if (spread && !comparatorPattern.test(spread[1])) return `${spread[1]} ${spread[3]} ${(100 + (spread[3] === 'above' ? 1 : -1) * parseNumber(spread[2])) / 100}x ${spread[4]}`
  const denied = text.match(/^(.+?) (?:is |are )?(?:not|isn't|is not) (overbought|oversold|above|below|over|under)\s*(.*)$/)
  if (denied) {
    if (denied[2] === 'overbought') return `${denied[1]} at most 70`
    if (denied[2] === 'oversold') return `${denied[1]} at least 30`
    return `${denied[1]} ${/^(?:above|over)$/.test(denied[2]) ? 'at most' : 'at least'} ${denied[3]}`
  }
  const level = text.match(new RegExp(`^(?:(.+?)\\s+)?(?:hits|reaches|gets to|touches|is at|at|hit|reach)\\s+(\\$?${numberPattern})$`))
  if (level) {
    const name = level[1]?.replace(/^(?:it|the rsi)$/, match => match === 'it' ? '' : 'rsi') || undefined
    const operand = name ? parseOperand(name) : context.subject ?? { type: 'PRICE' as const }
    if (typeof operand !== 'object') return
    const value = parseNumber(level[2].replace('$', ''))
    if (oscillators.has(operand.type) && !level[2].includes('$') && value <= 100) {
      const rising = entering ? value >= 50 : context.subjectLevel !== undefined && operand.type === context.subject?.type ? value > context.subjectLevel : long
      return `${name ?? 'it'} ${rising ? '>=' : '<='} ${level[2]}`
    }
    if (entering) return
    return `${name ?? 'price'} ${long ? '>=' : '<='} ${level[2]}`
  }
  const within = text.match(new RegExp(`^(.+?) (?:is )?within (${numberPattern})\\s*% (?:of|from) (.+)$`)) ?? text.match(new RegExp(`^(.+?) (?:is )?(?:near|close to) (.+?) (?:within|by) (${numberPattern})\\s*%$`))
  if (within) {
    const [amount, line] = /^\d/.test(within[2]) ? [within[2], within[3]] : [within[3], within[2]]
    const share = parseNumber(amount)
    return `${within[1]} <= ${(100 + share) / 100}x ${line} and ${within[1]} >= ${(100 - share) / 100}x ${line}`
  }
  const arrives = text.match(new RegExp(`^(price|it) (drops?|falls?|dips?|rises?|climbs?|goes up|goes down) to (\\$?${numberPattern})$`))
  if (arrives) return `price ${/^(?:dr|fa|di|goes d)/.test(arrives[2]) ? '<=' : '>='} ${arrives[3]}`
  const exitLevel = !entering && text.match(/^((?:the |a )?(?:yesterday's|\d+[ -](?:bar|candle|day|hour|week|period))[ -](?:donchian )?(high|low))$/)
  if (exitLevel) return long === (exitLevel[2] === 'low') ? `price ${long ? 'below' : 'above'} ${exitLevel[1]}` : `price ${long ? '>=' : '<='} ${exitLevel[1]}`
  const bareLevel = entering && text.match(new RegExp(`^((?:${timePattern} )?(?:rsi|mfi|cci|stochastic|stoch rsi)) (\\d+)$`))
  if (bareLevel) {
    const falls = Number(bareLevel[2]) < 50
    note(`“${text}” is read as ${bareLevel[1].toUpperCase()} at or ${falls ? 'below' : 'above'} ${bareLevel[2]}`)
    return `${bareLevel[1]} ${falls ? '<=' : '>='} ${bareLevel[2]}`
  }
  const exitValue = !entering && text.match(/^(rsi|mfi|cci|stochastic|stoch rsi)(?: level)?(?: of| =)? (\d+)$/)
  if (exitValue) return `${exitValue[1]} hits ${exitValue[2]}`
  const exitBand = !entering && text.match(/^(?:(?:price |it )?(?:reaches|hits|touches|gets to|returns to|reverts to|at) )?((?:upper|lower|middle|mid) (?:bollinger(?: band)?|bb|band|keltner(?: channel)?))$/)
  if (exitBand && context.brokeOut) return `price ${long ? '<=' : '>='} ${exitBand[1]}`
  if (exitBand && !exitBand[1].startsWith(long ? 'lower' : 'upper')) return `price ${long ? '>=' : '<='} ${exitBand[1]}`
  if (/^(?:a |the )?(?:trend )?(?:reversal|trend reverses|supertrend flips?|supertrend reverses|flips)$/.test(text) && /supertrend/.test(text)) return `price crosses ${up ? 'above' : 'below'} supertrend(10, 3)`
}

const trailingFrame = new RegExp(`^(.+?)\\s+(?:on|in)\\s+(?:the\\s+)?(${timePattern})(?:\\s+(?:chart|candles?|bars?|timeframe|tf|time frame))?$`)

const shifted = (atoms: Atom[], candles: number): Atom[] => {
  const back = (operand: Indicator): Indicator => candles ? { ...operand, offset: (operand.offset ?? 0) + candles } : operand
  return atoms.map(atom => ({ ...atom, left: back(atom.left), right: typeof atom.right === 'object' ? back(atom.right) : atom.right }))
}

/** One alternative per candle, for a rule that held at any time in the last candles. */
function anyOf(groups: Atom[][] | undefined, count: number): Atom[][] | undefined {
  if (!groups || groups.length !== 1 || count < 1 || groups[0].some(atom => atom.left.type.startsWith('TIME_SINCE_'))) return
  return Array.from({ length: count }, (_, candles) => shifted(groups[0], candles))
}

/** Repeats a state rule on each of the last candles. A crossing happens once, so it cannot last. */
function holdFor(groups: Atom[][] | undefined, count: number): Atom[][] | undefined {
  if (!groups || groups.length !== 1 || count < 1 || groups[0].some(atom => atom.comparator.startsWith('CROSSES_') || atom.left.type.startsWith('TIME_SINCE_'))) return
  return [Array.from({ length: count }, (_, candles) => shifted(groups[0], candles)).flat()]
}

function parseComparison(source: string, context: RuleContext): Atom | undefined {
  const timing = source.match(/^(?:after\s+)?(\d+(?:\.\d+)?)\s*(second|minute|min|hour|hr|day|week|candle|bar)s?(?:\s+(in (?:the |a )?(?:trade|position)|after entry|since (?:the )?last trade|pass(?:es|ed)?|elapsed))?$/)
  if (timing) {
    const units: Record<string, number> = { second: 1, minute: 60, min: 60, hour: 3600, hr: 3600, day: 86400, week: 604800 }
    const frameSeconds = context.timeframe && Number(context.timeframe.slice(0, -1)) * { m: 60, h: 3600, d: 86400, w: 604800 }[context.timeframe.at(-1) as 'm']
    const unit = units[timing[2]] ?? frameSeconds
    if (!unit) return
    return { left: { type: timing[3]?.startsWith('since') ? 'TIME_SINCE_LAST_TRADE' : 'TIME_SINCE_ENTRY' }, comparator: 'GREATER_THAN_OR_EQUAL', right: Number(timing[1]) * unit }
  }
  let text = source.replace(/^(?:the|its|current)\s+/, '').replace(/\b(?:is|are|has|starts?|just|have)\s+(?=cross)/g, '').replace(/\bcross(?:ing|ed)\b/g, 'crosses')
    .replace(/^(?:we|(?:a |this |the )?(?:candle|bar)) (?=clos|break|trad|cross|are |stay|hold)/, 'price ')
    .replace(new RegExp(`^(${timePattern} )(?:close|closes|closed) (?=above|below|over|under)`), '$1price ')
    // "Close above" and "breaks above" speak about price even after a rule on another indicator.
    .replace(/^(closes?|closed|closing|trades?|trading|breaks?)\s+(?=(?:back\s+|out\s+)?(?:above|below|over|under)\b)/, (_match, verb: string) => /^br/.test(verb) ? `price ${verb} ` : 'price ')
    .replace(/\bcross(?:es|ed|ing)?\s+(?:back\s+)?(?:to\s+)?(?:up\s+)?(?:above|over|up(?: through)?)\b/g, 'cross above')
    .replace(/\bcross(?:es|ed|ing)?\s+(?:back\s+)?(?:down\s+)?(?:below|under|down(?: through)?)\b/g, 'cross below')
    .replace(/\b(?:drops?|dips?|falls?|sinks?|moves?|rises?|climbs?|goes|gets?|breaks?|pushes|jumps|flips?|switches|closes? back|is back|reclaims?)\s+(?:back\s+)?(?:out\s+)?(?:up\s+)?(?:above|over)\b/g, 'cross above')
    .replace(/\b(?:drops?|dips?|falls?|sinks?|moves?|rises?|climbs?|goes|gets?|breaks?|slips?|flips?|switches|closes? back|is back|loses)\s+(?:back\s+)?(?:down\s+)?(?:below|under)\b/g, 'cross below')
    .replace(/\breclaims\b/g, 'cross above')
    .replace(/\b(?:has been|have been|closes?|closed|closing|stays?|remains?|holds?|trades?|trading|sits?|is|are|was)\s+(?:still\s+|currently\s+)?(above|below|under|over)\b/g, '$1')
    .replace(/\b(?:improving|increasing|growing|expanding)$/, 'rising').replace(/\b(?:declining|weakening|decreasing|shrinking)$/, 'falling')
    .replace(/\b(?:and is|is|are)\s+(rising|falling)\b/, '$1')
    .replace(/\b(?:sloping|slopes|pointing|trending|moving|going)\s+up(?:wards?)?$/, 'rising').replace(/\b(?:sloping|slopes|pointing|trending|moving|going)\s+down(?:wards?)?$/, 'falling')
    .replace(/\bexceeds?\b/g, 'above').replace(/\b(?:greater|higher) than or equal to\b/g, '>=')
    .replace(/\b(?:less|lower) than or equal to\b/g, '<=')
    .replace(/\b(?:is )?(?:equal to|equals)\b/g, 'equals')
    .replace(/\b(?:moves|goes|cross above) from below to above\b/g, 'cross above')
    .replace(/\btwice (?:the |its )?/g, '2x ').replace(/\bdouble (?:the |its )?/g, '2x ')
  const breakout = text.match(/^(.*?)\bbreaks?(?:out)?(?: out)?(?: of)?\s+(?:the\s+)?(.+)$/)
  if (breakout && !comparatorPattern.test(text)) {
    const direction = /\b(?:low|lower)\b/.test(breakout[2]) ? 'below' : /\b(?:high|upper)\b/.test(breakout[2]) ? 'above' : undefined
    if (!direction) return
    text = `${breakout[1] || 'price '}cross ${direction} ${breakout[2]}`
  }
  const slope = text.match(/^(.+?)\s+(rising|falling)$/)
  if (slope) {
    const operand = parseOperand(slope[1], context.notes)
    if (typeof operand !== 'object') return
    context.previous = { ...operand, offset: undefined }
    return { left: operand, comparator: slope[2] === 'rising' ? 'GREATER_THAN' : 'LESS_THAN', right: { ...operand, offset: (operand.offset ?? 0) + 1 } }
  }
  const tail = text.match(trailingFrame)
  const trailing = tail ? asTimeframe(tail[2]) : undefined
  if (tail) text = tail[1]
  const match = text.match(comparatorPattern)
  if (!match || match.index === undefined) return
  const leftText = text.slice(0, match.index).trim()
  const pronoun = /^(?:it|this|that)?$/.test(leftText)
  const rightText = text.slice(match.index + match[0].length).trim()
  if (comparatorPattern.test(rightText)) return
  // "Daily close above daily open" compares one finished candle with itself, so only a base price meets the running period's open.
  const opened = /^(?:\d+ ?[mhdw]|daily|weekly|hourly) /.test(leftText) ? undefined : currentOpen(rightText)
  if (opened && opened !== context.timeframe) context.notes.push(openNote(opened))
  const right = opened ? opened === context.timeframe ? { type: 'PRICE' as const, timeframe: undefined, source: 'open' as const } : { type: 'PRICE' as const, timeframe: opened, source: 'close' as const }
    : parseVolumeAverage(leftText, rightText) ?? parseOperand(rightText, context.notes)
  if (right === undefined) return
  let left = pronoun ? undefined : parseOperand(leftText, context.notes)
  if (pronoun) {
    const continues = context.previous && (typeof right === 'object' ? kindOf(context.previous.type) === kindOf(right.type) : !rightText.includes('$') && !(oscillators.has(context.previous.type) && Math.abs(Number(right)) > 300))
    if (!leftText && continues) left = { ...context.previous! }
    const useSubject = !left && context.subject && oscillators.has(context.subject.type) && typeof right === 'number' && right <= 100 && !rightText.includes('$')
    left ??= useSubject ? { ...context.subject! } : { type: 'PRICE' }
    if (useSubject) context.notes.push(`${leftText ? `“${leftText}”` : `“${source}”`} refers to ${context.subject!.type.replaceAll('_', ' ')}`)
  }
  if (typeof left !== 'object') return
  context.previous = { ...left, offset: undefined }
  let resolved = right
  const movingAverage = new RegExp(`^(?:${movingAverages})$`, 'i')
  if (typeof right === 'number' && movingAverage.test(left.type) && !rightText.includes('$') && Number.isInteger(right) && right >= 2 && right <= 300) {
    resolved = { ...left, parameters: { period: right } }
    context.notes.push(`“${left.type} ${match[0]} ${right}” compares it with the ${right}-period ${left.type}`)
  }
  if (typeof resolved === 'object') {
    if (left.timeframe && !resolved.timeframe && resolved.type !== 'PRICE') resolved.timeframe = left.timeframe
    if (left.type === 'MACD' && resolved.type === 'MACD_SIGNAL' && !resolved.parameters) resolved.parameters = left.parameters
    if (resolved.timeframe && !left.timeframe && left.type !== 'PRICE' && resolved.type !== 'PRICE' && kindOf(left.type) === kindOf(resolved.type) && !/^\d+[mhdw]\s/.test(rightText)) left.timeframe = resolved.timeframe
  }
  if (trailing) {
    context.trailing.push(trailing)
    if (typeof resolved === 'object' && !resolved.timeframe) resolved.timeframe = trailing
    if ((left.type !== 'PRICE' || typeof resolved !== 'object') && !left.timeframe) left.timeframe = trailing
  }
  return { left, comparator: comparators[match[0]], right: resolved }
}

function parseVolumeAverage(left: string, right: string): Indicator | undefined {
  if (!/\bvolume(?: is)?$/.test(left)) return
  if (/^(?:the |that of the )?(?:previous|prior|last) (?:candle|bar)(?:'s)?(?: volume)?$/.test(right)) return { type: 'VOLUME', timeframe: undefined, offset: 1 }
  const average = right.match(new RegExp(`^(?:(${numberPattern})\\s*(?:x|times)\\s*)?(?:the |its )*(?:(\\d+)[- ]?(?:period|bar|candle)?[- ]?)?(?:average|sma|mean|normal)(?:\\s*\\(?(\\d+)\\)?)?$`))
  if (average) return { type: 'VOLUME_SMA', timeframe: undefined, parameters: { period: Number(average[2] ?? average[3] ?? 20), ...(average[1] ? { factor: parseNumber(average[1]) } : {}) } }
}

const kinds: Array<[string, RegExp]> = [
  ['price', /^(?:PRICE|[SEWH]MA|DEMA|TEMA|VWAP|SESSION_VWAP|SUPERTREND|PSAR|HIGHEST|LOWEST|BOLLINGER_(?:UPPER|LOWER|MIDDLE)|KELTNER_\w+|DONCHIAN_\w+|ICHIMOKU_\w+|CHANDELIER_\w+)$/],
  ['macd', /^MACD/], ['stochastic', /^STOCHASTIC/], ['stochRsi', /^STOCH_RSI/],
  ['directional', /^(?:ADX|PLUS_DI|MINUS_DI)$/], ['aroon', /^AROON/], ['volume', /^VOLUME/],
]
const kindOf = (type: IndicatorType) => kinds.find(([, pattern]) => pattern.test(type))?.[0] ?? type

/** Two operands in different units, such as RSI and a price average, never form a meaningful rule. */
export function unitError(rule: Pick<Condition, 'left' | 'right'>): string | undefined {
  if (typeof rule.right !== 'object' || kindOf(rule.left.type) === kindOf(rule.right.type)) return
  return `${rule.left.type.replaceAll('_', ' ')} and ${rule.right.type.replaceAll('_', ' ')} use different units. What should ${rule.left.type.replaceAll('_', ' ')} be compared with?`
}

/** Rewrites wording that spans several rules before the text is split on "and" and "or". */
function expandLists(text: string): string {
  const line = `(?:\\d+ (?:${movingAverages})|(?:${movingAverages}) \\(?\\d+\\)?|vwap|supertrend|(?:upper|lower|middle) (?:bollinger(?: band)?|band|bb|keltner(?: channel)?)|(?:bollinger|keltner) (?:upper|lower|middle)(?: band)?)`
  return text
    .replace(new RegExp(`\\b((?:price|close|it) (?:(?:is|closes?|stays?|trades?) )?)(above|below|over|under) (?:all of )?((?:(?:the )?${line}(?:, ?|,? and ))+(?:the )?${line})(?! (?:cross|above|below|over|under|is\\b|rising|falling|[<>]))`, 'g'),
      (_match, lead: string, side: string, list: string) => list.split(/, ?and |, ?| and /).map(name => `${lead}${side} ${name}`).join(' and '))
    .replace(/\b(?:drops?|falls?|dips?|goes) (?:below|under) (\S+)(?:,| and)* then (?:it )?(?:crosses|comes|climbs|gets|closes|moves|rises|goes) (?:back )?(?:up )?(?:above|over)(?: (?:it|\1))?(?=\s|$|,)/g, 'crosses above $1')
    .replace(new RegExp(`\\b(engulfing|hammer|shooting star|inside bar)(?: candles?| pattern| bar)? (?:at|on|off|near|around) (?:the )?(${line})`, 'g'), '$1 and price touches $2')
    .replace(new RegExp(`\\b(?:dips?|drops?|falls?|pulls? back|comes? down|retraces?|touches|tests?|retests?|taps?|tags?|wicks?)(?: (?:to|into|below|under|through|at))? (?:the )?(${line})(?:,| and| but| then)+ (?:then )?(?:it )?(?:closes?|closed|finishes|ends)(?: back)? (above|below) (?:it|the line)\\b`, 'g'),
      (_match, name: string, side: string) => `${side === 'above' ? 'bounces' : 'rejects'} ${name}`)
    .replace(new RegExp(`\\b(price|it) (?:dips?|drops?|falls?|pulls? back|comes? down|retraces?) (?:to|into) (?:the )?(${line})`, 'g'), '$1 touches $2')
    .replace(/\b(stoch(?:astic)?(?: ?rsi)?) k (cross\w* (?:above|below)) (?:the )?(?:%?d|signal)(?: line)? from (?:the )?(below|above|under|over) (\d+)/g,
      (_match, name: string, cross: string, side: string, level: string) => `${name} k ${cross} ${name} d and ${name} k 1 bar ago ${side} ${level}`)
    .replace(/\b(\d+)(?: day)?(?: (?:ema|sma))? (?:and|&) (?:the )?(\d+)(?: day)?(?=(?: day)?(?: (?:ema|sma)s?)? (?:golden|death|cross\b|crossover))/g, '$1/$2')
    .replace(new RegExp(`\\b(${movingAverages}) (\\d+)(?: and |, ?|/)(?:the )?(?:${movingAverages} )?(\\d+)(?= (?:bullish |bearish )?cross)`, 'g'), '$2/$3 $1')
    .replace(/\b((?:golden |death |bullish |bearish )?cross(?:over)?) (?:of|between|on) (?:the )?(\d+)(?: (ema|sma))?(?: and |\/)(?:the )?(\d+)(?: (ema|sma))?s?\b/g,
      (_match, cross: string, fast: string, before: string | undefined, slow: string, after: string | undefined) => `${fast}/${slow} ${after ?? before ?? 'sma'} ${cross}`)
    .replace(/\b(engulfing|hammer|shooting star|inside bar)(?: candles?| pattern| bar)?,? (?:that (?:is |closes )|closing |closed |closes |forms |while |with (?:the )?(?:price|close) )?(above|below) /g, '$1 and close $2 ')
    .replace(/\b(macd(?: line)?) (cross\w* (?:above|below)) (?:the |its )?(?:macd )?signal(?: line)? (?:while |when )?(?:it is )?(below|above) (?:the )?(?:zero|0)(?: line)?\b/g, '$1 $2 signal and macd $3 0')
    .replace(/\b(\S+(?: \d+)?) (?:was|were|has been) (above|below|over|under) (-?\d+(?:\.\d+)?) (\d+) (?:candles?|bars?) ago\b/g, '$1 $4 candles ago $2 $3')
    .replace(/\b(engulfing|hammer|shooting star|inside bar|divergence)((?: candle| pattern)?) (?:at|when|while|if|where)\b/g, '$1$2 and')
    .replace(/\bis (above|below|over|under) (\S+) now\b/g, '$1 $2')
    .replace(/ (?:in|during) (?:an? |the )?(?:clear |strong |overall )?(uptrend|downtrend)\b/g, ' and $1')
    .replace(/\b(?:both )?(rsi|mfi|stochastic|stoch rsi|cci)(?: and |, )(rsi|mfi|stochastic|stoch rsi|cci) (?:are |is )?(?:both )?(above|below|over|under|<|>) (-?\d+)\b/g, '$1 $3 $4 and $2 $3 $4')
    .replace(/\b(stoch(?:astic)?(?: ?rsi)?) k (cross\w* (?:above|below)) (?:the )?(?:%?d|signal)(?: line)?\b(?: (?:while )?(below|above|under|over) (\d+))?/g,
      (_match, name: string, cross: string, side?: string, level?: string) => `${name} k ${cross} ${name} d${side ? ` and ${name} k ${side} ${level}` : ''}`)
    .replace(new RegExp(`(\\S+(?: \\S+)?) (?:is )?between (${numberPattern}) and (${numberPattern})`, 'g'), (_match, name: string, low: string, high: string) => {
      const subject = name.replace(/^(?:and|when|if|or|with|,)\s+/, '')
      const lead = name.slice(0, name.length - subject.length)
      return `${lead}${subject} above ${low} and ${subject} below ${high}`
    })
    .replace(new RegExp(`\\b(price|close|it) ((?:\\w+ ){0,3}?)(above|below|over|under) (?:both )?(?:the )?(?:(${movingAverages}) )?(\\d+)(?: and | & |/)(?:the )?(\\d+)(?: (${movingAverages})s?)?(?!\\s*(?:rsi|adx|cci|mfi|atr|${movingAverages}|period|bar|candle|x\\b|%|\\.?\\d|cross|above|below|over|under|is\\b|rising|falling|>|<))`, 'g'),
      (match, name: string, verb: string, side: string, before: string | undefined, a: string, b: string, after: string | undefined) => {
        const average = before ?? after
        return average ? `${name} ${verb}${side} ${a} ${average} and ${name} ${verb}${side} ${b} ${average}` : match
      })
    .replace(new RegExp(`\\b(price|close|it) ((?:\\w+ ){0,3}?)(above|below) (?:both )?(?:the )?((?:\\d+ (?:${movingAverages})|vwap|supertrend)) and (?:the )?((?:\\d+ (?:${movingAverages})|vwap|supertrend))(?! (?:cross|above|below|over|under|is|rising|falling|>|<))`, 'g'),
      '$1 $2$3 $4 and $1 $2$3 $5')
    .replace(new RegExp(`((?:\\d+ )?(?:${movingAverages})(?: ?\\(?\\d+\\)?)?|price) (?:is )?(>|<|above|below) ((?:\\d+ )?(?:${movingAverages})(?: ?\\(?\\d+\\)?)?) (?:is )?(>|<|above|below) ((?:\\d+ )?(?:${movingAverages})(?: ?\\(?\\d+\\)?)?)`, 'g'),
      '$1 $2 $3 and $3 $4 $5')
}

export function splitTopLevel(expression: string, separator: RegExp): string[] {
  const tokens = expression.matchAll(new RegExp(`[()]|${separator.source}`, 'g'))
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (const token of tokens) {
    if (token[0] === '(') depth++
    else if (token[0] === ')') depth--
    else if (depth === 0) {
      parts.push(expression.slice(start, token.index).trim())
      start = token.index + token[0].length
    }
  }
  return [...parts, expression.slice(start).trim()]
}

const hasTopLevel = (text: string, word: RegExp) => splitTopLevel(text, word).length > 1

/**
 * Turns commas into grouping. A comma before "and" or "or" closes the rules before it, so
 * "A or B, and C" is (A or B) and C. A bare comma joins the way the next connective does.
 */
function resolveCommas(text: string, notes: string[]): string | undefined {
  if (!hasTopLevel(text, /,/)) return text
  const segments = splitTopLevel(text.replace(/^\s*,|,\s*$/g, ''), /,/).filter(Boolean).map(segment => {
    const lead = segment.match(/^(and|or)\s+/)
    return { join: lead?.[1], text: lead ? segment.slice(lead[0].length) : segment }
  })
  if (segments.length === 1) return segments[0].text
  const stated = segments.slice(1).some(segment => segment.join)
  if (!stated && segments.some(segment => hasTopLevel(segment.text, /\bor\b/)) && segments.some(segment => hasTopLevel(segment.text, /\band\b/))) return
  // "RSI < 30, MFI < 20 or CCI < -100" lists alternatives, while a trend rule before such a pair is a filter on it.
  const oscillator = /^\(?(?:\w+ )?(?:rsi|stoch\w*|mfi|cci|williams|macd|z-?score)\b/
  for (let index = segments.length - 1; index > 0; index--) {
    const segment = segments[index]
    if (segment.join) continue
    const listed = hasTopLevel(segment.text, /\bor\b/)
    segment.join = listed ? segments.slice(0, index + 1).every(part => oscillator.test(part.text)) ? 'or' : 'and' : segments[index + 1]?.join ?? 'and'
    if (listed) notes.push(`“${segments[index - 1].text}, ${segment.text}” is read as ${segment.join === 'or' ? 'any one of these' : `${segments[index - 1].text}, together with either ${segment.text}`}`)
  }
  const joins = new Set(segments.slice(1).map(segment => segment.join))
  return segments.slice(1).reduce((grouped, segment) => joins.size > 1
    ? `(${grouped}) ${segment.join} (${segment.text})` : `${grouped} ${segment.join} (${segment.text})`, `(${segments[0].text})`)
}

const opposites: Partial<Record<Condition['comparator'], Condition['comparator']>> = {
  GREATER_THAN: 'LESS_THAN_OR_EQUAL', LESS_THAN: 'GREATER_THAN_OR_EQUAL', GREATER_THAN_OR_EQUAL: 'LESS_THAN', LESS_THAN_OR_EQUAL: 'GREATER_THAN',
}

/** The rules under which none of the given alternatives holds. A crossing is one moment, so its absence is no useful filter. */
export function negateGroups(groups: Atom[][]): Atom[][] | undefined {
  let result: Atom[][] = [[]]
  for (const group of groups) {
    const alternatives: Atom[] = []
    for (const atom of group) {
      const flag = atom.comparator === 'EQUAL' && Math.abs(Number(atom.right)) === 1
      const comparator = flag ? Number(atom.right) === 1 ? 'LESS_THAN' : 'GREATER_THAN' : opposites[atom.comparator]
      if (!comparator) return
      alternatives.push({ ...atom, comparator })
    }
    result = result.flatMap(previous => alternatives.map(atom => [...previous, atom]))
    if (result.length * result[0].length > 80) return
  }
  return result
}

export function parseGroups(input: string, context: RuleContext): Atom[][] | undefined {
  context.previous = undefined
  let text = input.trim().replace(/^(?:if|when|once|on|whenever|only (?:if|when))\s+/, '').replace(/[.,;\s]+$/, '').replace(/^[,;.\s]+/, '')
  if (!text) return
  text = expandLists(text)
    // "Either A or B" is one unit wherever it stands.
    .replace(/((?:^|\band |, ?))either (.+?)(?=, ?(?:and|but|plus|while|with)\b|$)/, (match, lead: string, choice: string) => /\bor\b/.test(choice) ? `${lead}(${choice})` : match)
  const gated = text.match(/^(.+?),?\s+(?:but only (?:if|when|while|in)|only (?:if|when|while)|while|and only (?:if|when)|as long as|provided(?: that)?|but only)\s+(.+)$/)
  if (gated) text = `(${gated[1]}) and (${gated[2]})`
  text = text.replace(/\b(?:while|plus|but|confirmed by|along with|together with|with)\b/g, 'and').replace(/\band\s+(?:and\s+)+/g, 'and ').replace(/\b(and|or)\s+(?:also\s+|if\s+|when\s+)+/g, '$1 ')
    .replace(/\b(?:must|has to|have to|needs to|should|can) (?:also )?(?:be|stay|remain)\b/g, 'is').replace(/\band(?=\s*,|\s*$)/g, '')

  const expression = (source: string, depth = 0): Atom[][] | undefined => {
    if (depth > 12) return
    const expr = resolveCommas(source, context.notes)
    if (!expr) return
    if (hasTopLevel(expr, /\bor\b/) && hasTopLevel(expr, /\band\b/) && !/[()]/.test(expr)) {
      context.notes.push(`“${expr}” is read as ${splitTopLevel(expr, /\bor\b/).map(part => `(${part})`).join(' or ')}. Add commas or brackets to group it differently`)
    }
    for (const [operator, pattern] of [['or', /\bor\b/], ['and', /\band\b/]] as const) {
      const parts = splitTopLevel(expr, pattern)
      if (parts.length === 1) continue
      let groups: Atom[][] = operator === 'and' ? [[]] : []
      for (const part of parts) {
        const result = expression(part, depth + 1)
        if (!result) return
        groups = operator === 'and' ? groups.flatMap(group => result.map(other => [...group, ...other])) : groups.concat(result)
        if (groups.reduce((n, group) => n + group.length, 0) > 80) return
      }
      return groups
    }
    if (expr.startsWith('(') && expr.endsWith(')')) return expression(expr.slice(1, -1).trim(), depth + 1)
    const denial = expr.match(/^(?:not|no|there is no|there's no|without)\s+(?:an?\s+)?(.+)$/)
    if (denial) {
      const denied = expression(denial[1], depth + 1)
      return denied && negateGroups(denied)
    }
    const leaf = expr.replace(/^(?:a|an|the|current|today's)\s+(?!\d+ (?:period|bar))/, '')
      .replace(/(?<=\b(?:cross(?:over)?|engulfing|hammer|star|divergence|squeeze|spike|breakout)(?: candle| pattern)?) (?:happens?|occurs?|forms?|appears?|prints?|shows up|triggers?|fires?|(?:is )?confirmed|comes in|takes place|signal)$/, '')
      .replace(/^(?:we're|we are|it's|it is|btc is) (?=above|below|over|under)/, '')
      .replace(/^(?:we (?:get|have|see) |there(?:'s| is) )(?:an? |the )?/, '')
      .replace(/^(?:last |current |latest |signal |closed )?(?:candle|bar|candlestick) (?:is|forms|prints|shows|makes|closes(?: as)?|was) (?:an? )?(?=(?:bullish |bearish )?engulfing|hammer|shooting|inside)/, '')
    const lasting = leaf.match(/^(.+?) for (?:at least |the )?(?:last |past )?(\d|two|three|four|five) (?:consecutive |straight |closed )?(?:candles?|bars?)(?: in a row)?$/)
    if (lasting) return holdFor(expression(lasting[1].replace(/\b(?:has|have) (?:been|stayed|closed)\b|\bcloses?\b(?= (?:above|below))/, '').replace(/\s+/g, ' ').trim(), depth + 1), { two: 2, three: 3, four: 4, five: 5 }[lasting[2]] ?? Number(lasting[2]))
    const recently = leaf.match(/^(.+?) (?:at any point )?(?:with)?in the (?:last|past|previous) (\d|10|two|three|four|five) (?:candles?|bars?)$/)
    if (recently) return anyOf(expression(recently[1].replace(/\b(?:was|were|has been|went)\b/, '').replace(/\s+/g, ' ').trim(), depth + 1), { two: 2, three: 3, four: 4, five: 5 }[recently[2]] ?? Number(recently[2]))
    const heading = context.previous && leaf.match(/^(?:it )?(?:is |still |now |also )*(rising|falling|(?:turning|heading|curling|moving|pointing|going) (?:up|down)|climbing|dropping|increasing|decreasing)$/)
    if (heading) {
      const left = { ...context.previous! }
      return [[{ left, comparator: /^(?:rising|climb|incr)|up$/.test(heading[1]) ? 'GREATER_THAN' : 'LESS_THAN', right: { ...left, offset: (left.offset ?? 0) + 1 } }]]
    }
    const phrase = expandPhrase(leaf, context)
    if (phrase && phrase !== leaf) return expression(phrase, depth + 1)
    // "4h RSI is oversold" and "RSI is oversold on 4h" put the whole phrase on that timeframe.
    const tail = leaf.match(trailingFrame)
    const head = tail ? undefined : leaf.match(new RegExp(`^(${timePattern})\\s+(.+)$`))
    const inner = tail?.[1] ?? head?.[2]
    const framed = inner && expandPhrase(inner, context)
    if (framed && framed !== inner) {
      const timeframe = asTimeframe(tail?.[2] ?? head![1])
      const groups = expression(framed, depth + 1)
      if (tail) context.trailing.push(timeframe)
      const place = (operand: Indicator): Indicator => operand.timeframe || operand.type.startsWith('TIME_SINCE_') ? operand : { ...operand, timeframe }
      return groups?.map(group => group.map(atom => ({ ...atom, left: tail && atom.left.type === 'PRICE' && typeof atom.right === 'object' ? atom.left : place(atom.left), right: typeof atom.right === 'object' ? place(atom.right) : atom.right })))
    }
    const atom = parseComparison(leaf, context)
    return atom && !unitError(atom) ? [[atom]] : undefined
  }
  return expression(text)
}

export function toConditions(groups: Atom[][], kind: string): Condition[] {
  let id = 0
  return groups.flatMap((group, groupIndex) => group.map((atom, index) => ({
    ...atom,
    id: `${kind}-${++id}`,
    logicalOperator: groupIndex < groups.length - 1 && index === group.length - 1 ? 'OR' as const : 'AND' as const,
  })))
}

export function toGroups(conditions: Condition[]): Condition[][] {
  const groups: Condition[][] = [[]]
  conditions.forEach((condition, index) => {
    groups.at(-1)!.push(condition)
    if (condition.logicalOperator === 'OR' && index < conditions.length - 1) groups.push([])
  })
  return groups.filter(group => group.length)
}

const flipped: Partial<Record<Condition['comparator'], Condition['comparator']>> = {
  GREATER_THAN: 'LESS_THAN', LESS_THAN: 'GREATER_THAN', GREATER_THAN_OR_EQUAL: 'LESS_THAN_OR_EQUAL', LESS_THAN_OR_EQUAL: 'GREATER_THAN_OR_EQUAL',
  CROSSES_ABOVE: 'CROSSES_BELOW', CROSSES_BELOW: 'CROSSES_ABOVE',
}
const swaps: Array<[IndicatorType, IndicatorType]> = [
  ['BOLLINGER_UPPER', 'BOLLINGER_LOWER'], ['KELTNER_UPPER', 'KELTNER_LOWER'], ['DONCHIAN_HIGH', 'DONCHIAN_LOW'], ['HIGHEST', 'LOWEST'],
  ['CHANDELIER_LONG', 'CHANDELIER_SHORT'], ['PLUS_DI', 'MINUS_DI'], ['AROON_UP', 'AROON_DOWN'],
  ['BULLISH_ENGULFING', 'BEARISH_ENGULFING'], ['HAMMER', 'SHOOTING_STAR'],
]
const neutral = /^(?:ADX|VOLUME|VOLUME_SMA|ATR|ATR_PERCENT|ATR_PERCENTILE|CHOPPINESS|BOLLINGER_WIDTH|BOLLINGER_WIDTH_PERCENTILE|INSIDE_BAR|TIME_SINCE_\w+)$/
const paired = /^(?:PLUS_DI|MINUS_DI|AROON_UP|AROON_DOWN|BULLISH_ENGULFING|BEARISH_ENGULFING|HAMMER|SHOOTING_STAR)$/

/** The same rule for the other direction, or undefined when it has no mirror, such as a fixed price level. */
export function mirrorConditions(conditions: Condition[], prefix: string): Condition[] | undefined {
  const swap = (operand: Indicator): Indicator => {
    const swapped = swaps.flatMap(([a, b]) => [[a, b], [b, a]] as const).find(([from]) => from === operand.type)?.[1]
    const source = operand.source === 'high' ? 'low' : operand.source === 'low' ? 'high' : operand.source
    return { ...operand, type: swapped ?? operand.type, ...(source ? { source } : {}) }
  }
  const mirrored: Condition[] = []
  for (const [index, condition] of conditions.entries()) {
    const { left, right, comparator } = condition
    const base = { ...condition, id: `${prefix}-${index + 1}` }
    if (neutral.test(left.type)) {
      mirrored.push(base)
    } else if (paired.test(left.type)) {
      mirrored.push({ ...base, left: swap(left), right: typeof right === 'object' ? swap(right) : right })
    } else if (typeof right === 'object') {
      mirrored.push({ ...base, left: swap(left), comparator: flipped[comparator] ?? comparator, right: swap(right) })
    } else {
      const level = Number(right)
      let opposite: number | undefined
      if (/^(?:RSI|STOCHASTIC_|STOCH_RSI_|MFI)/.test(left.type) && left.type !== 'RSI_DIVERGENCE') opposite = 100 - level
      else if (left.type === 'WILLIAMS_R') opposite = -100 - level
      else if (left.type === 'BOLLINGER_PERCENT_B') opposite = +(1 - level).toFixed(6)
      else if (/^(?:CCI|MACD|MACD_SIGNAL|MACD_HISTOGRAM|ZSCORE|SLOPE|CMF|CHANGE_PCT|RSI_DIVERGENCE)$/.test(left.type)) opposite = level === 0 ? 0 : -level
      if (opposite === undefined) return
      mirrored.push({ ...base, comparator: flipped[comparator] ?? comparator, right: opposite })
    }
  }
  return mirrored
}
