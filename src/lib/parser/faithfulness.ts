import type { Condition, Indicator, StrategyDSL } from '@/lib/types/strategy'
import { normalizeRequest, timePattern } from './language'
import { openNote, toGroups } from './rules'
import { extractSettings, getMarkets } from './settings'

const families: Array<[string, RegExp, RegExp]> = [
  ['Stochastic RSI', /\bstoch(?:astic)? ?rsi\b/, /^STOCH_RSI/], ['Stochastic', /\bstoch(?:astic)?\b(?! ?rsi)/, /^STOCHASTIC/],
  ['RSI', /(?<!stoch |stochastic )\brsi\b/, /RSI/], ['MACD', /\bmacd\b/, /^MACD/], ['ADX', /\badx\b/, /^ADX$/], ['Supertrend', /\bsupertrend\b/, /^SUPERTREND$/],
  ['Bollinger Band', /\bbollinger\b/, /^BOLLINGER/], ['Keltner Channel', /\bkeltner\b/, /^KELTNER/], ['Donchian', /\bdonchian\b/, /^(?:DONCHIAN|HIGHEST|LOWEST)/],
  ['VWAP', /\bvwap\b/, /VWAP$/], ['Ichimoku', /\b(?:ichimoku|tenkan|kijun)\b/, /^ICHIMOKU/], ['EMA', /\bema\b/, /^EMA$/], ['SMA', /\bsma\b/, /^(?:SMA|VOLUME_SMA)$/],
  ['CCI', /\bcci\b/, /^CCI$/], ['MFI', /\bmfi\b/, /^MFI$/], ['CMF', /\bcmf\b/, /^CMF$/], ['OBV', /\bobv\b/, /^OBV$/], ['parabolic SAR', /\bpsar\b/, /^PSAR$/],
  ['engulfing candle', /\bengulfing\b/, /ENGULFING$/], ['divergence', /\bdivergence\b/, /^RSI_DIVERGENCE$/], ['Aroon', /\baroon\b/, /^AROON/], ['Williams %R', /\bwilliams\b/, /^WILLIAMS_R$/],
  ['choppiness', /\bchoppiness\b/, /^CHOPPINESS$/], ['z-score', /\bz-?score\b/, /^ZSCORE$/],
]

export const allConditions = (strategy: StrategyDSL): Condition[] => [
  ...strategy.entryConditions, ...(strategy.exitConditions ?? []), ...(strategy.oppositeSide?.entryConditions ?? []), ...(strategy.oppositeSide?.exitConditions ?? []),
]
const operands = (rules: Condition[]): Indicator[] => rules.flatMap(rule => typeof rule.right === 'object' ? [rule.left, rule.right] : [rule.left])

/** Names one stated requirement that a provider's draft lost or changed. */
export function lostRequirement(prompt: string, strategy: StrategyDSL): string | undefined {
  const text = normalizeRequest(prompt)
  const settings = extractSettings(text)
  const { riskParameters: risk, action } = strategy
  if (settings.error) return
  const markets = getMarkets(settings.text)
  if (markets.length === 1 && strategy.instruments[0]?.symbol !== markets[0].symbol) return `Trade ${markets[0].symbol}, as requested.`
  for (const [key, value] of Object.entries(settings.risk)) {
    if (key === 'leverage') { if ((action.leverage ?? risk.leverage ?? 1) !== value) return `Use ${value}x leverage, as requested.`; continue }
    if (key === 'riskPerTradePct' && action.quantityType === 'VOLATILITY_RISK_PCT' && action.quantityValue === value) continue
    if (key === 'takeProfitLadder') {
      const given = JSON.stringify(settings.risk.takeProfitLadder!.map(tier => tier.targetPercentage))
      if (JSON.stringify((risk.takeProfitLadder ?? []).map(tier => tier.targetPercentage)) !== given) return `Use take-profit targets at ${given} percent, as requested.`
      continue
    }
    if (risk[key as keyof typeof risk] !== value) return `Set ${key} to ${String(value)}, as requested, and leave out other forms of the same limit.`
  }
  if (settings.action.quantityType && (action.quantityType !== settings.action.quantityType || action.quantityValue !== settings.action.quantityValue)) {
    return `Size positions as ${settings.action.quantityType} ${settings.action.quantityValue}, as requested.`
  }
  const sessions = settings.filter?.sessions
  if (sessions && !strategy.filters?.some(filter => sessions.every(session => filter.sessions?.includes(session)))) return `Limit entries to the ${sessions.join(' and ')} session with a filter.`
  const both = /\b(?:longs? (?:and|&|or|\/) (?:go )?shorts?|both (?:sides|ways|directions)|vice[- ]versa)\b/.test(text)
  if (both && !strategy.oppositeSide) return 'Trade both directions with an oppositeSide block.'
  if (!both && !/\b(?:buy|long)\b/.test(text) && /\bshort\b(?! term)/.test(text) && action.type !== 'SELL') return 'Open short positions, as requested.'
  const types = operands(allConditions(strategy)).map(operand => operand.type)
  const missing = families.find(([, name, type]) => name.test(settings.text) && !types.some(candidate => type.test(candidate)))
  if (missing) return `Use the requested ${missing[0]} rule.`
  const frames = [...settings.text.matchAll(new RegExp(timePattern, 'g'))].map(match => match[0].replace(/^(\d+)[ -]?([mhdw]).*$/, '$1$2'))
  const used = new Set<string | undefined>([strategy.timeframe, ...operands(allConditions(strategy)).map(operand => operand.timeframe)])
  const frame = frames.find(name => /^\d+[mhdw]$/.test(name) && !used.has(name) && !new RegExp(`(?:after|in|within|every|for|last|past) (?:the )?(?:last )?${name.slice(0, -1)}`).test(settings.text))
  if (frame) return `Use the requested ${frame} timeframe.`
}

