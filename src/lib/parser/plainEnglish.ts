import { StrategyDSLSchema, type Action, type Condition, type Indicator, type RiskParameters, type StrategyDSL, type Timeframe } from '@/lib/types/strategy'
import { collapseWhitespace, normalizeRequest, timePattern } from './language'
import { asTimeframe, mirrorConditions, negateGroups, parseGroups, toConditions, toGroups, type Atom, type RuleContext, type Side } from './rules'
import { equityNames, extractSettings, getInstrument, getMarkets, unitTicker, type Settings } from './settings'
import { editStrategy, isStrategyEdit } from './strategyEdits'

export { collapseWhitespace, isStrategyEdit }

export interface Compilation {
  strategy: StrategyDSL
  assumptions: string[]
  /** What an edit changed, in plain words. */
  changes?: string[]
}
export type MissingStrategyField = 'market' | 'side' | 'entry' | 'confirm'
export type StrategyConstraints = Partial<Pick<StrategyDSL, 'instruments' | 'timeframe' | 'entryConditions' | 'exitConditions' | 'filters'>> & {
  action?: Partial<Action>
  riskParameters?: RiskParameters
}
export type CompileResult = Compilation | { clarification: string; missing?: MissingStrategyField; tryProvider?: boolean; constraints?: StrategyConstraints;
  /** The nearest request that can be built exactly, for the user to accept. */
  alternative?: string }

const exitStart = /\bexit\s*:|(?<!signal )(?<!signal candle )\b(?:exit|close|cover)\s+(?:(?:the|my)\s+)?(?:position\s+)?(?:when|if|once|on|after)\b|\bsell\s+(?:when|if)\b/i

export function addStrategyDetail(draft: string, answer: string, missing: MissingStrategyField): string | undefined {
  draft = collapseWhitespace(draft)
  const cleaned = collapseWhitespace(answer).trim().replace(/[.;?!]+$/, '')
  if (missing === 'confirm') {
    return /^(?:yes|yep|yeah|yup|sure|ok|okay|go ahead|do it|build it|please do|haan|ha|sounds good|let'?s do it)\b[\w\s,']*$/i.test(cleaned) ? draft : undefined
  }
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
  const context: RuleContext = { kind: 'entry', trailing: [], notes: [], timeframe: '1h' }
  if (!/^(?:when|if|once)\b/i.test(cleaned) && !parseGroups(normalizeRequest(cleaned), context)) return
  return entry.trimEnd().replace(/[.;?!]+$/, '') + ' when ' + cleaned.replace(/^(?:when|if|once)\s+/i, '') + exit
}

