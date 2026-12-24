import type { Action, RiskParameters, StrategyDSL } from '@/lib/types/strategy'
import { numberPattern, parseNumber, timePattern } from './language'

const assets: Record<string, string> = {
  bitcoin: 'BTC', ethereum: 'ETH', ether: 'ETH', solana: 'SOL', cardano: 'ADA', dogecoin: 'DOGE',
  avalanche: 'AVAX', chainlink: 'LINK', litecoin: 'LTC', polkadot: 'DOT',
  ripple: 'XRP', polygon: 'POL', matic: 'POL', tron: 'TRX', 'binance coin': 'BNB', beam: 'BEAMX', 'shiba inu': 'SHIB',
}
const cryptoTickers = 'btc|eth|sol|xrp|bnb|ada|doge|dot|avax|link|ltc|uni|atom|arb|op|apt|sui|near|trx|pepe|shib|pol|render|inj|ton|beamx|aave|bch|fil|wif|bonk|floki|jup|sei|tia|ena|wld|ondo|hbar|xlm|icp'
/** Tickers that are also ordinary words count as markets only where a market is expected. */
const wordTickers = new Set(['link', 'op', 'near', 'dot', 'render', 'atom', 'ton', 'uni', 'beam', 'apple', 'polygon'])
const equities: Record<string, string> = {
  aapl: 'AAPL', apple: 'AAPL', nvda: 'NVDA', nvidia: 'NVDA', tsla: 'TSLA', tesla: 'TSLA',
  msft: 'MSFT', microsoft: 'MSFT', amzn: 'AMZN', amazon: 'AMZN', spy: 'SPY', qqq: 'QQQ',
}

export type Market = StrategyDSL['instruments'][number] & { phrase: string }

