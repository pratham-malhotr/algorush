import { StrategyDSLSchema, type Action, type Condition, type Indicator, type RiskParameters, type StrategyDSL, type Timeframe } from '@/lib/types/strategy'

const assets: Record<string, string> = {
  bitcoin: 'BTC', ethereum: 'ETH', solana: 'SOL', cardano: 'ADA', dogecoin: 'DOGE',
  avalanche: 'AVAX', chainlink: 'LINK', litecoin: 'LTC', polkadot: 'DOT',
  ripple: 'XRP', polygon: 'POL', tron: 'TRX', 'binance coin': 'BNB', beam: 'BEAMX',
}
const cryptoTickers = 'btc|eth|sol|xrp|bnb|ada|doge|dot|avax|link|ltc|uni|atom|arb|op|apt|sui|near|trx|pepe|shib|pol|render|inj|ton|beamx|aave|bch|fil'
const equities: Record<string, string> = {
  aapl: 'AAPL', apple: 'AAPL', nvda: 'NVDA', nvidia: 'NVDA', tsla: 'TSLA', tesla: 'TSLA',
  msft: 'MSFT', microsoft: 'MSFT', amzn: 'AMZN', amazon: 'AMZN', spy: 'SPY', qqq: 'QQQ',
}
const timePattern = String.raw`(?:\b(?:1|3|5|15|30)[ -]?(?:m(?:in(?:ute)?s?)?)\b|\b(?:1|2|4)[ -]?(?:h(?:r|our)?s?)\b|\b1[ -]?(?:d(?:ay)?|w(?:eek)?)s?\b|\b(?:hourly|daily|weekly)\b)`
const numberPattern = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`
const parseNumber = (value: string) => Number(value.replaceAll(',', ''))
const comparators: Record<string, Condition['comparator']> = {
  'cross above': 'CROSSES_ABOVE', 'cross below': 'CROSSES_BELOW',
  'at least': 'GREATER_THAN_OR_EQUAL', 'at most': 'LESS_THAN_OR_EQUAL',
  '>=': 'GREATER_THAN_OR_EQUAL', '<=': 'LESS_THAN_OR_EQUAL',
  'greater than': 'GREATER_THAN', 'higher than': 'GREATER_THAN', 'above': 'GREATER_THAN', 'over': 'GREATER_THAN', '>': 'GREATER_THAN',
  'less than': 'LESS_THAN', 'lower than': 'LESS_THAN', 'below': 'LESS_THAN', 'under': 'LESS_THAN', '<': 'LESS_THAN',
  'equals': 'EQUAL', '==': 'EQUAL', '=': 'EQUAL',
}
const comparatorPattern = new RegExp(
  Object.keys(comparators).map(key => /[a-z]/.test(key) ? `\\b${key}\\b` : key).join('|'),
)
const exitStart = /\bexit\s*:|(?<!signal )(?<!signal candle )\b(?:exit|close|cover)\s+(?:(?:the|my)\s+)?(?:position\s+)?(?:when|if|once|on|after)\b|\bsell\s+(?:when|if)\b/i

interface Compilation {
  strategy: StrategyDSL
  assumptions: string[]
}
export type MissingStrategyField = 'market' | 'side' | 'entry'
export type StrategyConstraints = Partial<Pick<StrategyDSL, 'instruments' | 'timeframe' | 'entryConditions' | 'exitConditions' | 'filters'>> & {
  action?: Partial<Action>
  riskParameters?: RiskParameters
}
type Result = Compilation | { clarification: string; missing?: MissingStrategyField; tryProvider?: boolean; constraints?: StrategyConstraints }

export function addStrategyDetail(draft: string, answer: string, missing: MissingStrategyField): string | undefined {
  draft = collapseWhitespace(draft)
  const cleaned = collapseWhitespace(answer).trim().replace(/[.;?!]+$/, '')
  const exitIndex = draft.search(exitStart)
  const entry = exitIndex < 0 ? draft : draft.slice(0, exitIndex)
  const exit = exitIndex < 0 ? '' : `. ${draft.slice(exitIndex)}`
  if (missing === 'market') {
    const market = getInstrument(cleaned.toLowerCase())
    if (!market || cleaned.toLowerCase().replace(/^(?:use |trade |on )/, '') !== market.phrase) return
    const section = entry.search(/(?:[.;]|\r?\n)\s*entry\s*:/i)
    if (section >= 0) return `${draft.slice(0, section).trimEnd()} on ${market.symbol}${draft.slice(section)}`
    const split = entry.search(/\b(?:when|if|whenever|once)\b/i)
    if (split < 0) return entry.trimEnd().replace(/[.;?!]+$/, '') + ' on ' + market.symbol + exit
    return draft.slice(0, split).trimEnd() + ' on ' + market.symbol + ' ' + draft.slice(split)
  }
  if (missing === 'side') {
    const side = cleaned.match(/^(?:go |enter |use )?(long|short|buy|sell)(?: positions?)?$/i)
    if (side) return side[1] + ' ' + draft
    return
  }
  if (!/^(?:when|if|once)\b/i.test(cleaned) && !parseRules(cleaned.toLowerCase(), 'entry')) return
  return entry.trimEnd().replace(/[.;?!]+$/, '') + ' when ' + cleaned.replace(/^(?:when|if|once)\s+/i, '') + exit
}

function asTimeframe(value: string): Timeframe {
  if (value === 'hourly') return '1h'
  if (value === 'daily') return '1d'
  if (value === 'weekly') return '1w'
  return value.replace(/^(\d+)[ -]?([mhdw]).*$/, '$1$2') as Timeframe
}

function getInstrument(text: string): (StrategyDSL['instruments'][number] & { phrase: string }) | undefined {
  const pair = text.match(/\b([a-z0-9]{1,15})[/-](usdt|usdc|usd|btc|eth|eur|fdusd)\b/) ??
    text.match(/\b([a-z0-9]{2,12}?)(usdt|usdc|fdusd)\b/)
  if (pair) return { phrase: pair[0], symbol: `${pair[1]}/${pair[2]}`.toUpperCase(), assetClass: /^(eur|gbp|jpy|cad|aud|chf|nzd)\//i.test(pair[0]) ? 'FOREX' : 'CRYPTO' }
  const equity = text.match(new RegExp(`\\b(${Object.keys(equities).join('|')})\\b`))
  if (equity) return { phrase: equity[0], symbol: equities[equity[1]], assetClass: 'EQUITY' }
  const crypto = text.match(new RegExp(`\\b(${Object.keys(assets).join('|')}|${cryptoTickers})\\b`))
  if (crypto) return { phrase: crypto[0], symbol: `${assets[crypto[1]] ?? crypto[1].toUpperCase()}/USDT`, assetClass: 'CRYPTO' }
}

function parseOperand(raw: string): Condition['right'] | undefined {
  let text = raw.trim().replace(/^the\s+/, '').replace(/\s+(?:is|are|to be)$/, '')
  const lag = text.match(/\s+(\d+)\s+(?:candle|bar)s? ago$|^(?:previous|prior)\s+/)
  const offset = lag ? Number(lag[1] ?? 1) : undefined
  if (lag) text = text.replace(lag[0], '').trim()
  const timeframeMatch = text.match(new RegExp(`^(${timePattern})\\s+|\\s+(?:on\\s+)?(${timePattern})(?:\\s+(?:chart|candles?|bars?))?$`))
  const timeframe = timeframeMatch ? asTimeframe(timeframeMatch[1] ?? timeframeMatch[2]) : undefined
  if (timeframeMatch) text = text.replace(timeframeMatch[0], '').trim()
  const factorMatch = text.match(new RegExp(`^(${numberPattern})\\s*x\\s*`))
  if (factorMatch) text = text.slice(factorMatch[0].length).trim()
  const factor = factorMatch ? parseNumber(factorMatch[1]) : undefined
  const number = text.match(new RegExp(`^(-?\\$?${numberPattern})\\s*%?$`))
  if (number && !timeframe && factor === undefined && offset === undefined) return parseNumber(number[1].replace('$', ''))

  const indicator = (type: Indicator['type'], parameters?: Indicator['parameters'], extras?: Partial<Indicator>): Indicator => ({
    type, timeframe, ...(offset === undefined ? {} : { offset }), parameters: factor === undefined ? parameters : { ...parameters, factor }, ...extras,
  })
  const price = text.match(/^(?:current\s+)?(?:(?:candle|bar)\s+)?(price|close|closing price|open|opening price|high|low|hl2|hlc3|ohlc4)$/)
  if (price) {
    const source = price[1] === 'price' || price[1] === 'closing price' ? 'close'
      : price[1] === 'opening price' ? 'open' : price[1] as Indicator['source']
    return indicator('PRICE', undefined, { source })
  }
  if (/^(?:trading )?volume$/.test(text)) return indicator('VOLUME')
  const volume = text.match(/^(?:(\d+)[ -](?:bar |candle )?(?:average volume|volume average|volume sma)|(?:average volume|volume sma)\s*\(?(\d+)\)?|sma\s*\(?(\d+)\)?\s+(?:of )?volume)$/)
  if (volume) return indicator('VOLUME_SMA', { period: Number(volume[1] ?? volume[2] ?? volume[3]) })
  const band = text.match(/^(upper|lower|middle)\s+(?:bollinger(?: bands?)?|bb)\s*(?:\((\d+)\s*,\s*(\d+(?:\.\d+)?)\))?$/)
  if (band) return indicator(`BOLLINGER_${band[1].toUpperCase()}` as Indicator['type'], { period: Number(band[2] ?? 20), multiplier: Number(band[3] ?? 2) })
  const keltner = text.match(/^(upper|lower)\s+keltner(?: channel)?\s*\(\s*(\d+)\s*,\s*(\d+(?:\.\d+)?)\s*\)$/)
  if (keltner) return indicator(keltner[1] === 'upper' ? 'KELTNER_UPPER' : 'KELTNER_LOWER', { period: Number(keltner[2]), multiplier: Number(keltner[3]) })
  const channel = text.match(/^(?:the )?(?:(\d+)[ -](?:bar|candle|period)[ -])?(?:donchian (high|low)|(highest high|lowest low))(?:\s*\((\d+)\))?$/)
  if (channel) return indicator(channel[2] === 'high' || channel[3] === 'highest high' ? 'DONCHIAN_HIGH' : 'DONCHIAN_LOW', { period: Number(channel[1] ?? channel[4] ?? 20) })
  const macd = text.match(/^(?:macd(?: line)?|(macd (?:signal|histogram)|signal(?: line)?|histogram))\s*(?:\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\))?$/)
  if (macd) return indicator(macd[1]?.includes('signal') ? 'MACD_SIGNAL' : macd[1]?.includes('histogram') ? 'MACD_HISTOGRAM' : 'MACD',
    macd[2] ? { fast: Number(macd[2]), slow: Number(macd[3]), signal: Number(macd[4]) } : undefined)
  const change = text.match(/^(?:change(?:_pct| percent| %)|rate of change|roc)\s*\(\s*(\d+)\s*\)$/)
  if (change) return indicator('CHANGE_PCT', { period: Number(change[1]) })
  const ichimoku = text.match(/^(?:ichimoku\s+)?(tenkan|kijun)(?:[- ]sen)?(?:\s*\(\s*(\d+)\s*,\s*(\d+)\s*\))?$/)
  if (ichimoku) return indicator(ichimoku[1] === 'tenkan' ? 'ICHIMOKU_TENKAN' : 'ICHIMOKU_KIJUN',
    { conversion: Number(ichimoku[2] ?? 9), base: Number(ichimoku[3] ?? 26) })
  const stochastic = text.match(/^stochastic\s+(k|d)\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/)
  if (stochastic) return indicator(stochastic[1] === 'k' ? 'STOCHASTIC_K' : 'STOCHASTIC_D',
    { period: Number(stochastic[2]), smoothK: Number(stochastic[3]), smoothD: Number(stochastic[4]) })
  const periods = 'ema|sma|wma|hma|rsi|atr|adx|cci|supertrend|williams r|stochastic k|stochastic d'
  const study = text.match(new RegExp(`^(?:(\\d+)[ -](?:period[ -])?)?(${periods})(?:\\s*\\(\\s*(\\d+)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)|\\s+(\\d+))?(?:\\s+(?:of|using)\\s+(close|open|high|low|hl2|hlc3|ohlc4))?$`))
  if (study) {
    const type = study[2].toUpperCase().replaceAll(' ', '_') as Indicator['type']
    const period = study[1] ?? study[3] ?? study[5]
    const defaultPeriods: Partial<Record<Indicator['type'], number>> = {
      EMA: 20, SMA: 20, HMA: 20, WMA: 20, CCI: 20, SUPERTREND: 10,
    }
    const parameters: Indicator['parameters'] = { period: Number(period ?? defaultPeriods[type] ?? 14) }
    if (study[4] && type !== 'SUPERTREND') return
    if (study[4]) parameters.multiplier = Number(study[4])
    else if (type === 'SUPERTREND') parameters.multiplier = 3
    return indicator(type, parameters, study[6] ? { source: study[6] as Indicator['source'] } : undefined)
  }
  if (text === 'vwap' || text === 'obv') return indicator(text.toUpperCase() as Indicator['type'])
}

function parseAtom(text: string): Omit<Condition, 'id' | 'logicalOperator'> | undefined {
  const timing = text.match(/^(?:after\s+)?(\d+(?:\.\d+)?)\s*(second|minute|hour|day)s?(?:\s+(in (?:the )?trade|after entry|since (?:the )?last trade))?$/)
  if (timing) {
    const units: Record<string, number> = { second: 1, minute: 60, hour: 3600, day: 86400 }
    return { left: { type: timing[3]?.startsWith('since') ? 'TIME_SINCE_LAST_TRADE' : 'TIME_SINCE_ENTRY' }, comparator: 'GREATER_THAN_OR_EQUAL', right: Number(timing[1]) * units[timing[2]] }
  }
  text = text.replace(/^the\s+/, '')
    .replace(/\bgolden cross\b/, '50 sma cross above 200 sma').replace(/\bdeath cross\b/, '50 sma cross below 200 sma')
    .replace(/\bcross(?:es|ed|ing)?\s+(?:back\s+)?(above|below)\b/g, 'cross $1')
    .replace(/\b(?:drops?|falls?|moves?|rises?)\s+(above|over)\b/g, 'cross above')
    .replace(/\b(?:drops?|falls?|moves?|rises?)\s+(below|under)\b/g, 'cross below')
    .replace(/\b(?:closes?|stays?|is)\s+(above|below|under|over)\b/g, '$1')
    .replace(/\b(?:and is|is)\s+(rising|falling)\b/, '$1')
    .replace(/\bexceeds?\b/g, 'above').replace(/\b(?:greater|higher) than or equal to\b/g, '>=')
    .replace(/\b(?:less|lower) than or equal to\b/g, '<=')
    .replace(/\b(?:moves|goes)\s+from\s+below\s+to\s+above\b/g, 'cross above')
  const slope = text.match(/^(.+?)\s+(rising|falling)$/)
  if (slope) {
    const operand = parseOperand(slope[1])
    if (typeof operand !== 'object') return
    return { left: operand, comparator: slope[2] === 'rising' ? 'GREATER_THAN' : 'LESS_THAN', right: { ...operand, offset: (operand.offset ?? 0) + 1 } }
  }
  const match = text.match(comparatorPattern)
  if (!match || match.index === undefined) return
  const leftText = text.slice(0, match.index).trim()
  let left = parseOperand(leftText)
  if (!left && !leftText) left = { type: 'PRICE' }
  const right = parseOperand(text.slice(match.index + match[0].length))
  if (typeof left !== 'object' || right === undefined) return
  if (typeof right === 'object' && left.timeframe && !right.timeframe) right.timeframe = left.timeframe
  if (left.type === 'MACD' && typeof right === 'object' && right.type === 'MACD_SIGNAL' && !right.parameters) right.parameters = left.parameters
  return { left, comparator: comparators[match[0]], right }
}

function parseRules(input: string, kind: 'entry' | 'exit'): Condition[] | undefined {
  // Convert parenthesized AND/OR expressions to the DSL's OR of AND groups.
  const text = input.trim().replace(/^either\s+/, '').replace(/^(?:if|when|once|on)\s+/, '').replace(/[.,;\s]+$/, '')
  if (!text) return
  const split = (expr: string, operator: 'and' | 'or') => {
    const tokens = expr.matchAll(new RegExp(`[()]|\\b${operator}\\b`, 'g'))
    const parts: string[] = []
    let depth = 0
    let start = 0
    for (const token of tokens) {
      if (token[0] === '(') depth++
      else if (token[0] === ')') depth--
      else if (depth === 0) {
        parts.push(expr.slice(start, token.index).trim())
        start = token.index + token[0].length
      }
    }
    return [...parts, expr.slice(start).trim()]
  }
  type Atom = Omit<Condition, 'id' | 'logicalOperator'>
  function expression(expr: string, depth = 0): Atom[][] | undefined {
    if (depth > 12) return
    for (const operator of ['or', 'and'] as const) {
      const parts = split(expr, operator)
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
    const atom = parseAtom(expr)
    return atom ? [[atom]] : undefined
  }
  const groups = expression(text)
  if (!groups) return
  let id = 0
  return groups.flatMap((group, groupIndex) => group.map((atom, index) => ({
    ...atom,
    id: `${kind}-${++id}`,
    logicalOperator: groupIndex < groups.length - 1 && index === group.length - 1 ? 'OR' : 'AND',
  })))
}

const editStart = /^(?:please\s+)?(?:(?:now|also)\s+)?(?:change|set|adjust|tighten|loosen|switch|use|make|increase|decrease|replace|add|remove|disable|update|modify)\b/

export function isStrategyEdit(text: string): boolean {
  return editStart.test(text.toLowerCase().trim().replace(/^apply this tweak to [^:]+:\s*/, ''))
}

function ruleWithoutOptions(rule: string, options: Array<RegExpMatchArray | null>): string {
  for (const option of options) {
    if (option?.[0]) rule = rule.replace(option[0], ' ')
  }
  let previous: string
  do {
    previous = rule
    rule = rule.replace(/[.,;\s]+$/, '').replace(/[.,;\s]+(?:and|then|also|with|using|use|allocate|a|an|of|the|at|to|for)$/, '')
  } while (previous !== rule)
  return rule.trim()
}

function replaceIndicatorPeriod(text: string, current: StrategyDSL): Result | undefined {
  const edit = text.match(/^(?:please\s+)?replace\s+(?:the\s+)?(?:(entry|exit)\s+)?(ema|sma|wma|hma|rsi|atr|adx|cci|donchian high|donchian low)\((\d+)\)\s+with\s+\2\((\d+)\)\s*[.?!]?(?:\s*keep\s+(?:every other|all other)\s+rules?\s+(?:the same|unchanged)\s*[.?!]?)?$/)
  if (!edit) return
  const [, side, name, before, after] = edit
  const type = name.toUpperCase().replaceAll(' ', '_')
  const period = Number(after)
  if (period < 1 || period > 500) return { clarification: 'Use an integer indicator lookback from 1 to 500 candles.' }
  const matches = (value: Condition['right']): value is Indicator =>
    typeof value === 'object' && value.type === type && value.parameters?.period === Number(before)
  const candidates = [
    ...(side === 'exit' ? [] : current.entryConditions),
    ...(side === 'entry' ? [] : current.exitConditions ?? []),
  ].flatMap(rule => [rule.left, rule.right].filter(matches))
  const settings = new Set(candidates.map(operand => JSON.stringify([operand.timeframe ?? current.timeframe,
    operand.source ?? 'close', operand.offset ?? 0, Object.entries(operand.parameters ?? {}).sort()])))
  if (settings.size !== 1 || (!side && current.entryConditions.some(rule => matches(rule.left) || matches(rule.right)) &&
      current.exitConditions?.some(rule => matches(rule.left) || matches(rule.right)))) {
    return { clarification: `Which ${name.toUpperCase()}(${before}) should change? Specify the entry or exit rule and its timeframe.` }
  }
  const update = (rules: Condition[]) => rules.map(rule => ({
    ...rule,
    left: matches(rule.left) ? { ...rule.left, parameters: { ...rule.left.parameters, period } } : rule.left,
    right: matches(rule.right) ? { ...rule.right, parameters: { ...rule.right.parameters, period } } : rule.right,
  }))
  return { assumptions: [], strategy: {
    ...current,
    entryConditions: side === 'exit' ? current.entryConditions : update(current.entryConditions),
    exitConditions: side === 'entry' || !current.exitConditions ? current.exitConditions : update(current.exitConditions),
  } }
}

function compileEntryFilters(text: string): { text: string; filter?: NonNullable<StrategyDSL['filters']>[number] } {
  const header = text.split(/\b(?:when|if|whenever|once)\b/, 1)[0]
  const session = header.match(/\bonly during (?:the )?(london and new york overlap|new york and london overlap|london|new york|tokyo|sydney)(?: session)?( on weekdays)?\b/)
  const atr = text.match(new RegExp(String.raw`(?:^|(?<=[.;\n])\s*)\brequire atr(?:\(14\))? between (${numberPattern})\s*% and (${numberPattern})\s*%(?: of (?:the )?close)?`))
  const volumePattern = new RegExp(String.raw`(?:^|\s)volume (?:to be )?at least (twice|(${numberPattern})\s*x) (?:its |the )?(?:preceding|prior|previous) 20[- ](?:bar|candle) (?:average|mean)(?: volume)?\b`)
  const volume = atr ? text.slice(atr.index! + atr[0].length).match(new RegExp(`^\\s+and${volumePattern.source}`)) : undefined
  if (!session && !atr) return { text }

  const filter: NonNullable<StrategyDSL['filters']>[number] = {}
  if (session) {
    const sessions = { london: 'LONDON', 'new york': 'NEW_YORK', tokyo: 'TOKYO', sydney: 'SYDNEY',
      'london and new york overlap': 'OVERLAP', 'new york and london overlap': 'OVERLAP' } as const
    filter.sessions = [sessions[session[1] as keyof typeof sessions]]
    if (session[2]) filter.daysOfWeek = [1, 2, 3, 4, 5]
    text = text.replace(session[0], ' ')
  }
  if (atr) {
    filter.minVolatilityATR = parseNumber(atr[1])
    filter.maxVolatilityATR = parseNumber(atr[2])
    text = text.replace(atr[0] + (volume?.[0] ?? ''), ' ')
  }
  if (volume) filter.volumeFilterMinSMA = volume[1] === 'twice' ? 2 : parseNumber(volume[2])
  return { text, filter }
}

/** Long whitespace runs make the rule patterns backtrack for seconds, so no pattern may see one. */
export function collapseWhitespace(text: string) {
  return text.replace(/\s+/g, run => run.includes('\n') ? '\n' : ' ')
}

export function compilePlainEnglish(prompt: string, current?: StrategyDSL): Result {
  let text = collapseWhitespace(prompt).toLowerCase().trim().replace(/^apply this tweak to [^:]+:\s*/, '')
    .replace(/[–—]/g, '-').replace(/\b(?:exponential moving average)\b/g, 'ema')
    .replace(/\b(?:simple moving average|moving average)\b/g, 'sma')
    .replace(/\brelative strength index\b/g, 'rsi')
    .replace(/\b(?:more than)\b/g, 'above')
    .replace(/(?:^|[.;\n])\s*entry\s*:\s*(?:(?:when|if)\s+)?/, ' when ')
    .replace(/(?:^|[.;\n])\s*exit\s*:\s*(?:(?:when|if)\s+)?/, '. exit when ')
  const leadingRule = text.match(/^(?:if|when)\s+(.+?)(?:,\s*(?:then\s+)?|\s+then\s+)((?:(?:go|enter)\s+)?(?:buy|sell|long|short)\b.*)$/)
  if (leadingRule) text = leadingRule[2] + ' when ' + leadingRule[1]
  if (/\b(?:increase|decrease|tighten|loosen|raise|reduce)\b[^.;]{0,55}\bby\s+\d/.test(text)) {
    return { clarification: 'What exact value should the updated limit or allocation be?' }
  }
  const editing = !!current && isStrategyEdit(text) && !/\b(?:build|create|write|new strategy)\b/.test(text)
  if (editing && current) {
    const periodEdit = replaceIndicatorPeriod(text, current)
    if (periodEdit) return periodEdit
  }
  const { text: filteredText, filter } = editing ? { text, filter: undefined } : compileEntryFilters(text)
  text = filteredText
  const risk: RiskParameters = { ...(editing ? current.riskParameters : {}) }
  const assumptions: string[] = []
  const tierPattern = new RegExp(String.raw`\btake (?:profit\s+(${numberPattern})\s*%\s+on\s+(${numberPattern})\s*%|(${numberPattern})\s*%\s+off\s+at\s+(${numberPattern})\s*%\s+(?:profit|gain))(?:\s+of (?:the |initial |original )?position)?(\s+and\s+move\s+(?:the\s+)?stop\s+to\s+break[ -]?even)?(\s+and\s+trail\s+(?:the\s+)?(?:rest|runner|remainder)\s+(?:by|at)\s+(${numberPattern})\s*%)?`, 'g')
  const tiers = [...text.matchAll(tierPattern)].map(match => ({
    targetPercentage: parseNumber(match[1] ?? match[4]),
    allocationPercentage: parseNumber(match[2] ?? match[3]),
    moveToBreakEven: match[5] ? true : undefined,
    trailingStopPct: match[7] ? parseNumber(match[7]) : undefined,
  })).sort((a, b) => a.targetPercentage - b.targetPercentage)
  if (tiers.length) {
    risk.takeProfitLadder = tiers
    delete risk.takeProfitPercentage
    text = text.replace(tierPattern, ' ')
  }
  const riskNames = [
    ['trailingStopPercentage', 'trailing[ -]stop(?:[ -]loss)?'],
    ['stopLossPercentage', '(?<!trailing[ -])stop[ -]loss|sl'],
    ['takeProfitPercentage', 'take[ -]profit|tp'],
    ['riskPerTradePct', 'risk(?: per trade)?'],
    ['maxDailyDrawdownPct', 'max(?:imum)? daily drawdown'],
    ['maxPortfolioLossPct', 'max(?:imum)? portfolio loss'],
    ['breakEvenTriggerPct', 'move (?:the )?stop to break[ -]?even'],
  ] as const
  let riskChanged = tiers.length > 0
  for (const [key, label] of riskNames) {
    const name = `(?:${label})`
    const removed = new RegExp(`\\b(?:remove|disable|no|without)\\s+(?:the\\s+)?${name}\\b`)
    if (removed.test(text)) {
      delete risk[key]
      riskChanged = true
      text = text.replace(removed, ' ')
    }
    const pattern = new RegExp(`\\b${name}\\s*(?:of|at|to|is|=|:)?\\s*(${numberPattern})\\s*%(?:\\s+per trade)?|(?<![\\d.])(${numberPattern})\\s*%\\s*${name}\\b`, 'g')
    const matches = [...text.matchAll(pattern)]
    const values = new Set(matches.map(match => parseNumber(match[1] ?? match[2])))
    if (values.size > 1 || (matches.length && removed.test(prompt.toLowerCase()))) {
      return { clarification: `Which single ${key.replace(/Percentage$|Pct$/, '').replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase())} should this strategy use?` }
    }
    if (matches.length) {
      risk[key] = values.values().next().value
      riskChanged = true
      text = text.replace(pattern, ' ')
    }
  }
  const lossStreak = text.match(/\b(?:max(?:imum)? consecutive losses\s*(?:(?:of|at|to|is)\b\s*|[=:]\s*)?(\d+)|(?:pause|stop)\s+(?:trading\s+)?after\s+(\d+)\s+consecutive losses)\b/)
  if (lossStreak) {
    risk.maxConsecutiveLosses = Number(lossStreak[1] ?? lossStreak[2])
    riskChanged = true
    text = text.replace(lossStreak[0], ' ')
  }
  const cap = text.match(new RegExp(`\\b(?:cap (?:the )?(?:position|trade)|max(?:imum)? position size)\\s*(?:at|of|to|=|:)?\\s*\\$(${numberPattern})`))
  if (cap) {
    risk.maxPositionSizeUSD = parseNumber(cap[1])
    riskChanged = true
    text = text.replace(cap[0], ' ')
  }

  const earlyHeader = text.split(/\b(?:when|if|whenever|once)\b/, 1)[0]
  const limit = earlyHeader.match(new RegExp(String.raw`(?<!stop[ -])\blimit order\s+(?:at\s+)?(${numberPattern})\s*%\s+(below|above)\s+(?:the\s+)?signal(?: candle)? close\b`))
  if (limit) text = text.replace(limit[0], ' ')
  const explicitFrame = new RegExp(timePattern).test(earlyHeader) ? null
    : text.match(new RegExp(String.raw`,\s*on\s+(${timePattern})(?:\s+(?:chart|candles?|bars?))?\b`))
  if (explicitFrame) text = text.replace(explicitFrame[0], ' ')
  const clauses = text.split(/\s*(?:[,;.])?\s*\b(?:and\s+)?(?:with\s+|using\s+)?(?=(?:exit|close|cover)\s+(?:(?:the|my)\s+)?(?:position\s+)?(?:when|if|once|on|after)\b)/, 2)
  if (clauses.length === 1 && /\bbuy|\blong/.test(text)) {
    const sell = text.search(/\bsell\s+(?:when|if)\b/)
    if (sell > 0) clauses.splice(0, 1, text.slice(0, sell).replace(/[,;.\s]+$/, ''), text.slice(sell))
  }
  const entryPart = clauses[0]
  const exitPart = clauses[1]
  const entryLead = entryPart.match(/\b(?:when|if|whenever|once|enter on)\b/)
  const ruleStart = entryLead ? entryLead.index! + entryLead[0].length : entryPart.length
  const header = entryPart.slice(0, entryLead?.index ?? entryPart.length)
  const unsupportedTimeframe = header.match(/\b\d+[ -]?(?:minute|hour|day|week)s?\b|\b\d+[mhdw]\b/g)?.find(frame => !new RegExp(`^${timePattern}$`).test(frame))
  if (unsupportedTimeframe) return { clarification: `Which supported candle timeframe should replace ${unsupportedTimeframe}?` }
  const unknownQualifier = header.match(/\b(?:unless|except|only during|only between|only after|before|every|weekdays?|weekends?|during)\b[^.,;]*/)
  const mentionedMarkets = header.split(/\s+(?:and|or)\s+|,\s+/).map(getInstrument).filter(Boolean)
  if (new Set(mentionedMarkets.map(market => market?.symbol)).size > 1) {
    return { clarification: 'Which single market pair should this strategy trade?' }
  }
  const market = getInstrument(header)
  const instrument = market ?? (editing ? current.instruments[0] : undefined)
  const side = /\b(?:short|sell)\b/.test(header) ? 'SELL' : /\b(?:buy|long)\b/.test(header) ? 'BUY' : editing ? current.action.type : undefined
  const timeframeMatch = explicitFrame?.[1] ?? header.match(new RegExp(timePattern))?.[0]
  const timeframe = timeframeMatch ? asTimeframe(timeframeMatch) : editing ? current.timeframe ?? '15m' : '1h'
  if (/\b(?:grid|twap|stop[- ]limit|stop (?:buy|sell|order)|martingale|dca)\b/.test(header)) {
    return { clarification: 'What exact order price, timing or sequence should this strategy use?' }
  }
  if (/\blimit (?:buy|sell|order)\b/.test(header) && !limit) {
    return { clarification: 'How far from the signal close should the entry limit be? Give the percentage and whether it is above or below the close.' }
  }
  if (/\b(?:hedge|rebalance|pairs trading|both long and short|go long and short)\b/.test(text) ||
      (!editing && /\b(?:and|or)\s+(?:buy|long|sell|short)\b/.test(header))) {
    return { clarification: 'Specify a single entry side and a single market pair for this strategy.' }
  }
  if (limit && side && (side === 'BUY' ? limit[2] !== 'below' : limit[2] !== 'above')) {
    return { clarification: 'For a resting limit, set a long entry below the signal close or a short entry above it. Which offset should it use?' }
  }
  if (/\b(?:margin|funding rate|order\s*book imbalance|liquidations feed)\b/.test(text)) {
    return { clarification: 'This strategy needs data or execution beyond closed candles. Which candle-based rule should replace it?' }
  }

  const leverage = text.match(new RegExp(`\\b(?:leverage(?: of| to)?\\s*(${numberPattern})\\s*x?|(${numberPattern})\\s*x(?: leverage))\\b`))
  if (leverage) risk.leverage = parseNumber(leverage[1] ?? leverage[2])
  const alloc = text.match(new RegExp(`\\b(?:use|allocate|invest(?:ing)?|(?:position size|size|allocation)(?: to| at| is)?|deploy|buy|short|sell)\\s*(${numberPattern})\\s*%(?:\\s+of\\s+(?:my |the )?(?:account|balance|capital|portfolio|equity))?|(${numberPattern})\\s*%\\s+of\\s+(?:my |the )?(?:account|balance|capital|portfolio|equity)`))
  const fixed = text.match(new RegExp(`\\b(?:use|allocate|invest(?:ing)?|(?:position )?size(?: to| at| is)?|deploy|buy|sell|short|with|for)\\s*\\$(${numberPattern})\\b|\\$(${numberPattern})\\s+(?:fixed\\s+)?(?:position size|per position|position notional)`))
  const units = header.match(new RegExp(`\\b(?:buy|short|sell|use|size(?: to)?)\\s+(${numberPattern})\\s+(?:shares?(?: of)? |units?(?: of)? )?(?:${cryptoTickers}|${Object.keys(equities).join('|')})\\b`))
  const riskSizing = risk.riskPerTradePct !== undefined && (!editing || risk.riskPerTradePct !== current.riskParameters.riskPerTradePct)
  const thresholdChange = editing
    ? text.match(/\b(?:change|set|update|adjust)\s+(?:the\s+)?(?:(entry|exit)\s+)?rsi(?:\(\d+\))?\s+(?:threshold|level)\s+to\s+(\d+(?:\.\d+)?)/)
    : null
  let unparsedHeader = header
  for (const recognized of [units?.[0], alloc?.[0], fixed?.[0], leverage?.[0], market?.phrase, timeframeMatch, thresholdChange?.[0]]) {
    if (recognized) unparsedHeader = unparsedHeader.replace(recognized, ' ')
  }
  unparsedHeader = unparsedHeader.replace(
    /\b(?:i|my|please|want|can|could|would|you|like|to|me|for|the|a|an|new|create|build|write|make|bot|strategy|algorithm|buy|sell|long|short|go|enter|on|using|with|use|of|worth|trade|trading|plan|candle|candles|chart|bars|bar|timeframe|market|order|entry|exit|condition|rule|position|size|allocation|and|set|now|also|change|update|modify|adjust|add|replace|remove|disable|switch|tighten|loosen|decrease|increase|at|it|trend-following|mean-reversion)\b/g, ' ',
  ).replace(/[\s,;:.!?-]+/g, ' ').trim()
  let action: Action = editing ? { ...current.action } : { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 10, leverage: 1 }
  if (side) action.type = side
  if (limit) action = { ...action, orderType: 'LIMIT', limitPriceOffsetPct: parseNumber(limit[1]) }
  if (leverage) action.leverage = risk.leverage
  if (alloc) action = { ...action, quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: parseNumber(alloc[1] ?? alloc[2]) }
  else if (fixed) action = { ...action, quantityType: 'FIXED_USD', quantityValue: parseNumber(fixed[1] ?? fixed[2]) }
  else if (units) action = { ...action, quantityType: 'SHARES', quantityValue: parseNumber(units[1]) }
  else if (riskSizing && risk.riskPerTradePct !== undefined) action = { ...action, quantityType: 'VOLATILITY_RISK_PCT', quantityValue: risk.riskPerTradePct }
  else if (!editing) assumptions.push('10% of paper account equity for position sizing')

  const constraints: StrategyConstraints = {
    instruments: instrument ? [{ symbol: instrument.symbol, assetClass: instrument.assetClass, weight: instrument.weight }] : undefined,
    timeframe: timeframeMatch || editing ? timeframe : undefined,
    action: {
      type: side,
      orderType: action.orderType,
      limitPriceOffsetPct: action.limitPriceOffsetPct,
      leverage: action.leverage,
      ...(alloc || fixed || units || riskSizing || editing ? { quantityType: action.quantityType, quantityValue: action.quantityValue } : {}),
    },
    riskParameters: risk,
    filters: filter ? [filter] : undefined,
  }
  if (unknownQualifier) {
    return { clarification: `What exact candle-based rule should “${unknownQualifier[0].trim()}” add to the entry?`, tryProvider: true, constraints }
  }
  if (unparsedHeader && instrument && side) {
    return { clarification: `How should “${unparsedHeader.slice(0, 100)}” affect orders or signals?`, tryProvider: true, constraints }
  }

  let entryText = entryPart.slice(ruleStart)
  if (editing && /\b(?:add|replace|set|change)\s+(?:an? |the )?entry (?:condition|rule)\b/.test(text)) {
    entryText = entryPart.replace(/^.*?\bentry (?:condition|rule)\s*(?:to|:|when|if)?\s*/, '')
  }
  entryText = ruleWithoutOptions(entryText, [alloc, fixed, leverage])
  let entry: Condition[] | undefined = editing ? current.entryConditions : undefined
  if (entryText) {
    const rules = parseRules(entryText, 'entry')
    if (!rules) return { clarification: `What is the exact entry rule for “${entryText.slice(0, 150)}”? Include an indicator or price, a comparison and its threshold.`,
      tryProvider: !/\b(?:and|or)\s*$|\b(?:and|or)\s*\)/.test(entryText), constraints }
    if (editing && /\badd\s+(?:an? |the )?entry/.test(text)) {
      const oldGroups: Condition[][] = [[]]
      for (const condition of entry ?? []) {
        oldGroups.at(-1)!.push(condition)
        if (condition.logicalOperator === 'OR') oldGroups.push([])
      }
      const newGroups: Condition[][] = [[]]
      for (const condition of rules) {
        newGroups.at(-1)!.push(condition)
        if (condition.logicalOperator === 'OR') newGroups.push([])
      }
      const expanded = oldGroups.filter(group => group.length).flatMap(group => newGroups.map(extra => [...group, ...extra]))
      if (expanded.reduce((sum, group) => sum + group.length, 0) > 80) return { clarification: 'Use fewer entry conditions to keep the combined rule within the supported limit.' }
      entry = expanded.flatMap((group, i) => group.map((condition, j): Condition => ({
        ...condition,
        logicalOperator: i < expanded.length - 1 && j === group.length - 1 ? 'OR' : 'AND',
      }))).map((condition, i): Condition => ({ ...condition, id: `entry-${i + 1}` }))
    } else {
      entry = rules
    }
  }
  let exits = editing ? current.exitConditions : undefined
  if (exitPart) {
    const cleaned = ruleWithoutOptions(
      exitPart.replace(/^(?:exit|sell|close|cover)\s+(?:(?:the|my)\s+)?(?:position\s+)?(?:when|if|once|on|after)\s+/, ''),
      [alloc, fixed, leverage],
    )
    const rules = parseRules(cleaned, 'exit')
    if (!rules) return { clarification: `What should trigger the exit in “${cleaned.slice(0, 150)}”?`, tryProvider: true, constraints: { ...constraints, entryConditions: entry } }
    exits = editing && /^\s*(?:now\s+|also\s+)?add\b/.test(text) && exits?.length
      ? [...exits.slice(0, -1), { ...exits.at(-1)!, logicalOperator: 'OR' }, ...rules.map((condition, i) => ({ ...condition, id: `exit-add-${exits!.length + i}` }))]
      : rules
  } else if (exitStart.test(text)) {
    return { clarification: 'What should trigger the exit?' }
  }
  if (thresholdChange) {
    const matchRsi = (condition: Condition) => condition.left.type === 'RSI' && typeof condition.right === 'number'
    const entryMatches = thresholdChange[1] === 'exit' ? [] : (entry ?? []).filter(matchRsi)
    const exitMatches = thresholdChange[1] === 'entry' ? [] : (exits ?? []).filter(matchRsi)
    if (entryMatches.length + exitMatches.length !== 1) {
      return { clarification: 'Which RSI entry or exit threshold should change?' }
    }
    const threshold = Number(thresholdChange[2])
    entry = entry?.map(condition => entryMatches.includes(condition) ? { ...condition, right: threshold } : condition)
    exits = exits?.map(condition => exitMatches.includes(condition) ? { ...condition, right: threshold } : condition)
  }
  if (editing && !thresholdChange && !riskChanged && !alloc && !fixed && !units && !leverage && !limit && !timeframeMatch && !getInstrument(header) &&
      !entryText && !exitPart && !/\b(?:long|short|buy|sell)\b/.test(header)) {
    return { clarification: 'Which part should change? You can give a new market, timeframe, size, entry, exit or risk level.', tryProvider: true, constraints }
  }
  if (!instrument) return { clarification: 'Which market pair should the strategy trade?', missing: 'market' }
  if (!side) return { clarification: 'Should the strategy enter long or short?', missing: 'side', constraints }
  if (!entry?.length) return { clarification: 'What exact entry condition should open the position?', missing: 'entry', constraints }
  if (entry.some(condition => condition.left.type === 'TIME_SINCE_ENTRY')) {
    return { clarification: 'What market condition should open the position? Elapsed time since entry can trigger an exit.' }
  }
  if ([...entry, ...(exits ?? [])].some(condition =>
    (condition.left.type === 'RSI' && typeof condition.right === 'number' &&
      (condition.right < 0 || condition.right > 100)) ||
    [condition.left, condition.right].some(operand => typeof operand === 'object' &&
      Object.entries(operand.parameters ?? {}).some(([key, value]) =>
        ['period', 'fast', 'slow', 'signal'].includes(key) && (!Number.isInteger(value) || value < 1 || value > 500))))) {
    return { clarification: 'Use RSI thresholds between 0 and 100 and indicator lookbacks from 1 to 500 candles.' }
  }
  if (!editing && !timeframeMatch) assumptions.push('1h signal candles')
  if (!editing && !exits?.length && !riskChanged) {
    risk.stopLossPercentage = 3
    risk.takeProfitPercentage = 6
    assumptions.push('a 3% stop loss and 6% take profit')
  }
  if ((action.quantityValue ?? 0) <= 0 || (action.quantityType === 'PERCENT_OF_ACCOUNT' && action.quantityValue! > 100) ||
      (action.leverage ?? 1) < 1 || (action.leverage ?? 1) > 125) {
    return { clarification: 'Specify a positive position size, a balance allocation up to 100%, and leverage from 1x to 125x.' }
  }
  if (Object.entries(risk).some(([key, value]) => typeof value === 'number' && key !== 'leverage' && value <= 0)) {
    return { clarification: 'Specify positive risk limits or ask to remove the limit.' }
  }
  if ((risk.riskPerTradePct || action.quantityType === 'VOLATILITY_RISK_PCT') && !risk.stopLossPercentage) {
    return { clarification: 'What percentage stop loss should be used to calculate the amount to risk per trade?' }
  }
  if ((risk.stopLossPercentage ?? 0) >= 100 || (risk.trailingStopPercentage ?? 0) >= 100 ||
      (side === 'SELL' && (risk.takeProfitPercentage ?? 0) >= 100) || (risk.riskPerTradePct ?? 0) > 100) {
    return { clarification: 'Use risk percentages that yield an attainable price and risk at most 100% of equity.' }
  }
  if (!exits?.length && !risk.stopLossPercentage && !risk.takeProfitPercentage && !risk.trailingStopPercentage && !risk.takeProfitLadder?.length) {
    return { clarification: 'What should close the position? Specify an exit rule, stop loss, take profit or trailing stop.' }
  }
  const strategy = StrategyDSLSchema.parse({
    ...(editing ? current : {}),
    name: editing && !market && !timeframeMatch && action.type === current.action.type ? current.name : `${instrument.symbol} ${timeframe} ${entry[0].left.type} ${side === 'SELL' ? 'Short' : 'Long'}`,
    description: prompt,
    instruments: [instrument],
    timeframe,
    action,
    entryConditions: entry,
    exitConditions: exits ?? [],
    riskParameters: risk,
    filters: filter ? [filter] : editing ? current.filters : undefined,
  })
  return { strategy, assumptions }
}