const frameRank: Timeframe[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w']
const filler = /\b(?:i'd|i'm|i've|i'll|i|we|my|me|you|your|please|pls|want|wanna|need|can|could|would|should|will|like|let's|lets|to|for|the|a|an|new|create|build|write|make|code|give|get|backtest|test|simulate|run|bot|strategy|strategies|algorithm|algo|system|setup|rules?|buy|sell|long|short|only|long-only|short-only|go|enter|open|on|in|using|with|use|of|worth|trade|trades|trading|trader|plan|candles?|charts?|bars?|timeframe|time frame|tf|markets?|pair|coin|crypto|spot|binance|order|orders|entry|entries|exit|condition|conditions|position|positions|side|size|allocation|and|then|also|that|which|it|this|is|at|just|simple|basic|good|nice|trend-following|trend following|mean-reversion|mean reversion|momentum|breakout|crossover|swing|scalping|intraday|name|called|when|so|one at a time)\b/g

const stripFiller = (text: string) => text.replace(filler, ' ').replace(/[\s,;:.!?¦-]+/g, ' ').trim()
const numberWords: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }
const readCount = (value: string) => numberWords[value] ?? Number(value)
const entryLead = String.raw`(?:when(?:ever)?|if|once|as soon as|provided|after(?!\s+\d))`
const clauseVerbs = String.raw`(?:buy|long|short|sell|enter|exit|close (?:the |my |it|position|when|if|on|after)|cover)`

const indicatorWords: Array<[RegExp, RegExp]> = [
  [/^(?:ichimoku|cloud|kumo)$/, /cloud|tenkan|kijun|senkou/], [/^(?:bollinger|bands?|bb)$/, /bollinger|band|\bbb\b/], [/^(?:keltner|channels?)$/, /keltner|donchian|band/],
  [/^(?:ema|sma|cross|crossover|average)$/, /\b(?:ema|sma|cross)/], [/^(?:divergence|reversal)$/, /divergence/], [/^(?:stoch|stochastic)$/, /stoch/],
  [/^(?:rsi|macd|adx|vwap|supertrend|donchian|squeeze|engulfing|volume|psar|mfi|cci|atr)$/, /./],
]

/** A title such as "Ichimoku cloud strategy" adds nothing when the rules already use that indicator. */
function namesUsedIndicators(words: string, clauses: Clause[]): boolean {
  const rules = clauses.map(clause => clause.body).join(' ')
  return words.split(' ').every(word => indicatorWords.some(([name, used], index) =>
    name.test(word) && (index === indicatorWords.length - 1 ? new RegExp(`\\b${word}\\b`).test(rules) : used.test(rules))))
}

/** "It crosses back below" refers to the pair of lines whose cross opened the position. */
function recross(body: string, entry: Condition[]): Atom | undefined {
  const match = body.match(/^(?:it|they|these|price|the lines?) cross(?:es)?(?: back| again| the other way| (?:back )?(above|below|under|over|up|down))$/)
  const trigger = match && entry.find(rule => rule.comparator.startsWith('CROSSES_') && typeof rule.right === 'object')
  if (!trigger) return
  return { left: trigger.left, comparator: match![1] ? /^(?:above|over|up)$/.test(match![1]) ? 'CROSSES_ABOVE' : 'CROSSES_BELOW'
    : trigger.comparator === 'CROSSES_ABOVE' ? 'CROSSES_BELOW' : 'CROSSES_ABOVE', right: trigger.right }
}

/** Every way of asking for longs and shorts in one strategy. */
export const bothSidesPattern = /\b(?:(?:both\s+)?(?:go(?:es|ing)?\s+)?(?:longs?|buys?)(?: (?:and|&|or|\/) |[ /-]|, )(?:go(?:es|ing)? )?shorts?(?! (?:when|if|once|below|above))|(?:both|either) (?:directions?|sides?|ways?)|two[- ]sided|bidirectional|bi-directional)\b/

interface Clause { kind: 'entry' | 'exit'; side?: Side; header: string; body: string; loose: string }

/** Moves a leading "when X, buy" condition behind its verb. */
function invertLeadingRules(text: string): string {
  const verb = String.raw`(?:(?:go|enter|open)\s+(?:a\s+)?)?(?:buy|sell|long|short|exit|close|cover)\b(?!\s+(?:above|below|price))`
  return text.split(/(?<=[.;])\s+/).map(sentence => {
    const parts: string[] = []
    let rest = sentence.replace(/[.;]$/, '')
    const pattern = new RegExp(`^(?:when|if|whenever|once)\\s+(.+?)(?:\\s*,\\s*(?:then\\s+)?|\\s+then\\s+|\\s+)(${verb}(?:(?!\\b(?:when|if|whenever|once)\\b|[,;]).)*)(?:\\s*,?\\s*(?:and\\s+|but\\s+)?(?=(?:when|if|whenever|once)\\s)|[,;]\\s*|$)`)
    for (let match = rest.match(pattern); match; match = rest.match(pattern)) {
      parts.push(`${match[2].replace(/\s+and$/, '').trim()} when ${match[1]}`)
      rest = rest.slice(match[0].length)
    }
    return parts.length ? [...parts, rest].filter(Boolean).join('. ') + '.' : sentence
  }).join(' ')
}

export function normalizeVerbs(text: string): string {
  // "A bot that only buys above the 200 EMA" filters a design, while "buy above the 200 EMA" is the whole rule.
  if (!/\b(?:strategy|bot|system|setup)\b/.test(text)) {
    text = text.replace(/\b(buy|buys|long|short|sell|sells) (?=(?:above|below|over|under) (?:the |its |it\b|\d+ (?:ema|sma)|(?:ema|sma)|vwap|\$?\d)(?![^,.;]{0,120}\b(?:when|if)\b))/g, '$1 when price ')
  }
  return text
    .replace(/\bdonchian (\d+) (high|low)\b/g, '$1 bar donchian $2').replace(/\bexit (?=(?:the )?\d+ bar (?:donchian )?(?:high|low)\b)/g, 'exit at ')
    .replace(/\b(?:goes|going) (long|short)\b/g, 'go $1').replace(/\b(?:buys|buying)\b/g, 'buy').replace(/\b(short|long)s (?=(?:the |any |every )?(?:pumps?|spikes?|rall\w+|rips?|tops?|dips?|breakouts?|breakdowns?|crashes|when|if)\b)/g, '$1 ')
    .replace(/(^|(?<!\b(?:buy|sell|long|short)\b.*))\b(rsi|stochastic|mfi) (\d{1,2}) ?\/ ?(\d{2})\b/, (_match, lead: string, name: string, low: string, high: string) => `${lead}. buy when ${name} below ${low}. exit when ${name} above ${high}. `).replace(/\b(?:sells|selling)\b/g, 'sell')
    .replace(/\b(?:enters|entering)\b/g, 'enter').replace(/\b(?:exits|exiting)\b/g, 'exit').replace(/\bshorting\b/g, 'short').replace(/\blonging\b/g, 'long')
    .replace(/\bsell(?:ing)? (?=(?:my|the (?:position|trade|bag))\b)/g, 'exit ')
    .replace(/\b(buy|short|long) (?:on )?(?:the )?(?=(?:first )?(?:green|red) (?:candle|bar) after\b)/g, '$1 when ')
    .replace(/:\s*(?=(?:if|when|whenever|once)\b)/g, '. ')
    // "RSI below 25 -> buy" is the same rule with the action last.
    .replace(/([^,.;\n>→⇒]{1,200})(?:->|→|⇒) ?((?:go )?(?:buy|sell|long|short|exit|close))\b(?! (?:when|if))/g, (_match, rule: string, action: string) => ` ${action} when ${rule.trim()}`)
    .replace(/\bcloses (?=(?:the |its |my )?(?:position|trade|longs?|shorts?)\b)/g, 'close ')
    .replace(/(^|[,.;]\s*)out (?=(?:after|at|when|if|on|once)\b)/g, '$1exit ')
    .replace(/\b(?:get out|leave|dump it|cash out)\b/g, 'exit').replace(/\bbuy back\b/g, 'cover')
    .replace(/\b(buy|long|short|sell)\b([^:.;,]{0,40}):(?!\d)\s*(?=\S)(?!\s*(?:when|if)\b)/g, (match, verb: string, header: string) => /\b(?:when|if)\b/.test(header) ? match : `${verb}${header} when `)
    .replace(/\b(sell|exit|close)(?: it| the (?:trade|position))? (\d+ (?:minutes?|hours?|days?|weeks?|candles?|bars?)) later\b/g, '$1 after $2')
    .replace(/\b(sell|exit|close)(?: it| the (?:trade|position))? (?:with)?in (?=\d+ (?:minutes?|hours?|days?|weeks?|candles?|bars?)\b)/g, '$1 after ')
    // "Buy RSI < 30, sell RSI > 70" leaves out both "when"s.
    .replace(/\b(buy|sell|long|short|exit|cover)\s+(?=(?:rsi|macd|stoch(?:astic)?|adx|mfi|cci|supertrend|volume|price|bullish|bearish|golden cross|death cross|\d+ (?:ema|sma)|(?:ema|sma) \d+)\b(?!(?:\W+\w+){0,2}\W+(?:strategy|bot|system|setup|algorithm)\b)[^,.;]{0,24}?(?:[<>]|cross|above|below|over|under|sold|bought|engulfing|green|red|\d))/g, '$1 when ')
    .replace(/(?:^|[.;,\n]|\s)\s*(long |short |buy |sell )?(?:entry|enter)(?: rules?| conditions?| signal)?\s*:\s*(?:(?:when|if)\s+)?/g, (_match, side?: string) => ` ${side ?? ''}when `)
    .replace(/(?:^|[.;,\n]|\s)\s*exit(?: rules?| conditions?| signal)?\s*:\s*(?:(?:when|if)\s+)?/g, '. exit when ')
}

export function splitClauses(text: string): { prefix: string; clauses: Clause[] } {
  const clausePattern = new RegExp(String.raw`(?:(?:^|[,.;]\s*|\s+)(?:and\s+|then\s+|but\s+|also\s+|finally\s+)*)\b(?:` +
    String.raw`(?<cover>exit|close|cover|sell)(?:\s+(?:the|my|all|your|its|out|of|${unitTicker}|bitcoin|ethereum|solana))*(?:\s+(?<object>longs?|shorts?|positions?|trades?|it|everything|both|half))?\s+(?:only\s+)?(?:${entryLead}|on(?!\s+(?:the\s+)?${timePattern})|after|at(?=\s+(?:the\s+)?(?:upper|lower|middle|mid|opposite|vwap|rsi|yesterday|\d+ (?:ema|sma)|\d+[ -](?:day|bar|candle|hour|week)[ -]|\$?\d[\d,.]*\s*(?:[,.;]|$|and\b)))|(?<!\bclose\s+)(?=above\b|below\b|under\b|over\b))` +
    String.raw`|(?<verb>(?:(?:go|enter|open|take)\s+(?:a\s+)?)?(?:buy|longs?|shorts?|sell)|enter|entry)\b(?<header>(?:(?!\b${clauseVerbs}\b|\b${entryLead}\b|[;]|\.\s).){0,240}?)\s*\b(?:only\s+)?${entryLead})(?=\s|above\b|below\b|under\b|over\b)`, 'g')
  const matches = [...text.matchAll(clausePattern)]
  const opensLong = matches.some(match => /buy|long/.test(match.groups!.verb ?? '')) || /\b(?:buy|long)\b/.test(text.slice(0, matches[0]?.index ?? 0))
  const clauses = matches.map((match, index): Clause => {
    const { cover, object, verb, header = '' } = match.groups!
    const sentence = text.slice(match.index! + match[0].length, matches[index + 1]?.index ?? text.length)
    const split = sentence.search(/[.;](?:\s|$)/)
    const body = (split < 0 ? sentence : sentence.slice(0, split)).trim()
    const loose = split < 0 ? '' : sentence.slice(split + 1).trim()
    const isExit = !!cover && !(cover === 'sell' && !opensLong)
    const side: Side | undefined = isExit ? (/^long/.test(object ?? '') ? 'BUY' : /^short/.test(object ?? '') ? 'SELL' : undefined)
      : /short|sell/.test(verb ?? cover ?? '') ? 'SELL' : /buy|long/.test(verb ?? '') ? 'BUY' : undefined
    return { kind: isExit ? 'exit' : 'entry', side, header, body, loose }
  })
  if (!clauses.length) {
    const lead = text.match(new RegExp(`\\b${entryLead}\\s+`))
    if (lead) {
      const [body, ...loose] = text.slice(lead.index! + lead[0].length).split(/[.;](?:\s|$)/)
      return { prefix: text.slice(0, lead.index), clauses: [{ kind: 'entry', header: '', body: body.trim(), loose: loose.join('. ') }] }
    }
  }
  return { prefix: matches.length ? text.slice(0, matches[0].index) : text, clauses }
}

const subjectVerb = String.raw`(?= (?:is|closes?|closed|crosses|trades?|breaks?|stays|holds|goes|gets|drops|falls|dumps|rises|pumps|loses|gains|bounces|touches|rejects|dips|above|below|over|under|makes|hits|reaches|reclaims|moves|stretches)\b| ?[<>])`

/**
 * Takes the market out of a one-market request, so "on BTC" may stand anywhere: "BTC is above" speaks of its price,
 * and every other mention only says where to trade.
 */
export function removeMarket(text: string): string {
  // "When ETH 4h closes above" names the chart once for the whole rule, not a second timeframe for its first word.
  const first = getInstrument(text)
  const frames = new Set([...text.matchAll(new RegExp(timePattern, 'g'))].map(match => match[0]))
  const beside = first && frames.size === 1 ? text.match(new RegExp(`\\b(?:when|if|whenever|once)\\b.*?\\b(${first.phrase.replace(/[/]/g, '\\/')} (${timePattern})|(${timePattern}) ${first.phrase.replace(/[/]/g, '\\/')})(?! (?:ema|sma|chart|candles?))`)) : undefined
  if (beside) text = `${text.replace(beside[1], first!.phrase).replace(/[\s.]+$/, '')}. on ${beside[2] ?? beside[3]}`
  for (let market = getInstrument(text), count = 0; market && count < 8; market = getInstrument(text), count++) {
    const name = market.phrase.replace(/[/]/g, '\\/')
    const before = text
    text = text.replace(new RegExp(`\\b${name}(?:'s)?(?: price)?${subjectVerb}`, 'g'), 'price')
      .replace(new RegExp(`\\b(on|in) (?:the )?${name} (?=(?:the )?${timePattern})`), '$1 ')
      .replace(new RegExp(`\\b(?:(?:on|for|in|of|using|with) )?(?:my |the )?${name}(?:'s)?\\b(?: (?:chart|pair|market|spot))?`), ' ')
    if (text === before) break
  }
  return normalizeVerbs(text.replace(/\s+/g, ' ').replace(/\s+([,.;])/g, '$1').trim())
    .replace(/\bsell(?: it)? short\b|\bshort sell\b/g, 'short')
}

/** "Buy at 60000 and sell at 65000" names price levels, which are ordinary price rules. */
function readPriceLevels(text: string, notes: string[]): string {
  let opened: Side | undefined
  return text.replace(/\b((?:go |enter )?(?:buy|long|short|sell|exit|close|cover))(?: it| in| again)?((?: on)?(?: \d+[mhdw])?) (?:(?:at|around|@|when (?:it |price )?(?:hits|reaches|is at|gets to))(?: price)?|(?:when |if )?(?:it|price) (?:hits|reaches|is at|gets to|touches)) ?\$?(\d[\d,]*(?:\.\d+)?)(?=\s*(?:$|[,.;](?:\s|$)|and\b|then\b|with\b|on\b|or\b))/g, (match, verb: string, frame: string, level: string) => {
    const closing = /exit|close|cover/.test(verb) || (/sell/.test(verb) && opened === 'BUY') || (/buy/.test(verb) && opened === 'SELL')
    if (closing && (!opened || Number(level.replaceAll(',', '')) <= 100)) return match
    if (closing) {
      notes.push(`The exit at ${level} waits for a candle that closes at or ${opened === 'SELL' ? 'below' : 'above'} it`)
      return `exit when price ${opened === 'SELL' ? '<=' : '>='} ${level}`
    }
    const side: Side = /short|sell/.test(verb) ? 'SELL' : 'BUY'
    if (!/\$/.test(match) && Number(level.replaceAll(',', '')) <= 100) return match
    opened = side
    notes.push(`The entry at ${level} waits for a candle that closes at or ${side === 'SELL' ? 'above' : 'below'} it`)
    return `${verb}${frame} when price ${side === 'SELL' ? '>=' : '<='} ${level}`
  })
}

const actionWords = '(?:buy(?:ing)?|sell(?:ing)?|enter(?:ing)?|trad(?:e|es|ing)|longs?|longing|shorts?|shorting|entr(?:y|ies)|positions?|go(?:ing)? (?:long|short)|open(?:ing)?|tak(?:e|ing)|signals?)'
const deniedLead = `(?:(?:do not|never|avoid|skip|no|stop|ignore|without)(?: (?:ever |any |new |it|the |this |in |a )*${actionWords}?)?(?: (?:it|this|trades?|positions?|entries|signals?|anything|new trades?))*(?: [a-z]{3,8}(?:/[a-z]{3,5})?)?(?: (?:on |in )?(?:the )?(${timePattern}))? (?:when(?:ever)?|if|while|as long as|once|in case)|(?:only )?(?:not|never|except|excluding) (?:when(?:ever)?|if|while|in case)|(?:stay|sit|keep) (?:out|away|flat)(?: of (?:the market|trades?))? (?:when|if|while)|(?:do not|never|avoid|no) ${actionWords}(?=\\s+(?:above|below|over|under)\\b)|unless|except (?:when|if))`
const deniedPattern = new RegExp(`(?:^|[,.;]?\\s+)(?:(?:and|but|also|then|just|please)\\s+)*${deniedLead}\\s+(.+?)(?=\\s*[.;](?:\\s|$)|\\s*,\\s*(?:and\\s+|but\\s+)|,?\\s+(?:and\\s+|then\\s+|but\\s+)*(?:exit|sell|close|cover|buy|go (?:long|short)|short|long|do not|unless|not when|not if|never|skip|avoid)\\b|\\s+(?:when|if)\\b|\\s*,\\s*(?:on |in )?${timePattern}|\\s*$)`)

/** "Exit when it turns bearish" keeps speaking of the indicator that opened the trade. */
function nameSubject(body: string, entries: Clause[]): string {
  const lines = [...entries.map(clause => clause.body).join(' ').matchAll(new RegExp(`(?:${timePattern} )?(?:\\d+ (?:ema|sma)|(?:ema|sma) \\(?\\d+\\)?|vwap|supertrend|kijun)`, 'g'))]
  if (lines.length) body = body.replace(/\b(above|below|over|under) it$/, (_match, side: string) => `${side} ${lines.at(-1)![0]}`)
  const state = body.match(/^(?:it|that|this) ((?:turns?|flips?|goes|becomes|is|changes?|switches)\b.*)$/)
  const subjects = state && [...entries.map(clause => clause.body).join(' ').matchAll(new RegExp(`(?:${timePattern} )?(?:supertrend|psar|macd(?: histogram)?|trend|cloud)\\b`, 'g'))]
  return subjects?.length ? `${subjects.at(-1)![0]} ${state![1]}` : body
}

/** Takes out "don't buy if X", "but not when X" and "unless X", which forbid entries instead of causing them. */
export function takeDenials(text: string): { text: string; denied: string[] } {
  const denied: string[] = []
  for (let match = text.match(deniedPattern), count = 0; match && count < 8; match = text.match(deniedPattern), count++) {
    const before = text.slice(0, match.index)
    const after = text.slice(match.index! + match[0].length)
    const [, frame, body] = match
    const lastExit = Math.max(...[...before.matchAll(/\b(?:exit|close|cover|sell)(?: \w+)? (?:when|if|once|on|at|after)\b/g)].map(found => found.index), -1)
    const lastEntry = Math.max(...[...before.matchAll(/\b(?:buy|long|enter|short)\b/g)].map(found => found.index), -1)
    if (lastExit > lastEntry && lastEntry >= 0 && !new RegExp(`\\b${actionWords}\\b`).test(match[0].slice(0, match[0].indexOf(body)))) {
      // An exception after an exit rule holds that exit back. It says nothing about entries.
      text = `${before}, and not (${body.trim()})${after}`
    } else {
      denied.push(body.trim())
      text = `${before}${frame ? ` ${frame}` : ''} ${after}`
    }
  }
  return { text: text.trim(), denied }
}

const scorePattern = /^(?:(.+?)\s*,?\s+(?:and|with|plus)\s+)?(?:at least |any |minimum |min(?:imum)? of |a minimum of )?(\d|two|three|four|five)(?:\s*\+| or more)?\s*(?:of|out of|\/)\s*(?:the |these |those |my |following )*(\d+|two|three|four|five|six)?\s*(?:(?:conditions?|signals?|rules?|following|things|indicators?|confirmations?|are|is|true|met|agree|align|line up|hold|match|confirm)\b\s*)*[:,-]?\s*(.+)$/

function parseScore(body: string, context: RuleContext): { conditions: Condition[]; threshold: number } | { clarification: string } | undefined {
  const match = body.match(scorePattern)
  if (!match) return
  const [, required, thresholdText, totalText, list] = match
  const threshold = readCount(thresholdText)
  const total = totalText ? readCount(totalText) : undefined
  let items = list.split(/\s*,\s*(?:and\s+|or\s+)?|\s*\n\s*/).filter(Boolean)
  if (items.length < 2 || (total !== undefined && items.length < total)) items = list.split(/\s*,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+/).filter(Boolean)
  if (total !== undefined && items.length !== total) return { clarification: `The request names ${total} rules to score, but ${items.length} were listed. Which ${total} rules should count?` }
  const atoms: Atom[] = []
  for (const item of items) {
    const groups = parseGroups(item, context)
    if (!groups) return
    if (groups.length !== 1 || groups[0].length !== 1) return { clarification: `“${item}” combines several checks, so it cannot count as one point. Which single comparison should it use?` }
    atoms.push(groups[0][0])
  }
  if (threshold < 1 || threshold > atoms.length) return { clarification: `How many of the ${atoms.length} listed rules must hold?` }
  let needed: Atom[] = []
  if (required) {
    const groups = parseGroups(required, context)
    if (!groups || groups.length !== 1) return
    needed = groups[0]
  }
  return { threshold, conditions: toConditions([[...needed.map(atom => ({ ...atom, required: true })), ...atoms]], 'entry') }
}

const derivedFrame = (operand: Indicator) => /^(?:DONCHIAN_|CHANGE_PCT)/.test(operand.type) || (operand.type === 'PRICE' && operand.source !== 'close' && operand.source !== undefined)
const operandsOf = (conditions: Condition[]) => conditions.flatMap(rule => typeof rule.right === 'object' ? [rule.left, rule.right] : [rule.left])

/** Chooses the signal timeframe when it is not named outside the rules, and folds matching overrides into it. */
function resolveTimeframe(rules: Condition[][], trailing: Timeframe[], stated?: Timeframe, besideMarket?: Timeframe): { timeframe: Timeframe; explicit: boolean; override: boolean } {
  if (stated) return { timeframe: stated, explicit: true, override: false }
  if (besideMarket) return { timeframe: besideMarket, explicit: true, override: true }
  // A price compared with another period's price borrows that period's level and says nothing about the chart.
  const operands = rules.flatMap(set => set.flatMap(rule => typeof rule.right === 'object' && rule.left.type === 'PRICE' && rule.right.type === 'PRICE' && !rule.left.timeframe && !trailing.includes(rule.right.timeframe!) ? [rule.left] : operandsOf([rule]))).filter(operand => !operand.type.startsWith('TIME_SINCE_'))
  const framed = operands.filter(operand => operand.timeframe && (!derivedFrame(operand) || trailing.includes(operand.timeframe)))
  const frames = [...new Set(framed.map(operand => operand.timeframe!))].sort((a, b) => frameRank.indexOf(a) - frameRank.indexOf(b))
  const all = [...new Set(operands.flatMap(operand => operand.timeframe ?? []))].sort((a, b) => frameRank.indexOf(a) - frameRank.indexOf(b))
  const everywhere = operands.every(operand => operand.timeframe === frames[0] || operand.type === 'PRICE')
  if (frames.length > 1 || (frames.length === 1 && (trailing.includes(frames[0]) || everywhere))) return { timeframe: frames[0], explicit: true, override: true }
  const smallest = all[0]
  return { timeframe: smallest && frameRank.indexOf(smallest) < frameRank.indexOf('1h') ? smallest : '1h', explicit: false, override: false }
}

function foldTimeframe(rules: Condition[], timeframe: Timeframe): Condition[] {
  const fold = (operand: Indicator): Indicator => operand.timeframe === timeframe ? { ...operand, timeframe: undefined } : operand
  return rules.map(rule => ({ ...rule, left: fold(rule.left), right: typeof rule.right === 'object' ? fold(rule.right) : rule.right }))
}

export function sizingFor(settings: Settings, notes: string[]): Action {
  const { risk } = settings
  const action: Action = { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 10, leverage: risk.leverage ?? 1 }
  if (settings.action.quantityType) return { ...action, ...settings.action }
  if (risk.riskPerTradePct !== undefined) return { ...action, quantityType: 'VOLATILITY_RISK_PCT', quantityValue: risk.riskPerTradePct }
  notes.push('10% of paper account equity for position sizing')
  return action
}

export const hasStop = (risk: RiskParameters) => risk.stopLossPercentage !== undefined || risk.stopLossAtrMultiple !== undefined
export const hasProtection = (risk: RiskParameters) => hasStop(risk) || risk.takeProfitPercentage !== undefined || risk.takeProfitAtrMultiple !== undefined ||
  risk.trailingStopPercentage !== undefined || risk.trailingStopAtrMultiple !== undefined || !!risk.takeProfitLadder?.length

export function limitError(action: Action, risk: RiskParameters, conditions: Condition[]): string | undefined {
  if (conditions.some(({ left, right }) => (left.type === 'RSI' && typeof right === 'number' && (right < 0 || right > 100)) ||
      [left, right].some(operand => typeof operand === 'object' && Object.entries(operand.parameters ?? {}).some(([key, value]) =>
        ['period', 'fast', 'slow', 'signal'].includes(key) && (!Number.isInteger(value) || value < 1 || value > 500))))) {
    return 'Use RSI thresholds between 0 and 100 and indicator lookbacks from 1 to 500 candles.'
  }
  if ((action.quantityValue ?? 0) <= 0 || (action.quantityType === 'PERCENT_OF_ACCOUNT' && action.quantityValue! > 100) ||
      (action.leverage ?? 1) < 1 || (action.leverage ?? 1) > 125) {
    return 'Specify a positive position size, a balance allocation up to 100%, and leverage from 1x to 125x.'
  }
  if (Object.entries(risk).some(([key, value]) => typeof value === 'number' && key !== 'leverage' && value <= 0)) {
    return 'Specify positive risk limits or ask to remove the limit.'
  }
  if ((risk.riskPerTradePct !== undefined || action.quantityType === 'VOLATILITY_RISK_PCT') && !hasStop(risk)) {
    return 'What stop loss should be used to calculate the amount to risk per trade?'
  }
  if (risk.takeProfitRMultiple !== undefined && !hasStop(risk)) return 'Which stop loss should the reward-to-risk target be measured from?'
  if ((risk.stopLossPercentage ?? 0) >= 100 || (risk.trailingStopPercentage ?? 0) >= 100 ||
      (action.type === 'SELL' && (risk.takeProfitPercentage ?? 0) >= 100) || (risk.riskPerTradePct ?? 0) > 100) {
    return 'Use risk percentages that yield an attainable price and risk at most 100% of equity.'
  }
}

export function chandelierExit(side: Side, settings: Pick<Settings, 'chandelier'>): Atom {
  return {
    left: { type: 'PRICE', source: 'close' }, comparator: side === 'BUY' ? 'CROSSES_BELOW' : 'CROSSES_ABOVE',
    right: { type: side === 'BUY' ? 'CHANDELIER_LONG' : 'CHANDELIER_SHORT', parameters: { ...settings.chandelier! } },
  }
}

export function compilePlainEnglish(prompt: string, current?: StrategyDSL): CompileResult {
  const normalized = normalizeRequest(prompt)
  if (current && isStrategyEdit(normalized)) return editStrategy(prompt, normalized, current)
  return compileNewStrategy(prompt, normalized)
}

/** "RSI below 30, buy" and "RSI below 30 then buy" put the action last without a "when". */
function moveActionFirst(text: string): string {
  const match = text.match(/^((?:(?!\b(?:when|if|whenever|once|buy|sell|long|short|exit|enter)\b).)+?)(?:,\s*(?:then\s+)?|\s+then\s+|\s*(?:->|=>?|→)\s*)((?:(?:go|enter)\s+)?(?:buy|sell|long|short)\b(?:(?!\b(?:when|if|whenever|once)\b)[^,.;])*?)(\s*(?:[,.;]|\band\b|\bthen\b).*)?\.?$/)
  if (!match) return text
  const frames = new Set([...text.matchAll(new RegExp(timePattern, 'g'))].map(found => asTimeframe(found[0])))
  const lead = match[1].match(new RegExp(`^(?:on (?:the )?)?(${timePattern})(?: (?:chart|candles?|timeframe))?[,:]?\\s+(.+)$`))
  // With one timeframe in the whole request, a leading "30m" says where the strategy runs.
  const [frame, condition] = lead && frames.size === 1 ? [` ${lead[1]}`, lead[2]] : ['', match[1]]
  if (!parseGroups(condition, { kind: 'entry', trailing: [], notes: [], timeframe: '1h' })) return text
  return `${match[2]}${frame} when ${condition}${match[3] ?? ''}`
}

/** True for "exit my BTC long when RSI hits 80", which changes a strategy and cannot start one. */
export function describesOnlyExits(text: string): boolean {
  const { prefix, clauses } = splitClauses(removeMarket(text))
  return clauses.length > 0 && clauses.every(clause => clause.kind === 'exit') && !stripFiller(prefix)
}

/** "Hold while supertrend is green" enters on the condition and leaves when it stops. */
function readHoldings(text: string): string {
  const match = text.match(/^((?:(?!\b(?:when|if|while|buy|sell)\b)[^,.;])*?)\b(?:only )?(?:hold|stay|be|remain|keep|own)(?: in(?: the market)?| invested)?((?: it)?(?: (?:long|short))?)(?: (?:it|position))?,? (?:only )?(?:while|as long as|when|whenever|if)\s+([^,.;]+?)((?:\s*[,.;].*)?)$/)
  if (!match || /\b(?:buy|sell|exit)\b/.test(match[3])) return text
  return `${/short/.test(match[2]) ? 'short' : 'long'} ${match[1]} when ${match[3]}. exit when not (${match[3]})${match[4]}`
}

/** "The upper band" belongs to whichever channel the request names. */
function nameBands(text: string): string {
  const channel = /\bkeltner\b/.test(text) && !/\b(?:bollinger|bb)\b/.test(text) ? 'keltner' : /\bdonchian\b/.test(text) && !/\b(?:bollinger|bb|keltner)\b/.test(text) ? 'donchian' : 'bollinger'
  return text
    .replace(/\b(upper|lower|middle|mid|opposite|center|centre) (?:band|line|channel)\b/g, (match, edge: string) => edge === 'opposite' ? match : `${/^(?:mid|cen)/.test(edge) ? 'middle' : edge} ${channel}`)
    .replace(/\b(?:tp|take profits?|target|book profits?|profit target)(?: is)?(?: at| on| when (?:it|price) (?:hits|reaches|touches))? (?=(?:the )?(?:upper|lower|middle|vwap|kijun|supertrend|yesterday|\d+ (?:ema|sma)\b|(?:ema|sma) \d|\d+[ -](?:bar|candle|day)))/g, 'exit when target ')
}

function compileNewStrategy(prompt: string, normalized: string): CompileResult {
  let source = normalized
  const limit = source.match(/(?<!stop[ -])\b(?:a )?limit order\s+(?:at\s+)?(\d+(?:\.\d+)?)\s*%\s+(below|above)\s+(?:the\s+)?signal(?: candle)? close\b/)
  if (limit) source = source.replace(limit[0], ' ')
  const settings = extractSettings(normalizeVerbs(source))
  if (settings.error) return { clarification: settings.error, alternative: settings.alternative }
  const { risk } = settings
  const markets = getMarkets(settings.text)
  const units = settings.text.match(new RegExp(`\\b(?:buy|short|sell|use|size(?: to)?|long)\\s+(\\d[\\d,.]*)\\s+(?:shares?(?: of)? |units?(?: of)? )?(?:${unitTicker}|${equityNames})\\b`))
  let text = markets.length === 1 ? readPriceLevels(removeMarket(settings.text), settings.notes) : settings.text
  text = readHoldings(nameBands(text))

  const exitOpposite = /\b(?:exit|close|sell|cover)(?: it| the position)?\s+(?:on|at|when|with)\s+(?:the |an? )?(?:opposite|reverse|inverse)(?: signal| cross(?:over)?| happens| condition| occurs)*\b/
  const reversesExit = exitOpposite.test(text)
  text = text.replace(exitOpposite, ' ')
  const mirrorPhrase = /(?:[,.;]\s*|\s+)(?:and\s+|then\s+|but\s+)*(?:vice[- ]versa(?: for (?:the )?shorts?)?|(?:do |use )?(?:the )?(?:exact )?(?:opposite|reverse|inverse|mirror(?:ed)?)(?: (?:rules?|conditions?|logic|signals?|setup))?(?: (?:for|to|on))?(?: (?:the|go|going|enter))?\s+shorts?(?: side| trades?| entries)?|(?:go )?short on the opposite(?: signals?| conditions?)?|mirror (?:it|this|that|the rules)(?: for)?(?: the)? shorts?(?: side)?)\b/
  const mirrored = mirrorPhrase.test(text)
  text = text.replace(mirrorPhrase, ' ')
  const bothSides = bothSidesPattern
  const wantsBoth = bothSides.test(text)
  const holds = '(?:do not|never) (?:sell|exit|close)(?: (?:it|the (?:trade|position)|my position))?'
  if (/\b(?:buy|long)\b/.test(text)) {
    text = text.replace(new RegExp(`\\b${holds} (?:unless|until|before|till)\\b`, 'g'), 'exit when')
    if (new RegExp(`\\b(?:${holds}|avoid (?:selling|exiting|closing)) (?:when|if|while)\\b`).test(text)) {
      return { clarification: 'Which exit rule should wait in that case? Write it as one rule, such as “exit when RSI is above 70 unless ADX is above 40”.', tryProvider: true }
    }
  }
  const { text: allowed, denied } = takeDenials(text)
  text = allowed
  const onlyPhrase = /(?:,\s*)?\b(?:(long|short)s?[- ]only|only (?:go |take )?(long|short)s?|no (short|long)(?:s|ing)?)\b(?! (?:when|if))/
  const only = text.match(onlyPhrase)
  text = invertLeadingRules(text.replace(bothSides, ' ').replace(onlyPhrase, ' '))

  if (/\b(?:margin|funding rate|order\s*book|liquidations?|open interest)\b/.test(text)) {
    return { clarification: 'This strategy needs data or execution beyond closed candles. Which candle-based rule should replace it?' }
  }
  if (/\b(?:hedge|rebalance|pairs trading)\b/.test(text)) return { clarification: 'Specify a single entry side and a single market pair for this strategy.' }

  text = moveActionFirst(text)
  const split = splitClauses(text)
  let clauses = split.clauses
  let prefix = split.prefix
  const headers = [prefix, ...clauses.map(clause => clause.header), ...clauses.map(clause => clause.loose)]
  const headerText = headers.join(' . ')
  if (/\b(?:grid|twap|stop[- ]limit|stop (?:buy|sell|order)|martingale|dca)\b/.test(headerText)) {
    return { clarification: 'What exact order price, timing or sequence should this strategy use?' }
  }
  if (/\blimit (?:buy|sell|order)\b/.test(headerText) && !limit) {
    return { clarification: 'How far from the signal close should the entry limit be? Give the percentage and whether it is above or below the close.' }
  }
  if (markets.length > 1) return { clarification: `One strategy trades one market pair. Which should this one use: ${markets.map(market => market.symbol).join(' or ')}?` }
  const market = markets[0]
  const framePattern = new RegExp(timePattern)
  const unsupported = text.match(/\b\d+[ -]?(?:min(?:ute)?|hour|day|week)s?(?= (?:candles?|charts?|bars?|timeframe))|\b(?:on|using) (?:the )?\d+[ -]?(?:minutes?|hours?|days?|weeks?)\b(?! (?:high|low|ema|sma|average))|\b\d+[mhdw]\b(?! (?:price )?change)|\b(?:the )?(?:monthly|quarterly|yearly)\b/g)
    ?.map(frame => frame.replace(/^(?:on|using) (?:the )?/, '')).find(frame => !new RegExp(`^${timePattern}$`).test(frame))
  if (unsupported) return { clarification: `Which supported candle timeframe should replace ${unsupported}?` }
  const headerFrames = headers.flatMap(header => header.match(new RegExp(`${timePattern}(?! (?:\\d+ )?(?:ema|sma|trend(?![ -]?(?:follow|strategy|bot|trad|system))|supertrend|rsi|regime|uptrend|downtrend))`, 'g')) ?? [])
  let stated = headerFrames.length ? asTimeframe(headerFrames[0]) : undefined
  if (new Set(headerFrames.map(asTimeframe)).size > 1) return { clarification: 'Which single timeframe should produce the signals?', tryProvider: true }
  // "BTC 4h RSI above 50" names the chart right after the market. With a second timeframe in the text it may belong to the indicator.
  const named = new Set([...settings.text.matchAll(new RegExp(timePattern, 'g'))].map(match => asTimeframe(match[0])))
  const besideMarket = market && named.size === 1 &&
    new RegExp(`^,?\\s*${timePattern}`).test(settings.text.slice(settings.text.indexOf(market.phrase) + market.phrase.length)) ? [...named][0] : undefined
  if (!stated) {
    for (const clause of clauses) {
      const frame = clause.body.match(new RegExp(String.raw`,\s*(?:(?:on|in|using)\s+)?(?:the\s+)?(${timePattern})(?:\s+(?:chart|candles?|bars?|timeframe))?(?=\s*(?:,|$))`))
      if (!frame) continue
      stated = asTimeframe(frame[1])
      clause.body = clause.body.replace(frame[0], ' ')
      break
    }
  }

  if (units && !settings.action.quantityType) settings.action = { quantityType: 'SHARES', quantityValue: Number(units[1].replaceAll(',', '')) }
  const cleanHeader = (value: string) => {
    let cleaned = value
    if (units) cleaned = cleaned.replace(units[1], ' ')
    if (stated) cleaned = cleaned.replace(framePattern, ' ')
    return cleaned
  }

  const entries = clauses.filter(clause => clause.kind === 'entry')
  const namedSide: Side | undefined = only ? (only[1] ?? only[2]) === 'short' || only[3] === 'long' ? 'SELL' : 'BUY' : /\b(?:short|sell)(?:-only)?\b/.test(prefix) && !/\b(?:buy|long)\b/.test(prefix) ? 'SELL' : /\b(?:buy|long)(?:-only)?\b/.test(prefix) ? 'BUY' : undefined
  const headerSide = namedSide ?? (wantsBoth ? 'BUY' : undefined)
  let assumedSide = false
  let atLine = false
  if (!entries.length) {
    // "Buy BTC on a golden cross" names its rule without "when".
    const candidate = cleanHeader(prefix).replace(/^.*?\b(?:buy|sell|long|short)\b/, ' ').replace(/^(?:\s|,|:|-|\b(?:i|want|to|position|trade|both|ways|on|at|the|a|an|with|using|for|candles?|chart)\b)+/, '').replace(/[.;]\s*$/, '').replace(/(?:\s+(?:on|in|at|with|using|and))+\s*$/, '')
    atLine = new RegExp(`\\b(?:at|on|near|off|from) (?:the )?${candidate.replace(/[.*+?^$\{()|[\]\\}]/g, '\\$&')}`).test(prefix.replace(/\s+/g, ' '))
    const context: RuleContext = { kind: 'entry', side: headerSide, trailing: [], notes: [], timeframe: stated ?? '1h', atLine }
    if (stripFiller(candidate) && parseGroups(candidate, context)) {
      const entry: Clause = { kind: 'entry', side: headerSide, header: '', body: candidate, loose: '' }
      entries.push(entry)
      clauses = [entry, ...clauses]
      prefix = cleanHeader(prefix).replace(candidate, ' ')
    }
  }
  const sides = new Set(entries.flatMap(clause => clause.side ?? headerSide ?? []))
  // "Exit long when ..." also tells which side the unnamed entry opens.
  let side = entries[0]?.side ?? headerSide ?? clauses.find(clause => clause.kind === 'exit' && clause.side)?.side
  // Rules without a direction open longs, unless the trigger itself points down.
  if (!side && entries.length && market && !/\bcross\w* (?:below|under|down)|\bbearish\b|\bdeath cross\b/.test(entries.map(clause => clause.body).join(' '))) {
    side = 'BUY'
    assumedSide = true
  }
  const both = sides.size > 1 || mirrored || wantsBoth

  // Settings and header phrases that are themselves rules, such as "with a 4h trend filter".
  const extras: string[] = []
  const leftovers: string[] = []
  for (const header of [prefix, ...clauses.flatMap(clause => [clause.header, clause.loose])]) {
    for (const piece of cleanHeader(header).split(/\s*[,.;]\s*|\b(?:with|using|and)\b/)) {
      const words = stripFiller(piece)
      if (!words || namesUsedIndicators(words, clauses)) continue
      const phrase = piece.replace(/^(?:\s|\b(?:a|an|the|only|also|trade|in|when|if|then)\b)+/, '').trim()
      if (/^(?:please|thanks|thank)\b/.test(words)) continue
      const probe: RuleContext = { kind: 'entry', side, trailing: [], notes: [], timeframe: stated ?? '1h' }
      if (side && parseGroups(phrase, probe)) extras.push(phrase)
      else leftovers.push(words)
    }
  }
  if (denied.length) settings.notes.push(`Entries are blocked while ${denied.join(', or while ')}`)
  const qualifier = headerText.match(/\b(?:unless|except|only during|only between|only after|before|every|weekends?|during)\b[^.,;]*/)

  const notes: string[] = [...settings.notes]
  if (/\b(?:moving average|mas?)\b/i.test(prompt) && !/\b(?:exponential|simple|weighted|hull)\b/i.test(prompt)) notes.push('“Moving average” is read as a simple moving average')
  if (assumedSide) notes.push('Long only, because no direction was named')
  const action = sizingFor(settings, notes)
  if (side) action.type = side
  if (limit) Object.assign(action, { orderType: 'LIMIT', limitPriceOffsetPct: Number(limit[1]) })
  const instruments = market ? [{ symbol: market.symbol, assetClass: market.assetClass, weight: undefined }] : undefined
  const sized = settings.action.quantityType || risk.riskPerTradePct !== undefined
  const constraints: StrategyConstraints = {
    instruments, timeframe: stated,
    action: {
      type: side, orderType: action.orderType, limitPriceOffsetPct: action.limitPriceOffsetPct, leverage: action.leverage,
      ...(sized ? { quantityType: action.quantityType, quantityValue: action.quantityValue } : {}),
    },
    riskParameters: { ...risk },
    filters: settings.filter ? [settings.filter] : undefined,
  }
  if (limit && side && (side === 'BUY' ? limit[2] !== 'below' : limit[2] !== 'above')) {
    return { clarification: 'For a resting limit, set a long entry below the signal close or a short entry above it. Which offset should it use?' }
  }
  if (limit && both) return { clarification: 'Trading both directions needs market entries. Should this strategy use market orders or one side?' }
  if (qualifier) return { clarification: `What exact candle-based rule should “${qualifier[0].trim()}” add to the entry?`, tryProvider: true, constraints }
  if (leftovers.length && market && side) {
    return { clarification: `How should “${leftovers.join(', ').slice(0, 100)}” affect orders or signals?`, tryProvider: true, constraints }
  }
  if (!market) return { clarification: 'Which market pair should the strategy trade?', missing: 'market' }
  if (!entries.length && denied.length) return { clarification: `“${denied[0]}” says when to stay out. Which rule should open a position?`, tryProvider: true }
  if (!side) return { clarification: 'Should the strategy enter long or short?', missing: 'side', constraints }
  if (!entries.length && clauses.length) return { clarification: 'That describes when to exit. What exact entry condition should open the position?', missing: 'entry', constraints }
  if (!entries.length) return { clarification: 'What exact entry condition should open the position?', missing: 'entry', constraints }

  type SideRules = { entry: Condition[]; exit: Condition[] }
  type CompiledRules = { rules: Record<Side, SideRules>; trailing: Timeframe[]; threshold?: number; ruleNotes: string[] }
  type RuleQuestion = { clarification: string; tryProvider?: boolean; entry?: Condition[] }
  const compileRules = (assumed: Timeframe): CompiledRules | RuleQuestion => {
    const trailing: Timeframe[] = []
    const ruleNotes: string[] = []
    const rules: Record<Side, SideRules> = { BUY: { entry: [], exit: [] }, SELL: { entry: [], exit: [] } }
    let threshold: number | undefined
    const context = (kind: 'entry' | 'exit', ruleSide: Side): RuleContext => ({ kind, side: ruleSide, trailing, notes: ruleNotes, timeframe: assumed, atLine })
    for (const clause of entries) {
      const ruleSide = clause.side ?? side
      const body = clause.body
      const score = parseScore(body, context('entry', ruleSide))
      if (score && 'clarification' in score) return score
      if (score) {
        if (rules[ruleSide].entry.length || (threshold !== undefined && threshold !== score.threshold)) return { clarification: 'Use one scored rule list per side with the same threshold.' }
        threshold = score.threshold
        rules[ruleSide].entry = score.conditions
        continue
      }
      const repeated = recross(body, rules[side].entry)
      const groups = repeated ? [[repeated]] : parseGroups(body, context('entry', ruleSide))
      if (!groups) return { clarification: `What is the exact entry rule for “${body.slice(0, 150)}”? Include an indicator or price, a comparison and its threshold.`,
        tryProvider: !/\b(?:and|or)\s*$|\b(?:and|or)\s*\)/.test(body) }
      rules[ruleSide].entry = toConditions([...toGroups(rules[ruleSide].entry), ...groups], 'entry')
    }
    const filters = [...extras.map(text => ({ text, deny: false })), ...denied.map(text => ({ text, deny: true }))]
    for (const { text: extra, deny } of filters) {
      for (const ruleSide of ['BUY', 'SELL'] as const) {
        const existing = rules[ruleSide].entry
        if (!existing.length) continue
        const parsed = parseGroups(extra, context('entry', ruleSide))
        const added = parsed && deny ? negateGroups(parsed) : parsed
        if (!added && deny) return { clarification: `When exactly should “${extra}” block an entry? Describe it as a level, such as “RSI above 70”, because a crossing lasts one candle.`, tryProvider: true }
        if (!added) return { clarification: `How should “${extra}” filter ${ruleSide === 'BUY' ? 'long' : 'short'} entries?`, tryProvider: true }
        if (threshold !== undefined) {
          if (added.length !== 1) return { clarification: `Which single rule should “${extra}” require?`, tryProvider: true }
          rules[ruleSide].entry = toConditions([[...added[0].map(atom => ({ ...atom, required: true })), ...existing]], 'entry')
        } else rules[ruleSide].entry = toConditions(toGroups(existing).flatMap(group => added.map(other => [...group, ...other])), 'entry')
      }
    }
    if (settings.cooldown) {
      const wait: Atom = { left: { type: 'TIME_SINCE_LAST_TRADE' }, comparator: 'GREATER_THAN_OR_EQUAL', right: settings.cooldown }
      for (const ruleSide of ['BUY', 'SELL'] as const) {
        const existing = rules[ruleSide].entry
        if (existing.length) rules[ruleSide].entry = toConditions(toGroups(existing).map(group => [...group, threshold === undefined ? wait : { ...wait, required: true }]), 'entry')
      }
    }
    for (const ruleSide of ['BUY', 'SELL'] as const) {
      const opener = rules[ruleSide].entry.find(rule => /^(?:RSI|STOCH|MFI|CCI|WILLIAMS_R|ZSCORE)/.test(rule.left.type) && rule.left.type !== 'RSI_DIVERGENCE')
      const subject = opener?.left
      const subjectLevel = typeof opener?.right === 'number' ? opener.right : undefined
      if (!rules[ruleSide].entry.length) continue
      const past = ruleSide === 'BUY' ? { comparator: /GREATER|ABOVE/, line: /_(?:UPPER|MIDDLE|HIGH)$/ } : { comparator: /LESS|BELOW/, line: /_(?:LOWER|MIDDLE|LOW)$/ }
      const brokeOut = rules[ruleSide].entry.some(rule => rule.left.type === 'PRICE' && past.comparator.test(rule.comparator) && typeof rule.right === 'object' && past.line.test(rule.right.type))
      const groups: Atom[][] = []
      for (const clause of clauses.filter(clause => clause.kind === 'exit' && (clause.side ?? ruleSide) === ruleSide)) {
        // A shared exit is written for the first side, so the other side reads its mirror.
        const target = clause.side ?? side
        clause.body = nameSubject(clause.body, entries)
        const repeated = recross(clause.body, rules[target].entry)
        const level = /^\$?\d[\d,.]*$/.test(clause.body) ? `it hits ${clause.body}` : clause.body
        const parsed = repeated ? [[repeated]] : parseGroups(level, { ...context('exit', target), subject, subjectLevel, brokeOut })
        if (!parsed) return { clarification: `What should trigger the exit in “${clause.body.slice(0, 150)}”?`, tryProvider: true, entry: rules[side].entry }
        if (target === ruleSide) { groups.push(...parsed); continue }
        const opposite = mirrorConditions(toConditions(parsed, 'exit'), 'exit')
        if (!opposite) return { clarification: 'What should close the short position?', tryProvider: true }
        groups.push(...toGroups(opposite))
      }
      if (reversesExit) {
        const trigger = rules[ruleSide].entry.filter(rule => rule.comparator.startsWith('CROSSES_'))
        const opposite = mirrorConditions((trigger.length ? trigger : rules[ruleSide].entry).slice(0, 1), 'exit')
        if (!opposite) return { clarification: 'What exact rule is the opposite exit signal?' }
        groups.push(opposite)
        ruleNotes.push('The opposite signal is the reverse of the first entry trigger')
      }
      if (settings.maxHold) {
        const held = parseGroups(`after ${settings.maxHold}`, context('exit', ruleSide))
        if (!held) return { clarification: 'How long should the position be held at most?' }
        groups.push(...held)
      }
      if (settings.chandelier) groups.push([chandelierExit(ruleSide, settings)])
      rules[ruleSide].exit = toConditions(groups, 'exit')
    }
    return { rules, trailing, threshold, ruleNotes }
  }

  let compiled = compileRules(stated ?? '1h')
  if ('clarification' in compiled) {
    return { clarification: compiled.clarification, tryProvider: compiled.tryProvider,
      constraints: compiled.entry ? { ...constraints, entryConditions: compiled.entry } : constraints }
  }
  const listed = (result: CompiledRules | RuleQuestion) => 'rules' in result ? [result.rules.BUY.entry, result.rules.BUY.exit, result.rules.SELL.entry, result.rules.SELL.exit] : []
  let frame = resolveTimeframe(listed(compiled), compiled.trailing, stated, besideMarket)
  if (frame.timeframe !== (stated ?? '1h')) {
    const again = compileRules(frame.timeframe)
    if (!('clarification' in again)) compiled = again
    frame = resolveTimeframe(listed(compiled), compiled.trailing, stated, besideMarket)
  }
  const { timeframe } = frame
  notes.push(...compiled.ruleNotes)
  const opposite: Side = side === 'BUY' ? 'SELL' : 'BUY'
  const main = compiled.rules[side]
  const other = compiled.rules[opposite]
  if (frame.override) for (const set of [main, other]) { set.entry = foldTimeframe(set.entry, timeframe); set.exit = foldTimeframe(set.exit, timeframe) }
  if (both && !other.entry.length) {
    const entry = mirrorConditions(main.entry, 'entry')
    const exit = mirrorConditions(main.exit, 'exit')
    if (!entry || !exit) return { clarification: 'What exact rule should open the opposite side? A fixed price level has no mirrored version.', tryProvider: true, constraints }
    other.entry = entry
    if (!other.exit.length) other.exit = exit
    notes.push(`The ${opposite === 'SELL' ? 'short' : 'long'} side mirrors the ${side === 'BUY' ? 'long' : 'short'} rules`)
  }
  if (main.entry.some(condition => condition.left.type === 'TIME_SINCE_ENTRY')) {
    return { clarification: 'What market condition should open the position? Elapsed time since entry can trigger an exit.' }
  }

  if (!frame.explicit) notes.push(`${timeframe} signal candles`)
  else if (!stated) notes.push(`${timeframe} read as the strategy timeframe`)
  if (settings.removed.has('stop') && (risk.riskPerTradePct !== undefined || risk.takeProfitRMultiple !== undefined)) {
    return { clarification: 'Risk-based sizing and reward-to-risk targets need a stop loss. What stop should be used?' }
  }
  if (!main.exit.length && !hasProtection(risk) && !risk.riskPerTradePct && risk.takeProfitRMultiple === undefined) {
    if (settings.removed.size && (settings.removed.has('stop') || settings.removed.has('target'))) {
      return { clarification: 'What should close the position? Specify an exit rule, stop loss, take profit or trailing stop.' }
    }
    risk.stopLossAtrMultiple = 2
    risk.takeProfitRMultiple = 2
    notes.push('a stop loss of 2 ATR and a target of twice that distance')
  } else if ((risk.riskPerTradePct !== undefined || risk.takeProfitRMultiple !== undefined) && !hasStop(risk)) {
    risk.stopLossAtrMultiple = 2
    notes.push('a stop loss of 2 ATR to measure the risk per trade')
  }
  const error = limitError(action, risk, [...main.entry, ...main.exit, ...other.entry, ...other.exit])
  if (error) return { clarification: error }
  if (!main.exit.length && !hasProtection(risk)) {
    return { clarification: 'What should close the position? Specify an exit rule, stop loss, take profit or trailing stop.' }
  }
  const strategy = StrategyDSLSchema.parse({
    name: `${market.symbol} ${timeframe} ${main.entry[0].left.type} ${both ? 'Long/Short' : side === 'SELL' ? 'Short' : 'Long'}`,
    description: prompt,
    instruments: [{ symbol: market.symbol, assetClass: market.assetClass }],
    timeframe,
    action,
    entryConditions: main.entry,
    exitConditions: main.exit,
    ...(both ? { oppositeSide: { entryConditions: other.entry, exitConditions: other.exit } } : {}),
    riskParameters: risk,
    filters: settings.filter ? [settings.filter] : undefined,
    ...(compiled.threshold !== undefined ? { logicGates: [{ id: 'gate-1', operator: 'WEIGHTED_SCORE', threshold: compiled.threshold }] } : {}),
  })
  return { strategy, assumptions: [...new Set(notes)] }
}