export function getInstrument(text: string): Market | undefined {
  const pair = text.match(/\b([a-z0-9]{1,15})[/-](usdt|usdc|usd|btc|eth|eur|fdusd)\b/) ??
    text.match(/\b([a-z0-9]{2,12}?)(usdt|usdc|fdusd)\b/)
  if (pair && !/^(?:long|short|buy|sell)$/.test(pair[1])) {
    return { phrase: pair[0], symbol: `${pair[1]}/${pair[2]}`.toUpperCase(), assetClass: /^(eur|gbp|jpy|cad|aud|chf|nzd)\//i.test(pair[0]) ? 'FOREX' : 'CRYPTO' }
  }
  const equity = text.match(new RegExp(`\\b(${Object.keys(equities).join('|')})\\b`))
  if (equity) return { phrase: equity[0], symbol: equities[equity[1]], assetClass: 'EQUITY' }
  for (const crypto of text.matchAll(new RegExp(`\\b(${Object.keys(assets).join('|')}|${cryptoTickers})\\b`, 'g'))) {
    if (wordTickers.has(crypto[1])) {
      const before = text.slice(0, crypto.index)
      const after = text.slice(crypto.index + crypto[0].length)
      if (!/(?:^|\b(?:buy|sell|long|short|on|for|to|trade|trading|pair|market|use|a|and|or|,)\s+)$/.test(before) || /^\s+(?:the|to|a|\d+ (?:ema|sma))\b/.test(after)) continue
    }
    return { phrase: crypto[0], symbol: `${assets[crypto[1]] ?? crypto[1].toUpperCase()}/USDT`, assetClass: 'CRYPTO' }
  }
}

export function getMarkets(text: string): Market[] {
  const markets: Market[] = []
  for (let market = getInstrument(text); market && markets.length < 6; market = getInstrument(text)) {
    if (!markets.some(other => other.symbol === market!.symbol)) markets.push(market)
    text = text.replace(market.phrase, '¤')
  }
  return markets
}

/** Marks where a setting was read, so the words around it can be joined or dropped cleanly. */
const gap = ' ¦ '
const number = `(${numberPattern})`
const atrValue = String.raw`(\d+(?:\.\d+)?)\s*(?:x|times|\*)?\s*(?:the\s+)?(?:(\d+)[- ]?(?:period|bar)\s+)?atr(?:\s*\(\s*(\d+)\s*\))?|atr(?:\s*\(\s*(\d+)\s*\))?\s*(?:x|times|\*|of)\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*r\b|${number}\s*%(?:\s+(?:per trade|of (?:my |the )?(?:account|equity|capital|balance)(?: per trade)?|on each trade))?`
const names = {
  trailing: String.raw`trailing[ -]stop(?:[ -]loss)?|(?:let it )?trail(?:ing|s)?(?: (?:the|my|a|it))?(?: stop(?:[ -]loss)?)?(?: (?:by|at|with))?`,
  stop: String.raw`(?:initial |hard |fixed |protective )?stop(?:[ -]loss)?|sl|max(?:imum)? loss(?: per trade)?`,
  target: String.raw`(?:take|book|lock(?: in)?)[ -]?profits?|tp|(?:profit |price )?targets?`,
  risk: String.raw`risk(?:ing|s)?(?: per trade| only| about| up to)*`,
  daily: String.raw`(?:max(?:imum)? )?daily (?:drawdown|loss)(?: limit)?`,
  portfolio: String.raw`max(?:imum)? portfolio loss|(?:max(?:imum)? )?(?:total |overall |account )?drawdown(?: limit)?`,
}
type SettingName = keyof typeof names
const settingNames = Object.entries(names).map(([name, source]) => `(?<${name}NAME>${source})`).join('|')
const joiner = String.raw`(?:\s*(?:=|:)\s*|\s+(?:(?:of|at|to|is|be|by|around|about|a|an|set|placed|using|just|under)\s+)*)`
const namedFirst = new RegExp(String.raw`(?<![\w-])(?:atr[- ](?:based )?)?(?:${settingNames.replaceAll('NAME', 'A')})${joiner}(?:${atrValue})(?![\w%])(?:\s+(?:away|below|above|from|under|over)(?: (?:from )?(?:the |my )?(?:entry|fill)(?: price)?)?)?(?:\s+max(?:imum)?)?`)
const valueFirst = new RegExp(String.raw`(?<![\d.\w])(?:${atrValue})\s+(?:atr[- ])?(?:${settingNames.replaceAll('NAME', 'B')})(?![\w])(?:\s+per trade)?`)

export interface Settings {
  /** The request with every recognized setting replaced by a marker. */
  text: string
  risk: RiskParameters
  action: Partial<Action>
  filter?: NonNullable<StrategyDSL['filters']>[number]
  notes: string[]
  removed: Set<SettingName | 'breakEven' | 'leverage' | 'filter'>
  chandelier?: { period: number; multiplier: number }
  cooldown?: number
  maxHold?: string
  error?: string
  breakEvenMultiple?: number
  /** The nearest request that can be built exactly, offered with the error. */
  alternative?: string
}

const parseShare = (value: string) => value === 'half' || value === 'other half' ? 50 : /quarter/.test(value) ? 25 : /third/.test(value) ? 33.33 : /rest|remain/.test(value) ? -1 : parseNumber(value.replace('%', ''))

type Tiers = NonNullable<RiskParameters['takeProfitLadder']>

function readBreakEven(settings: Settings, tiers: Tiers) {
  const { risk } = settings
  // "After the first target move the stop to entry" is the same instruction with its halves swapped.
  settings.text = settings.text.replace(/\b(?:after|once|when) (?:the )?((?:first|1st|second|2nd|tp ?1|tp ?2)(?: (?:target|tp|tier|profit target))?|\+?\d+(?:\.\d+)?\s*(?:%(?: profit| gain)?|r\b))(?: (?:is )?(?:hit|reached|filled|taken|done))?,?\s*((?:move|shift|bring|set|put) (?:the |my )?(?:stop(?:[ -]loss)?|sl) to (?:break[ -]?even|entry|be|my entry|the entry))\b/, '$2 after $1')
    .replace(/\b(stop(?:[ -]loss)?|sl) to (?:my|the) entry\b/, '$1 to entry')
  take(settings, /\b(?:(?:and|then) )*(?:move|moving|shift|bring|set|put)\s+(?:the\s+|my\s+)?(?:stop(?:[ -]loss)?|sl)\s+to\s+(?:break[ -]?even|entry|be)\s+(?:after|once|when|at)\s+(?:price (?:hits|reaches) |it hits |up |\+)?(\d+(?:\.\d+)?)\s*r\b/, match => { settings.breakEvenMultiple = Number(match[1]) })
  if (settings.breakEvenMultiple !== undefined) return
  const move = settings.text.match(new RegExp(String.raw`\b(?:move|moving|shift|bring|set)\s+(?:the\s+|my\s+)?(?:stop(?:[ -]loss)?|sl)\s+to\s+(?:break[ -]?even|entry|be)\b(?:\s+(?:after|once|when|at)\s+(?:the\s+)?(?:(first|1st|tp ?1|second|2nd|tp ?2)(?:\s+(?:target|tp|tier|profit target|one))?(?:\s+(?:is\s+)?(?:hit|reached|fills?|filled))?|(?:up\s+|in\s+)?\+?${number}\s*%(?:\s+(?:profit|gain))?)|\s+(?:at\s+)?${number}\s*%)?|\bbreak[ -]?even (?:stop )?(?:at|after) ${number}\s*%(?:\s+(?:profit|gain))?`))
  if (move) {
    const trigger = move[2] ?? move[3] ?? move[4]
    if (trigger) risk.breakEvenTriggerPct = parseNumber(trigger)
    else if (tiers.length) {
      const index = /second|2/.test(move[1] ?? '') ? 1 : 0
      if (!tiers[index]) settings.error = 'Which profit target should move the stop to break even?'
      else tiers[index].moveToBreakEven = true
    } else settings.error = 'At what profit percentage should the stop move to break even?'
    settings.text = settings.text.replace(move[0], gap)
  }
}

function readLadder(settings: Settings) {
  const { risk } = settings
  const breakEven = String.raw`(?:\s*,?\s*(?:and\s+|then\s+)*(?:move|moving|shift|bring)\s+(?:the\s+|my\s+)?(?:stop(?:[ -]loss)?|sl)\s+to\s+(?:break[ -]?even|entry|be))`
  const original = new RegExp(String.raw`\btake (?:profit\s+${number}\s*%\s+on\s+${number}\s*%|${number}\s*%\s+off\s+at\s+${number}\s*%\s+(?:profit|gain))(?:\s+of (?:the |initial |original )?position)?(${breakEven})?(\s+and\s+trail\s+(?:the\s+)?(?:rest|runner|remainder)\s+(?:by|at|with)\s+(?:a\s+)?${number}\s*%)?`, 'g')
  const tiers = [...settings.text.matchAll(original)].map(match => ({
    targetPercentage: parseNumber(match[1] ?? match[4]),
    allocationPercentage: parseNumber(match[2] ?? match[3]),
    moveToBreakEven: match[5] ? true : undefined,
    trailingStopPct: match[7] ? parseNumber(match[7]) : undefined,
  }))
  settings.text = settings.text.replace(original, gap)

  const share = String.raw`(half|other half|(?:a |one )?(?:third|quarter)|rest|remainder|remaining(?: half)?|${numberPattern}\s*%)`
  const item = String.raw`(?:the |my )?${share}(?: of (?:the |my )?position| off)? (?:at|on|when up) \+?${number}\s*%(?: profit| gain)?`
  const lead = String.raw`\b(?:scale out|scaling out|take partials?(?: profits?)?|partial(?: take)?[- ]profits?|take profits?|tp|sell|close|exit|book|take)(?: of)?(?: with)?:?\s+`
  const sequence = settings.text.match(new RegExp(`${lead}${item.replaceAll('(', '(?:').replaceAll('(?:?:', '(?:')}(?:\\s*(?:,|and|then|, and|\\+)\\s*(?:sell |close |take |exit )?${item.replaceAll('(', '(?:').replaceAll('(?:?:', '(?:')})*`))
  if (sequence && !tiers.length) {
    let left = 100
    for (const match of sequence[0].matchAll(new RegExp(item, 'g'))) {
      const share = parseShare(match[1].replace(/^(?:a|one) /, ''))
      const allocation = share < 0 ? left : share
      left = +(left - allocation).toFixed(2)
      tiers.push({ targetPercentage: parseNumber(match[2]), allocationPercentage: allocation, moveToBreakEven: undefined, trailingStopPct: undefined })
    }
    settings.text = settings.text.replace(sequence[0], gap)
  }
  const even = settings.text.match(new RegExp(String.raw`\b(?:scale out|scaling out|take partials?(?: profits?)?|partial(?: take)?[- ]profits?|take profits?|tp|(?:profit )?targets?)(?: (?:at|of|in \w+ (?:parts|steps|tiers)(?: at)?))?:?\s+(${numberPattern}\s*%?(?:\s*(?:,\s*and|,|and|/)\s*|\s+)${numberPattern}\s*%(?:(?:\s*(?:,\s*and|,|and|/)\s*|\s+)${numberPattern}\s*%)*)(?!\s*(?:trail|stop|sl\b|risk|position|leverage|of\b|max|daily|\d))`))
  if (even && !tiers.length) {
    const targets = [...even[1].matchAll(new RegExp(numberPattern, 'g'))].map(match => parseNumber(match[0]))
    const allocation = Math.floor(10_000 / targets.length) / 100
    targets.forEach((targetPercentage, index) => tiers.push({
      targetPercentage, allocationPercentage: index === targets.length - 1 ? +(100 - allocation * index).toFixed(2) : allocation,
      moveToBreakEven: undefined, trailingStopPct: undefined,
    }))
    settings.notes.push(`Equal position shares at the ${targets.length} profit targets`)
    settings.text = settings.text.replace(even[0], gap)
  }
  tiers.sort((a, b) => a.targetPercentage - b.targetPercentage)

  readBreakEven(settings, tiers)
  const runner = settings.text.match(new RegExp(String.raw`\btrail(?:ing)?\s+(?:the\s+)?(?:rest|runner|remainder|remaining(?: position)?)\s+(?:by|at|with)\s+(?:a\s+)?${number}\s*%`))
  if (runner && tiers.length) {
    tiers.at(-1)!.trailingStopPct = parseNumber(runner[1])
    settings.text = settings.text.replace(runner[0], gap)
  }
  if (tiers.length && settings.text.match(/\btrail(?:ing)?\s+(?:the\s+)?(?:rest|runner|remainder)\b(?!\s+(?:by|at|with))/)) {
    settings.error ??= 'By what percentage should the rest of the position trail?'
  }
  if (tiers.length) risk.takeProfitLadder = tiers
}

interface Rung { share: number; multiple: number }

/** Reads partial exits given as multiples of the stop distance, such as "half at 2R". */
function readMultipleLadder(settings: Settings): { rungs: Rung[]; trail?: string; phrase: string } | undefined {
  const share = String.raw`(?:the |my )?(half|other half|1/2|1/3|1/4|(?:a |one )?(?:third|quarter)|rest|remainder|remaining(?: half)?|${numberPattern}\s*%)(?: of (?:the |my |it)?(?:position)?| off| out)*`
  const item = String.raw`${share} (?:at|on|when (?:up|it hits)) \+?(\d+(?:\.\d+)?)\s*r\b`
  const plain = item.replace(/\((?!\?)/g, '(?:')
  const lead = String.raw`\b(?:(?:and |then )?(?:scale out|take partials?(?: profits?)?|take profits?|tp|sell|close|exit|book|take|cover|bank))(?: profits?)?(?: of| on)?:?\s+`
  const trail = String.raw`(?:\s*(?:,|and|then|,\s*and|,\s*then)*\s*(?:let (?:the |it )?(?:rest|remainder|runner) (?:run|ride)(?: with| on)?(?: an?)? (${numberPattern}\s*%|\d+(?:\.\d+)?\s*x?\s*atr) trail(?:ing stop)?|trail(?:ing)?(?: stop)?(?: on)? (?:the |my )?(?:rest|runner|remainder|remaining(?: half| position)?|other half|stop)(?:\s+(?:by|at|with)\s+(?:a\s+)?(${numberPattern}\s*%|\d+(?:\.\d+)?\s*x?\s*atr))?))?`
  const match = settings.text.match(new RegExp(`${lead}(${plain}(?:\\s*(?:,\\s*and|,|and|then|\\+)\\s*(?:sell |close |take |exit |cover )?${plain})*)(${trail})`))
  if (!match) return
  let left = 100
  const rungs = [...match[1].matchAll(new RegExp(item, 'g'))].map(found => {
    const amount = parseShare(found[1].replace(/^(?:a|one) /, '').replace('1/2', 'half').replace('1/3', 'third').replace('1/4', 'quarter'))
    const taken = amount < 0 ? left : amount
    left = +(left - taken).toFixed(2)
    return { share: taken, multiple: Number(found[2]) }
  })
  settings.text = settings.text.replace(match[0], gap)
  return { rungs, trail: match[2]?.trim() ? match[3] ?? match[4] ?? 'unstated' : undefined, phrase: match[0].trim() }
}

/** Ladder targets are percentages, so multiples of the stop are exact only with a percentage stop. */
function applyMultipleLadder(settings: Settings, { rungs, trail, phrase }: NonNullable<ReturnType<typeof readMultipleLadder>>, input: string) {
  const { risk, notes } = settings
  const stop = risk.stopLossPercentage
  const percentTrail = trail && /%/.test(trail) ? parseNumber(trail.replace('%', '').trim()) : undefined
  if (stop === undefined || (trail && /atr/.test(trail))) {
    const assumed = stop ?? 2
    const steps = rungs.map(rung => `${rung.share}% at ${+(rung.multiple * assumed).toFixed(4)}%`).join(' and ')
    const runner = trail ? ` and trail the rest by ${percentTrail ?? assumed}%` : ''
    settings.error ??= `Partial exits use fixed percentages, so “${phrase}” is exact only with a percentage stop${trail && /atr/.test(trail) ? ' and a percentage trail' : ''}. The nearest version uses a ${assumed}% stop, takes ${steps}${trail ? ` and trails the rest by ${percentTrail ?? assumed}%` : ''}. Reply “yes” to build it, or give your own stop percentage.`
    let nearest = input.replace(phrase, `take profit ${steps}${runner}`)
    if (stop === undefined) {
      nearest = nearest.replace(/\b(?:with |use |using )?(?:an? )?(?:(?:stop(?: loss)?|sl)(?: of| at| is)? )?\d+(?:\.\d+)?\s*x?\s*atr(?: stop(?: loss)?)?\b|\batr stop\b/, ' ')
      nearest = `${nearest.replace(/[\s,.]+$/, '')}, stop loss ${assumed}%`
    }
    settings.alternative = nearest
    return
  }
  const tiers = rungs.map((rung): NonNullable<RiskParameters['takeProfitLadder']>[number] => ({ targetPercentage: +(rung.multiple * stop).toFixed(4), allocationPercentage: rung.share, moveToBreakEven: undefined, trailingStopPct: undefined }))
    .sort((a, b) => a.targetPercentage - b.targetPercentage)
  notes.push(`With a ${stop}% stop, ${rungs.map(rung => `${rung.multiple}R is ${+(rung.multiple * stop).toFixed(4)}%`).join(' and ')}`)
  if (trail) {
    tiers.at(-1)!.trailingStopPct = percentTrail ?? stop
    if (percentTrail === undefined) notes.push(`The rest trails by ${stop}%, the stop distance, because no trail was given`)
  }
  readBreakEven(settings, tiers)
  risk.takeProfitLadder = tiers
}

function readNamedLimits(settings: Settings) {
  const { risk, notes } = settings
  const seen = new Map<string, number>()
  const set = (key: keyof RiskParameters, value: number, name: string) => {
    const existing = seen.get(name)
    if (existing !== undefined && existing !== value) settings.error ??= `Which single ${name} should this strategy use?`
    seen.set(name, value);
    (risk as Record<string, unknown>)[key] = value
  }
  for (let count = 0; count < 20; count++) {
    const first = settings.text.match(namedFirst)
    const second = settings.text.match(valueFirst)
    const match = first && (!second || first.index! <= second.index!) ? first : second
    if (!match) break
    const offset = match === first ? 'A' : 'B'
    const name = (Object.keys(names) as SettingName[]).find(key => match.groups?.[key + offset])!
    // Capture order differs between the two forms because the value precedes the name in one of them.
    const values = match === first ? match.slice(-7) : match.slice(1, 8)
    const [multiple, periodA, periodB, periodC, multipleB, rMultiple, percent] = values
    const atr = multiple ?? multipleB
    const labels = { trailing: 'trailing stop', stop: 'stop loss', target: 'take profit', risk: 'risk per trade', daily: 'daily drawdown limit', portfolio: 'portfolio loss limit' }
    if (atr) {
      const key = { trailing: 'trailingStopAtrMultiple', stop: 'stopLossAtrMultiple', target: 'takeProfitAtrMultiple' }[name as string] as keyof RiskParameters | undefined
      if (!key) { settings.error ??= `Give the ${labels[name]} as a percentage.`; break }
      set(key, Number(atr), labels[name])
      const period = periodA ?? periodB ?? periodC
      if (period) risk.atrPeriod = Number(period)
    } else if (rMultiple) {
      if (name !== 'target') { settings.error ??= `Give the ${labels[name]} as a percentage or ATR multiple.`; break }
      set('takeProfitRMultiple', Number(rMultiple), labels[name])
    } else {
      const key = { trailing: 'trailingStopPercentage', stop: 'stopLossPercentage', target: 'takeProfitPercentage', risk: 'riskPerTradePct', daily: 'maxDailyDrawdownPct', portfolio: 'maxPortfolioLossPct' }[name] as keyof RiskParameters
      if (name === 'portfolio' && /drawdown/.test(match[0])) notes.push('The drawdown limit is measured as a loss from the starting balance')
      set(key, parseNumber(percent), labels[name])
    }
    settings.text = settings.text.slice(0, match.index) + gap + settings.text.slice(match.index! + match[0].length)
  }
}

function take(settings: Settings, pattern: RegExp, apply: (match: RegExpMatchArray) => void) {
  const match = settings.text.match(pattern)
  if (!match) return
  apply(match)
  // "Buy 50% of my balance" states the size and the side, so the side stays in the text.
  const verb = match[0].match(/^(?:buy|sell|short)\b/)?.[0]
  // In "exit at 5% profit or when RSI is above 70", what follows "or" is still about the exit.
  const rest = settings.text.slice(match.index! + match[0].length)
  const also = /^(?:sell|exit|close|get out|cut)\b/.test(match[0]) && rest.match(/^\s*,?\s*or\s+(?!-?\d+(?:\.\d+)?\s*%)(?:(?:when|if|once)\s+)?/)
  if (also) {
    settings.text = `${settings.text.slice(0, match.index)}${gap}. exit ${/^(?:after|at|on)\b/.test(rest.slice(also[0].length)) ? '' : 'when '}${rest.slice(also[0].length)}`
    return
  }
  settings.text = settings.text.replace(match[0], () => verb && /^(?:buy|sell|short)\S*\s*[$\d]/.test(match[0]) ? `${verb} ` : gap)
}

function readFilters(settings: Settings) {
  const filter: NonNullable<Settings['filter']> = {}
  const sessionNames = { london: 'LONDON', european: 'LONDON', 'new york': 'NEW_YORK', ny: 'NEW_YORK', us: 'NEW_YORK', american: 'NEW_YORK', tokyo: 'TOKYO', asian: 'TOKYO', asia: 'TOKYO', sydney: 'SYDNEY' } as const
  const names = Object.keys(sessionNames).join('|')
  const overlap = '(?:london and new york|new york and london|london[ /-]new york|london[ /]ny) overlap'
  take(settings, new RegExp(String.raw`\b(?:(?:and\s+|but\s+)?(?:only )?(?:trade |trades |trading |enter |active |run )?(?:only )?(?:during|in|within) (?:the )?|(?:trade |trading )?only (?:trade |trades )?(?:the )?|(?:trade|trades|trading) (?:the )?)(?:(${overlap})|(${names})(?:(?: and | or |/| & )(${names}))?)(?: (?:trading )?(?:sessions?|hours|open))?(?: only)?\b|\b(${names}) (?:trading )?(?:sessions?|hours)(?: only)?\b`), match => {
    filter.sessions = match[1] ? ['OVERLAP'] : [match[2] ?? match[4], match[3]].filter(Boolean).map(name => sessionNames[name as keyof typeof sessionNames])
  })
  take(settings, /\b(?:only )?(?:trade |trades |trading |run |active )?(?:only )?(?:on |during )?(?:the )?(?:weekdays|working days|business days|week days)(?: only)?\b|\b(?:do not|never|not) trade (?:on |during )?(?:the )?weekends?\b|\bno weekend(?: trading| trades)?\b|\b(?:skip|avoid|no|not on|except) (?:trading (?:on )?)?(?:saturdays?|sat) (?:and|or|&) (?:sundays?|sun)\b|\b(?:only )?(?:trade |trades |trading |run )?(?:only )?(?:from |on )?mon(?:day)?(?: to | through | thru | ?- ?)fri(?:day)?(?: only)?\b|\b(?:no|avoid|skip|not on|except on|excluding)(?: trading on| trades on)?(?: the)? weekends?\b/, () => { filter.daysOfWeek = [1, 2, 3, 4, 5] })
  const range = new RegExp(String.raw`(?:^|(?<=[.;\n¦])\s*)\brequire atr(?:\(14\))? between ${number}\s*% and ${number}\s*%(?: of (?:the )?close)?(?:\s+and\s+volume (?:to be )?at least (twice|${number}\s*x) (?:its |the )?(?:preceding|prior|previous) 20[- ](?:bar|candle) (?:average|mean)(?: volume)?\b)?`)
  take(settings, range, match => {
    filter.minVolatilityATR = parseNumber(match[1])
    filter.maxVolatilityATR = parseNumber(match[2])
    if (match[3]) filter.volumeFilterMinSMA = match[3] === 'twice' ? 2 : parseNumber(match[4])
  })
  if (Object.keys(filter).length) settings.filter = filter
}

function readSizing(settings: Settings) {
  const { action, risk } = settings
  take(settings, /\b(?:no|without|zero)(?: any)? leverage\b|\bspot only\b|\bunleveraged\b/, () => { risk.leverage = 1; settings.removed.add('leverage') })
  take(settings, new RegExp(String.raw`\b(?:(?:with |using |use |at )?(?:a )?leverage(?: of| to| at| is)?\s*${number}\s*x?\b|${number}\s*x\s*(?:leverage|lev)\b)`), match => { risk.leverage = parseNumber(match[1] ?? match[2]) })
  take(settings, new RegExp(String.raw`(?<=\b(?:long|short|buy)\s+(?:\w+\s+)?)${number}\s*x\b(?!\s*(?:the |average|volume|atr))|\b${number}\s*x\s+(?=long\b|short\b)`), match => { risk.leverage = parseNumber(match[1] ?? match[2]) })
  const account = String.raw`(?:account|balance|capital|portfolio|equity|funds|wallet|money)`
  const verbs = String.raw`(?:use|using|allocate|invest(?:ing)?|(?:position size|size|allocation|sizing)(?: to| at| is| of)?|deploy|buy|buying|short|sell|with|for|put)`
  const percentage = new RegExp(String.raw`\b${verbs}\s*${number}\s*%(?:\s+of\s+(?:my |the )?${account}|\s+(?:position size|size|allocation|sizing|per trade))?|(?<![\d.])${number}\s*%\s+(?:of\s+(?:my |the )?${account}|position size|position|size|allocation|sizing|per trade)`)
  const matchPercentage = settings.text.match(percentage)
  if (matchPercentage && !/\b(?:with|for|short|sell|buy)\s*\d[\d.,]*\s*%$/.test(matchPercentage[0]) || matchPercentage && /^(?:buy|sell|short)/.test(matchPercentage[0])) {
    take(settings, percentage, match => { action.quantityType = 'PERCENT_OF_ACCOUNT'; action.quantityValue = parseNumber(match[1] ?? match[2]) })
  }
  take(settings, new RegExp(String.raw`\b(?:cap (?:the )?(?:position|trade)|max(?:imum)? position(?: size)?)\s*(?:at|of|to|=|:)?\s*\$${number}`), match => { risk.maxPositionSizeUSD = parseNumber(match[1]) })
  take(settings, new RegExp(String.raw`\b(?:${verbs}(?: a)?|worth)\s*\$${number}(?:\s+(?:worth|position size|per trade|per position|size|position|each time|each trade|of))*|\$${number}\s+(?:fixed\s+)?(?:position size|per position|per trade|position notional|size|position|worth)(?:\s+of)?`), match => {
    if (action.quantityType) settings.error ??= 'Should the position size be a dollar amount or a percentage?'
    action.quantityType = 'FIXED_USD'
    action.quantityValue = parseNumber(match[1] ?? match[2])
  })
}

export function extractSettings(input: string): Settings {
  const settings: Settings = { text: input, risk: {}, action: {}, notes: [], removed: new Set() }
  const { risk, notes } = settings
  settings.text = settings.text.replace(/\batr (trailing )?stop(?: loss)?(?: of| at)? (\d+(?:\.\d+)?)(?!\s*(?:%|x|\d))/g, (_match, trailing: string | undefined, multiple: string) => `${trailing ?? ''}stop ${multiple} atr`)
  const lowOrHigh = String.raw`(?:(?:the |a |its |my )?(?:(?:lowest|highest) (?:low|high|point|price|wick)|(?:recent|previous|prior|last|nearest|swing|latest|local|signal|entry|trigger)(?:[ -](?:swing|candle'?s?|bar'?s?|\d+ (?:candle|bar)s?'?))*[ -]?(?:low|high|lows|highs|wick)?|(?:low|high|wick|bottom|top) of (?:the )?[^,.;]*?|swing (?:low|high)|support|resistance|structure|(?:\d+ )(?:ema|sma)|(?:ema|sma) \d+|(?:lower|upper) (?:band|bollinger[^,.;]*)))`
  const structure = settings.text.match(new RegExp(String.raw`\b(?:with |and |put |set |place )*(?:a |the |my )?(?:stop(?:[ -]loss)?|sl)(?: is| goes| sits| placed| set)? (?:just |right |slightly )?(?:at|below|under|above|beyond|behind|past|on) (?:just )?${lowOrHigh}(?: (?:of|in|from|over) (?:the )?(?:last |past |previous )?\d+ (?:candles?|bars?|days?))?`))
  if (structure) {
    settings.error = `A stop at a chart level (“${structure[0].trim()}”) is not supported. Stops here are a set distance from the entry, as a percentage or in ATR, which also adapts to volatility. The nearest version uses a 2 ATR stop. Reply “yes” to build it, or give another distance.`
    settings.alternative = input.replace(structure[0], ' stop loss 2 atr')
    return settings
  }
  settings.text = settings.text.replace(/\b(?:tp|take profit|target)\s*(?:of|at|is|=|:)?\s*(1\s*:\s*\d+(?:\.\d+)?)(?!\s*(?:rr|r:r|risk|reward))/g, 'rr $1')
  readFilters(settings)
  const removable = '(?:trailing stop(?: loss)?|stop(?: loss)?|sl|take profits?|tp|(?:profit )?targets?)'
  settings.text = settings.text.replace(new RegExp(`\\b(no|without|remove|disable|drop|delete) ((?:the |my |a |any )?${removable}) (?:and|or) (?:the |my |a |no |any )?(${removable})\\b`, 'g'), '$1 $2 $1 $3')
  for (let count = 0; count < 4; count++) take(settings, /\b(?:no|without|remove|disable|drop|delete|skip)(?: (?:any|a|an|the|my))? (trailing stop(?: loss)?|stop(?: loss)?|sl|take profits?|tp|(?:profit )?targets?|break[ -]?even(?: stop)?|daily (?:drawdown|loss)(?: limit)?|risk per trade)\b/, match => {
    const name = match[1]
    settings.removed.add(/^trail/.test(name) ? 'trailing' : /^(?:stop|sl)/.test(name) ? 'stop' : /^break/.test(name) ? 'breakEven' : /^daily/.test(name) ? 'daily' : /^risk/.test(name) ? 'risk' : 'target')
  })
  const count = '(\\d+|two|three|four|five)'
  const streak = `(?:(?:consecutive |straight |back[- ]to[- ]back )(?:losses|losing trades|losers)|(?:losses|losing trades|losers|losses back to back) (?:in a row|straight|back[- ]to[- ]back|consecutively))`
  take(settings, new RegExp(`\\b(?:(?:with |and |a )?(?:max(?:imum)?(?: of)?|no (?:more than|above)|at most|limit(?: of| to)?|up to) ${count} ${streak}(?:,? (?:and )?(?:then|after that) (?:stop|pause|halt|quit)(?: trading| for (?:the|a) day)?)?|(?:stop|pause|halt|quit|take a break|cease)(?: trading| the bot| entries| for the day)*(?: after| when| if| once)(?: (?:it|i|we|the bot) (?:has|have|hits?|takes?))? ${count} ${streak}|(?:after|if|once) ${count} ${streak}(?: then)?,? (?:stop|pause|halt|quit)(?: trading| the bot)?|${count} ${streak} (?:max(?:imum)?|limit|at most))\\b`), match => {
    const value = match[1] ?? match[2] ?? match[3] ?? match[4]
    risk.maxConsecutiveLosses = { two: 2, three: 3, four: 4, five: 5 }[value] ?? Number(value)
  })
  take(settings, /\b(?:max(?:imum)? consecutive losses\s*(?:(?:of|at|to|is)\b\s*|[=:]\s*)?(\d+)|(?:pause|stop|halt)\s+(?:trading\s+)?after\s+(\d+|two|three|four|five)\s+(?:(?:consecutive|straight)\s+(?:losses|losing trades)|(?:losses|losing trades) in a row))\b/, match => {
    risk.maxConsecutiveLosses = { two: 2, three: 3, four: 4, five: 5 }[match[2]] ?? Number(match[1] ?? match[2])
  })
  const rungs = readMultipleLadder(settings)
  if (!rungs) readLadder(settings)
  take(settings, new RegExp(String.raw`\b(?:risk[ -/:]*(?:to[ -])?reward|reward[ -/:]*(?:to[ -])?risk|r\s?[:/]?\s?r)(?: ratio)?\s*(?:of|is|=|:|at)?\s*(?:(\d+(?:\.\d+)?)\s*(?::|to)\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?))(?![\d%])|(?<![\d.])(\d+(?:\.\d+)?)\s*(?::|to)\s*(\d+(?:\.\d+)?)\s*(?:risk[ -/:]*(?:to[ -])?reward|reward[ -/:]*(?:to[ -])?risk|r\s?[:/]?\s?r)(?: ratio)?\b`), match => {
    const [a, b] = [Number(match[1] ?? match[4] ?? 1), Number(match[2] ?? match[5] ?? match[3])]
    if (a !== 1 && b !== 1) settings.error ??= 'Write the reward-to-risk ratio with one side equal to 1, such as 1:3.'
    risk.takeProfitRMultiple = a === 1 ? b : a
    notes.push(`The target is ${risk.takeProfitRMultiple} times the stop distance`)
  })
  take(settings, new RegExp(String.raw`\b(?:sell|exit|close|get out|cash out)(?: it| the position)?\s+(?:at|after|on|with|when (?:it'?s |i'?m |we'?re )?(?:up|in))\s+(?:a\s+)?\+?${number}\s*%(?:\s+(?:in\s+)?(?:profits?|gains?|up))(?!\w)|\b(?:sell|exit|close)(?: it)? when (?:it'?s |i'?m |we'?re )?up ${number}\s*%`), match => { risk.takeProfitPercentage = parseNumber(match[1] ?? match[2]) })
  // "Sell when it recovers 5%" measures from the entry, while "rises 5% in a day" is a price rule.
  take(settings, new RegExp(String.raw`(?<!\bshort\b.*)\b(?:sell|exit|close)(?: it)? (?:when|if|once|after) (?:it|price) (recovers?|rises?|gains?|climbs?|bounces?|rall(?:y|ies)|goes up|drops?|falls?|loses?|goes down)(?: by)? ${number}\s*%(?! ?(?:in|over|within|from|above|below))`), match => {
    if (/^(?:dr|fa|lo|goes d)/.test(match[1])) risk.stopLossPercentage = parseNumber(match[2])
    else risk.takeProfitPercentage = parseNumber(match[2])
  })
  if (risk.takeProfitPercentage === undefined) {
    take(settings, new RegExp(String.raw`(?<=\b(?:exit|close|sell)\b[^.;]*)\s+or\s+(?:at\s+|with\s+)?(?:a\s+)?(?:\+${number}\s*%(?:\s+(?:profit|gain)\b)?|${number}\s*%\s+(?:profit|gain)\b)`), match => { risk.takeProfitPercentage = parseNumber(match[1] ?? match[2]) })
  }
  if (risk.stopLossPercentage === undefined) {
    take(settings, new RegExp(String.raw`(?<=\b(?:exit|close|sell)\b[^.;]*)\s+or\s+(?:at\s+|on\s+)?(?:a\s+)?(?:(?:loss|stop)(?: of)?\s+${number}\s*%|-?${number}\s*%\s+loss|-${number}\s*%)`), match => { risk.stopLossPercentage = parseNumber(match[1] ?? match[2] ?? match[3]) })
  }
  if (risk.takeProfitPercentage !== undefined) {
    take(settings, new RegExp(String.raw`¦\s*(?:or|and)\s+(?:at\s+)?(?:a\s+)?-?${number}\s*%\s+loss\b`), match => { risk.stopLossPercentage = parseNumber(match[1]) })
  }
  take(settings, new RegExp(String.raw`\b(?:sell|exit|close|get out|cut(?: (?:the )?loss(?:es)?)?)(?: it)?\s+(?:at|after|on|when (?:it'?s |i'?m |we'?re )?(?:down|losing)|if (?:it'?s |i'?m )?(?:down|losing))\s+(?:a\s+)?-?${number}\s*%(?:\s+(?:loss|down))?(?=\s*(?:[,.;¦]|and\b|$))`), match => { risk.stopLossPercentage = parseNumber(match[1]) })
  take(settings, new RegExp(String.raw`\b(?:(?:and |then )?(?:use |with |using )?(?:a |an |the )?)?(?:(?:trail(?:ing)?(?: stop| the stop| it)?(?: with| using| by)?|exit(?: with| using| on| via)?|stop(?: with| using)?)\s+(?:a |an |the )?)?chandelier(?: exit| stop| trailing stop)*(?:\s*\(\s*(\d+)\s*,\s*${number}\s*\))?`), match => {
    settings.chandelier = { period: Number(match[1] ?? 22), multiplier: Number(match[2] ?? 3) }
    if (!match[1]) notes.push('Chandelier exit of 3 ATR from the 22-candle extreme')
  })
  take(settings, /\b(?:wait|cool ?down(?: of| for)?)(?: at least)? (\d+(?:\.\d+)?) ?(minute|min|hour|hr|day)s?(?: (?:between|after) (?:each |every |a |the last )?(?:trades?|entries|exit))?\b/, match => {
    settings.cooldown = Number(match[1]) * { minute: 60, min: 60, hour: 3600, hr: 3600, day: 86400 }[match[2] as 'min']
  })
  take(settings, /\b(?:max(?:imum)? (?:hold(?:ing)?(?: time| period)?|time in trade)(?: of| is|:)?|hold(?: it| the position)?(?: for)?(?: at most| up to| no more than| no above| no longer than| max(?:imum)?)?|time (?:stop|exit)(?: of| after| at)?|timed exit after)\s+(\d+(?:\.\d+)? ?(?:minute|min|hour|hr|day|week|candle|bar)s?)(?: (?:max(?:imum)?|at most|tops|then (?:sell|exit|close)|and (?:then )?(?:sell|exit|close)))?\b/, match => { settings.maxHold = match[1] })
  readNamedLimits(settings)
  take(settings, /\b(?:atr[- ](?:based )?)(trailing stop(?: loss)?|stop(?: loss)?|sl|risk(?: management)?|stops)\b/, match => {
    const trailing = /^trail/.test(match[1])
    if (trailing && risk.trailingStopAtrMultiple === undefined && risk.trailingStopPercentage === undefined) {
      risk.trailingStopAtrMultiple = 3
      notes.push('ATR trailing stop of 3 ATR')
    } else if (!trailing && risk.stopLossAtrMultiple === undefined && risk.stopLossPercentage === undefined) {
      risk.stopLossAtrMultiple = 2
      notes.push('ATR stop of 2 ATR')
    }
  })
  take(settings, /\b(?:sl|stop loss)\s*(?:of|at|=|:|is|to)?\s*(\d{1,2}(?:\.\d+)?)(?!\s*(?:%|x\b|atr|r\b|:|[\d.,]*\d|candles?|bars?))/, match => {
    if (risk.stopLossPercentage === undefined && risk.stopLossAtrMultiple === undefined) risk.stopLossPercentage = Number(match[1])
    notes.push(`Stop loss ${match[1]} read as ${match[1]}%`)
  })
  take(settings, /\b(?:tp|take profit)\s*(?:of|at|=|:|is|to)?\s*(\d{1,2}(?:\.\d+)?)(?!\s*(?:%|x\b|atr|r\b|:|[\d.,]*\d|candles?|bars?))/, match => {
    if (risk.takeProfitPercentage === undefined && risk.takeProfitAtrMultiple === undefined) risk.takeProfitPercentage = Number(match[1])
    notes.push(`Take profit ${match[1]} read as ${match[1]}%`)
  })
  if (/\b(?:stop(?: loss)?|sl|take profit|tp|target)\s*(?:of|at|is|=|:|to)?\s*(?:\$\s*\d|\d{3,})/.test(settings.text)) {
    settings.error ??= 'Stops and targets use a distance from the entry, such as 2% or 2 ATR, instead of a fixed price. What distance should this one use?'
  }
  if (rungs) applyMultipleLadder(settings, rungs, input)
  if (settings.breakEvenMultiple !== undefined) {
    if (risk.stopLossPercentage === undefined) settings.error ??= `The break-even move uses a fixed percentage, so ${settings.breakEvenMultiple}R is exact only with a percentage stop. At what percentage of profit should the stop move to break even?`
    else {
      risk.breakEvenTriggerPct = +(settings.breakEvenMultiple * risk.stopLossPercentage).toFixed(4)
      notes.push(`With a ${risk.stopLossPercentage}% stop, ${settings.breakEvenMultiple}R is ${risk.breakEvenTriggerPct}%`)
    }
  }
  take(settings, new RegExp(String.raw`\b(?:(?:i(?:'ve| have)?|got)(?: only| just)?(?: have| got)?(?: only| just| about| around)?|(?:my|the|a) (?:budget|capital|account|balance|bankroll)(?: is| of|:)?|(?:with|on|using) (?:a |my )?(?:budget|capital|account|balance|bankroll) of|(?:budget|capital|bankroll)(?: is| of|:)?|starting with)\s*\$${number}(?:\s+(?:to (?:invest|trade|start|spend|use|play with)(?: with)?|in (?:my )?(?:account|capital)|budget|capital|account|balance))?`), match => {
    risk.maxPositionSizeUSD ??= parseNumber(match[1])
    notes.push(`No position is larger than $${match[1]}, the amount you have. Set the backtest or paper balance to the same amount to size risk from it`)
  })
  readSizing(settings)
  if (risk.takeProfitLadder && risk.takeProfitPercentage !== undefined) settings.error ??= 'Should the strategy use one take profit or the staged targets?'
  settings.text = settings.text.replace(/\((?:\s|¦|,|;|\band\b)*\)/g, ' ¦ ')
    .replace(/(?:[,.;\s]|\b(?:and|or|then|also|with|using|use|set|put|keep|plus|a|an|of|the|at|to|for|have|has|my)\b)*¦(?:\s*(?:¦|[,;]))*/g, match => /[.;]/.test(match.split('¦')[0]) ? '. ' : ' ¦ ')
    .replace(/(?:¦\s*)+(?=$|[.;])/g, ' ').replace(/(^|[.;]\s*)(?:¦\s*)+/g, '$1').replace(/¦\s*(?=(?:and|or|but|exit|close|sell|cover)\b)/g, ', ').replace(/¦\s*(?=(?:then|when|if)\b)/g, ' ')
    .replace(/¦/g, ', ').replace(/\s+/g, ' ').replace(/ ([,.;])/g, '$1').replace(/([.;,])(?:\s*[.;,])+/g, '$1').replace(/^[\s,.;]+/, '').trim()
  return settings
}

export const timeframeWord = new RegExp(timePattern)
export const unitTicker = cryptoTickers
export const equityNames = Object.keys(equities).join('|')