const linePrice = /^(?:[SEWH]MA|DEMA|TEMA|VWAP|SESSION_VWAP|SUPERTREND|BOLLINGER_(?:UPPER|LOWER|MIDDLE)|KELTNER|DONCHIAN|ICHIMOKU|HIGHEST|LOWEST|PSAR|PRICE)/
const usesType = (rules: Condition[], type: RegExp) => operands(rules).some(operand => type.test(operand.type))
/** A rule in which a candle's extreme meets a line, or an earlier candle is compared with it. */
const meetsLine = (rules: Condition[]) => rules.some(rule => typeof rule.right === 'object' && linePrice.test(rule.right.type) &&
  (rule.left.source === 'low' || rule.left.source === 'high' || !!rule.left.offset))
const comparesItself = (rules: Condition[]) => rules.some(rule => typeof rule.right === 'object' && rule.right.type === rule.left.type && (rule.right.offset ?? 0) !== (rule.left.offset ?? 0))

/** Wording that a draft can satisfy in only a few ways, so a draft without any of them has lost it. */
const concepts: Array<[RegExp, (rules: Condition[], strategy: StrategyDSL) => boolean]> = [
  [/\b(?:bounc\w+|rebound\w*|reject\w*|touch\w*|retest\w*|taps?|tags?|finds support|holds (?:the|as))\b[^,.;]*/, meetsLine],
  [/\bhammer\b/, rules => usesType(rules, /^HAMMER$/)], [/\bshooting star\b/, rules => usesType(rules, /^SHOOTING_STAR$/)], [/\binside (?:bar|candle)\b/, rules => usesType(rules, /^INSIDE_BAR$/)],
  [/\b(?:weaken\w*|fad(?:es?|ing)|improv\w*|strengthen\w*|accelerat\w*|slow(?:s|ing)|ris(?:es|ing)|fall(?:s|ing)|increas\w*|decreas\w*)\b/, rules => comparesItself(rules) || usesType(rules, /^(?:SLOPE|CHANGE_PCT)$/) || rules.some(rule => rule.comparator.startsWith('CROSSES_'))],
  [/\bvolume\b/, (rules, strategy) => usesType(rules, /^(?:VOLUME|OBV|MFI|CMF)/) || !!strategy.filters?.some(filter => filter.volumeFilterMinSMA !== undefined)],
  [/\b(?:squeez\w+|squeeze|coil\w*|consolidat\w*)\b/, rules => usesType(rules, /^(?:KELTNER|BOLLINGER|ATR|DONCHIAN|CHOPPINESS)/)],
  [/\b(?:uptrend|downtrend|trending)\b/, rules => usesType(rules, /^(?:[SEWH]MA|DEMA|TEMA|SUPERTREND|ADX|SLOPE|ICHIMOKU|PLUS_DI|AROON_UP|PSAR|DONCHIAN)/)],
  [/\b(?:golden|death) cross\b/, rules => rules.some(rule => rule.comparator.startsWith('CROSSES_') && typeof rule.right === 'object' && /MA$/.test(rule.right.type))],
  [/\bgreen candles?\b|\bred candles?\b|\bcloses? (?:green|red)\b/, rules => rules.some(rule => typeof rule.right === 'object' && [rule.left.source, rule.right.source].includes('open'))],
  [/\b(?:higher (?:highs?|lows?)|lower (?:highs?|lows?)|swept|sweeps?|wicks?)\b/, rules => operands(rules).some(operand => operand.source === 'high' || operand.source === 'low' || /^(?:DONCHIAN|HIGHEST|LOWEST)/.test(operand.type))],
  [/\b(?:support|resistance|swing (?:high|low))\b/, rules => usesType(rules, /^(?:DONCHIAN|HIGHEST|LOWEST|[SEWH]MA|BOLLINGER|KELTNER|PRICE)/) && operands(rules).some(operand => /^(?:DONCHIAN|HIGHEST|LOWEST)/.test(operand.type) || operand.source === 'high' || operand.source === 'low' || /MA$/.test(operand.type))],
  [/\b(?:fibonacci|fib|trend ?lines?|order blocks?|fvg|fair value gap|head and shoulders|double (?:top|bottom)|wedge|triangle|flag|elliott|liquidity)\b/, () => false],
]

/** Stated details that the draft shows no trace of: loose wording first, then plain numbers. */
export function unusedDetails(prompt: string, strategy: StrategyDSL): string[] {
  const text = extractSettings(normalizeRequest(prompt)).text
  const rules = allConditions(strategy)
  const lost = concepts.flatMap(([pattern, kept]) => {
    const match = text.match(pattern)
    return match && !kept(rules, strategy) ? [`“${match[0].trim()}”`] : []
  })
  return [...lost, ...unusedNumbers(prompt, strategy).map(String)]
}

/** Numbers from the request that appear nowhere in the draft, directly or as a scaled value. */
function unusedNumbers(prompt: string, strategy: StrategyDSL): number[] {
  const text = extractSettings(normalizeRequest(prompt)).text.replace(new RegExp(timePattern, 'g'), ' ')
  const values = new Set([...JSON.stringify({ ...strategy, name: undefined, description: undefined }).matchAll(/-?\d+(?:\.\d+)?/g)].map(match => Math.abs(Number(match[0]))))
  const rules = strategy.entryConditions.length
  return [...new Set([...text.matchAll(/(?<![\w.])\d+(?:\.\d+)?(?![\w.]*\/)/g)].map(match => Number(match[0])))].filter(value =>
    ![value, value / 100, 1 + value / 100, 1 - value / 100, 100 - value, value * 60, value * 3_600, value * 86_400].some(candidate => values.has(+candidate.toFixed(6))) && value !== rules && value !== 0 && value !== 1)
}

/** "Risk 1%" drafted as a default size with a 1% cap means the same request, so the stated sizing is put in its place. */
export function alignRiskSizing(prompt: string, strategy: StrategyDSL): StrategyDSL {
  const settings = extractSettings(normalizeRequest(prompt))
  const stated = settings.risk.riskPerTradePct
  if (stated === undefined || settings.action.quantityType || strategy.riskParameters.riskPerTradePct !== stated || strategy.action.quantityType !== 'PERCENT_OF_ACCOUNT') return strategy
  return { ...strategy, action: { ...strategy.action, quantityType: 'VOLATILITY_RISK_PCT', quantityValue: stated } }
}

const pastPeriod = /\b(?:yesterday|(?:previous|prior|last|past) (?:day|week|daily|weekly))(?:'?s)?(?: candle(?:'?s)?)? (?:high|low|open|close)s?\b/
const olderPeriod = /\b(?:day before|week before|(?:two|three|four|[2-9]) (?:days?|weeks?) (?:ago|earlier|back))\b/

/** The newest finished day or week is yesterday or last week already. A draft that also steps back one candle reads a day or week too early. */
export function alignPastPeriod(prompt: string, strategy: StrategyDSL): { strategy: StrategyDSL; note?: string } {
  const text = normalizeRequest(prompt)
  if (!pastPeriod.test(text) || olderPeriod.test(text)) return { strategy }
  let note: string | undefined
  const change = (operand: Indicator): Indicator => {
    if (operand.type !== 'PRICE' || operand.offset !== 1 || (operand.timeframe !== '1d' && operand.timeframe !== '1w') || operand.timeframe === strategy.timeframe) return operand
    note = `The previous ${operand.timeframe === '1d' ? 'day' : 'week'} is the last finished UTC ${operand.timeframe === '1d' ? 'day' : 'week'}`
    return { ...operand, offset: undefined }
  }
  const fix = (rules: Condition[]) => rules.map(rule => ({ ...rule, left: change(rule.left), right: typeof rule.right === 'object' ? change(rule.right) : rule.right }))
  const { exitConditions, oppositeSide } = strategy
  const fixed = {
    ...strategy, entryConditions: fix(strategy.entryConditions), ...(exitConditions ? { exitConditions: fix(exitConditions) } : {}),
    ...(oppositeSide ? { oppositeSide: { entryConditions: fix(oppositeSide.entryConditions), ...(oppositeSide.exitConditions ? { exitConditions: fix(oppositeSide.exitConditions) } : {}) } } : {}),
  }
  return note ? { strategy: fixed, note } : { strategy }
}

/**
 * Only finished candles are read, so a day or week candle's "open" belongs to the period before the running one.
 * Unless the request names a past period, the running period's open is meant: the close before it.
 */
export function alignPeriodOpen(prompt: string, strategy: StrategyDSL): { strategy: StrategyDSL; note?: string } {
  if (/\b(?:yesterday|previous|prior|last|past|earlier) ?(?:day|week)?(?:'?s)?(?: \w+)? open\b/.test(normalizeRequest(prompt))) return { strategy }
  let note: string | undefined
  const longer = (operand: Condition['right']): operand is Indicator => typeof operand === 'object' && operand.type === 'PRICE' && operand.source === 'open' &&
    (operand.timeframe === '1d' || operand.timeframe === '1w') && operand.timeframe !== strategy.timeframe && !operand.offset
  const base = (operand: Condition['right']) => typeof operand === 'object' && (operand.timeframe ?? strategy.timeframe) === strategy.timeframe
  const fix = (rules: Condition[]) => rules.map(rule => {
    const change = (operand: Indicator): Indicator => { note = openNote(operand.timeframe!); return { ...operand, source: 'close' } }
    if (longer(rule.right) && base(rule.left)) return { ...rule, right: change(rule.right) }
    if (longer(rule.left) && base(rule.right)) return { ...rule, left: change(rule.left) }
    return rule
  })
  const fixed = {
    ...strategy, entryConditions: fix(strategy.entryConditions), ...(strategy.exitConditions ? { exitConditions: fix(strategy.exitConditions) } : {}),
    ...(strategy.oppositeSide ? { oppositeSide: { entryConditions: fix(strategy.oppositeSide.entryConditions), ...(strategy.oppositeSide.exitConditions ? { exitConditions: fix(strategy.oppositeSide.exitConditions) } : {}) } } : {}),
  }
  return note ? { strategy: fixed, note } : { strategy }
}

const upward = (comparator: Condition['comparator']) => /^(?:GREATER|CROSSES_ABOVE)/.test(comparator)

/** True when a candle that satisfies `entry` always satisfies `exit` as well. */
function alreadyTrue(exit: Condition, entry: Condition): boolean {
  if (exit.comparator.startsWith('CROSSES_') || exit.comparator === 'EQUAL' || entry.comparator === 'EQUAL' || upward(exit.comparator) !== upward(entry.comparator)) return false
  if (JSON.stringify(exit.left) !== JSON.stringify(entry.left)) return false
  if (typeof exit.right === 'object' || typeof entry.right === 'object') return JSON.stringify(exit.right) === JSON.stringify(entry.right)
  return upward(exit.comparator) ? Number(entry.right) >= Number(exit.right) : Number(entry.right) <= Number(exit.right)
}

/** Finds an exit that holds on the very candle that opens the trade, so every position would close at once. */
export function instantExit(strategy: StrategyDSL): string | undefined {
  if (strategy.logicGates?.length) return
  for (const { entryConditions, exitConditions = [] } of [strategy, ...(strategy.oppositeSide ? [strategy.oppositeSide] : [])]) {
    const entries = toGroups(entryConditions)
    const instant = toGroups(exitConditions).find(group => group.every(rule => entries.every(entry => entry.some(opener => alreadyTrue(rule, opener)))))
    if (instant) return `The exit on ${instant[0].left.type.replaceAll('_', ' ')} is already true when the trade opens, so it would close at once. Which level or direction should close the position?`
  }
}

/** Finds an entry group that can never match, or one that lost its current-candle trigger to loose OR grouping. */
export function deadRule(strategy: StrategyDSL): string | undefined {
  for (const rules of [strategy.entryConditions, strategy.oppositeSide?.entryConditions ?? []]) {
    const groups = toGroups(rules)
    for (const group of groups) {
      for (const cross of group) {
        if (!cross.comparator.startsWith('CROSSES_') || typeof cross.right === 'object') continue
        const above = cross.comparator === 'CROSSES_ABOVE'
        const blocked = group.some(rule => rule !== cross && typeof rule.right !== 'object' && JSON.stringify(rule.left) === JSON.stringify(cross.left) &&
          (above ? /^LESS/.test(rule.comparator) && Number(rule.right) <= Number(cross.right) : /^GREATER/.test(rule.comparator) && Number(rule.right) >= Number(cross.right)))
        if (blocked) return `${cross.left.type.replaceAll('_', ' ')} cannot cross ${cross.right} and stay on the other side of it on the same candle. Which rule should change?`
      }
      const past = (rule: Condition) => (rule.left.offset ?? 0) > 0 && (typeof rule.right !== 'object' || (rule.right.offset ?? 0) > 0)
      if (groups.length > 1 && !strategy.logicGates?.length && group.every(past) && !groups.every(other => other.every(past))) {
        return 'One OR alternative checks only earlier candles. Repeat the current-candle trigger in every OR group.'
      }
    }
  }
}
