import { TimeframeSchema, type Condition, type Indicator, type RiskParameters, type StrategyDSL, type Timeframe } from '@/lib/types/strategy'
import { timePattern } from './language'
import { chandelierExit, hasProtection, limitError, normalizeVerbs, removeMarket, takeDenials, type CompileResult } from './plainEnglish'
import { asTimeframe, mirrorConditions, parseGroups, toConditions, toGroups, type Atom, type RuleContext, type Side } from './rules'
import { extractSettings, getMarkets, type Settings } from './settings'

const editVerb = String.raw`(?:change|set|adjust|tighten|loosen|widen|switch|use|make|increase|decrease|raise|lower|reduce|replace|add|append|remove|delete|drop|disable|get rid of|update|modify|move|flip|reverse|require|include|convert|turn|run|trade|short|long|go|take out|put|enable|only|scale out)`
const politeness = /^(?:(?:please|pls|ok|okay|now|also|then|and|hey|can you|could you|i want to|i want you to|let's|lets|just)\s+)+/
const newBuild = /\b(?:build|create|make|design|generate|write|give|draft|code)\s+(?:me\s+)?(?:a|an|another|new|some|one)\b(?!\s*(?:\d|stop|trailing|take))[\s\S]*\b(?:strategy|bot|system|algorithm|algo|setup)\b/

export function isStrategyEdit(text: string): boolean {
  const cleaned = text.toLowerCase().trim().replace(/^apply this tweak(?: to [^:]+)?:\s*/, '')
  if (newBuild.test(cleaned) || /^(?:build|create|design|generate|write)\b/.test(cleaned)) return false
  if (/^(?:keep|leave) every\S*\b.*\b(?:but|and)\b/.test(cleaned)) return true
  const command = cleaned.replace(politeness, '')
  if (/^(?:do(?: not|n[’']t)|never|avoid|skip|stay out|no (?:trades?|entries|longs?|shorts?|buying))\b.*\b(?:when|if|while|below|above)\b/.test(command) && !/,\s*(?:buy|long|short|go )/.test(command)) return true
  if (/^(?:go |enter )?(?:long|short|trade)\b/.test(command)) {
    return /^(?:go |enter |trade )?(?:short|long)\s+(?:it|this|too|also|as well|side)\b|^trade (?:it|this|both)\b|\binstead$|^(?:go )?(?:both|long and short)\b/.test(command) ||
      (/^trade\b/.test(command) && !/\b(?:when|if)\b/.test(command))
  }
  return new RegExp(`^${editVerb}\\b`).test(command) || /\binstead[.!]?$/.test(command)
}

const families: Array<[RegExp, RegExp]> = [
  [/\bstoch(?:astic)? ?rsi\b/, /^STOCH_RSI/], [/\bstoch(?:astic)?\b/, /^STOCHASTIC/], [/\brsi divergence|divergence\b/, /^RSI_DIVERGENCE$/], [/\brsi\b/, /^RSI$/],
  [/\bmacd\b/, /^MACD/], [/\bvolume\b/, /^VOLUME/], [/\badx\b/, /^ADX$/], [/\bsupertrend\b/, /^SUPERTREND$/],
  [/\b(?:bollinger|bb)\b/, /^BOLLINGER/], [/\bkeltner\b/, /^KELTNER/], [/\bsqueeze\b/, /^(?:BOLLINGER|KELTNER)/], [/\bdonchian|breakout\b/, /^DONCHIAN/],
  [/\bvwap\b/, /VWAP$/], [/\b(?:ichimoku|cloud)\b/, /^ICHIMOKU/], [/\bchandelier\b/, /^CHANDELIER/], [/\bcci\b/, /^CCI$/], [/\bmfi\b/, /^MFI$/],
  [/\bpsar\b/, /^PSAR$/], [/\batr\b/, /^ATR/], [/\bengulfing\b/, /ENGULFING$/], [/\bobv\b/, /^OBV$/], [/\bchoppiness\b/, /^CHOPPINESS$/], [/\baroon\b/, /^AROON/],
  [/\b(?:time|timed|max(?:imum)? hold)\b/, /^TIME_SINCE_ENTRY$/], [/\bcool ?down\b/, /^TIME_SINCE_LAST_TRADE$/],
]
const averages = /^(?:SMA|EMA|WMA|HMA|DEMA|TEMA)$/
const operands = (rule: Condition): Indicator[] => typeof rule.right === 'object' ? [rule.left, rule.right] : [rule.left]
const clean = (value: string) => value.replace(/^(?:\s|(?:the|a|an|my|its|to|for|this|that|existing|current)\b)+/, '').replace(/(?:[\s.,;!]|\b(?:please|instead|too|also|as well|to (?:it|this|the strategy)|from (?:it|this|the strategy)|now)$)+$/, '').trim()

type Matcher = (rule: Condition) => boolean

/** Finds which rules a phrase such as "rsi", "200 ema" or "trend filter" names. */
function ruleMatcher(phrase: string, current: StrategyDSL): Matcher | undefined {
  const base = current.timeframe ?? '15m'
  const rank = (frame: Timeframe) => TimeframeSchema.options.indexOf(frame)
  const frame = phrase.match(new RegExp(timePattern))?.[0]
  const onFrame: Matcher = rule => !frame || operands(rule).some(operand => (operand.timeframe ?? base) === asTimeframe(frame))
  if (/\b(?:trend|regime|higher[- ]timeframe|htf)\b/.test(phrase) && !/\bsupertrend\b/.test(phrase)) {
    const directional: Matcher = rule => !rule.comparator.startsWith('CROSSES_') && operands(rule).some(operand => averages.test(operand.type) || operand.type === 'SUPERTREND')
    const all = [...current.entryConditions, ...(current.oppositeSide?.entryConditions ?? [])]
    const higher: Matcher = rule => directional(rule) && operands(rule).some(operand => rank(operand.timeframe ?? base) > rank(base))
    return rule => onFrame(rule) && (all.some(higher) ? higher(rule) : directional(rule))
  }
  const average = phrase.match(/(?:(\d+)\s+)?\b(ema|sma|wma|hma|dema|tema)\b(?:\s*\(?(\d+)\)?)?/)
  if (average) {
    const period = average[1] ?? average[3]
    return rule => onFrame(rule) && operands(rule).some(operand => operand.type === average[2].toUpperCase() && (!period || operand.parameters?.period === Number(period)))
  }
  const family = families.find(([name]) => name.test(phrase))
  return family && (rule => onFrame(rule) && operands(rule).some(operand => family[1].test(operand.type)))
}

type EditResult = { strategy: StrategyDSL; changes: string[]; notes: string[] } | { clarification: string; tryProvider?: boolean }
const sideOf = (strategy: StrategyDSL): Side => strategy.action.type === 'SELL' ? 'SELL' : 'BUY'
const strip = (rules: Condition[]): Atom[][] => toGroups(rules)
const join = (groups: Atom[][], kind: string) => toConditions(groups, kind)

function addToEntry(existing: Condition[], added: Atom[][], scored: boolean): Condition[] {
  if (scored) return join([[...existing, ...added[0].map(atom => ({ ...atom, required: true }))]], 'entry')
  return join(strip(existing).flatMap(group => added.map(extra => [...group, ...extra])), 'entry')
}

function withRules(strategy: StrategyDSL, kind: 'entryConditions' | 'exitConditions', change: (rules: Condition[], side: Side) => Condition[]): StrategyDSL {
  const side = sideOf(strategy)
  const next = { ...strategy, [kind]: change(strategy[kind] ?? [], side) }
  if (!strategy.oppositeSide) return next
  return { ...next, oppositeSide: { ...strategy.oppositeSide, [kind]: change(strategy.oppositeSide[kind] ?? [], side === 'BUY' ? 'SELL' : 'BUY') } }
}

const isScored = (strategy: StrategyDSL) => !!strategy.logicGates?.some(gate => gate.operator === 'WEIGHTED_SCORE')

function applySettings(strategy: StrategyDSL, settings: Settings): { strategy: StrategyDSL; changes: string[] } | { clarification: string } {
  const risk: RiskParameters = { ...strategy.riskParameters }
  const action = { ...strategy.action }
  const changes: string[] = []
  const requested = settings.risk
  const forms: Array<[string, 'stop' | 'target' | 'trailing', Array<keyof RiskParameters>]> = [
    ['stop loss', 'stop', ['stopLossPercentage', 'stopLossAtrMultiple']],
    ['take profit', 'target', ['takeProfitPercentage', 'takeProfitAtrMultiple', 'takeProfitRMultiple', 'takeProfitLadder']],
    ['trailing stop', 'trailing', ['trailingStopPercentage', 'trailingStopAtrMultiple']],
  ]
  for (const [label, removal, keys] of forms) {
    if (settings.removed.has(removal) || keys.some(key => requested[key] !== undefined)) {
      for (const key of keys) delete risk[key]
      changes.push(label)
    }
  }
  if (settings.removed.has('breakEven')) { delete risk.breakEvenTriggerPct; changes.push('break-even stop') }
  if (settings.removed.has('daily')) { delete risk.maxDailyDrawdownPct; changes.push('daily loss limit') }
  if (settings.removed.has('risk')) return { clarification: 'What position size should replace the risk per trade?' }
  Object.assign(risk, requested)
  const listed = forms.flatMap(([, , keys]) => keys)
  for (const key of Object.keys(requested) as Array<keyof RiskParameters>) {
    if (!listed.includes(key)) changes.push(key === 'riskPerTradePct' ? 'risk per trade' : key.replace(/Pct$|USD$/, '').replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`))
  }
  if (requested.leverage !== undefined) action.leverage = requested.leverage
  if (requested.riskPerTradePct !== undefined) Object.assign(action, { quantityType: 'VOLATILITY_RISK_PCT', quantityValue: requested.riskPerTradePct })
  if (settings.action.quantityType) {
    if (requested.riskPerTradePct === undefined && action.quantityType === 'VOLATILITY_RISK_PCT') delete risk.riskPerTradePct
    Object.assign(action, settings.action)
    changes.push('position size')
  }
  let next: StrategyDSL = { ...strategy, action, riskParameters: risk }
  if (settings.filter) {
    const [first, ...others] = strategy.filters ?? []
    next.filters = [{ ...first, ...settings.filter }, ...others]
    changes.push('trading hours filter')
  }
  if (settings.maxHold) {
    const held = parseGroups(`after ${settings.maxHold}`, { kind: 'exit', trailing: [], notes: [], timeframe: strategy.timeframe ?? '15m' })
    if (!held) return { clarification: 'How long should the position be held at most?' }
    next = withRules(next, 'exitConditions', rules => join([...strip(rules.filter(rule => rule.left.type !== 'TIME_SINCE_ENTRY')), ...held], 'exit'))
    changes.push('maximum holding time')
  }
  if (settings.chandelier) {
    next = withRules(next, 'exitConditions', (rules, side) => join([...strip(rules.filter(rule => !operands(rule).some(operand => operand.type.startsWith('CHANDELIER')))), [chandelierExit(side, settings)]], 'exit'))
    changes.push('chandelier exit')
  }
  if (settings.cooldown) {
    const wait: Atom = { left: { type: 'TIME_SINCE_LAST_TRADE' }, comparator: 'GREATER_THAN_OR_EQUAL', right: settings.cooldown }
    next = withRules(next, 'entryConditions', rules => addToEntry(rules.filter(rule => rule.left.type !== 'TIME_SINCE_LAST_TRADE'), [[wait]], isScored(strategy)))
    changes.push('waiting time between trades')
  }
  return { strategy: next, changes }
}

function setSides(strategy: StrategyDSL, mode: 'both' | Side): EditResult {
  const side = sideOf(strategy)
  const [own, opposite] = side === 'BUY' ? ['long', 'short'] : ['short', 'long']
  const { oppositeSide, ...single } = strategy
  if (mode === side) {
    if (!oppositeSide) return { clarification: `This strategy already trades only the ${own} side.` }
    return { strategy: single, changes: [`${opposite} side removed`], notes: [] }
  }
  if (mode === 'both' && oppositeSide) return { clarification: 'This strategy already trades both sides.' }
  if (mode === 'both' && (strategy.action.orderType ?? 'MARKET') !== 'MARKET') return { clarification: 'Trading both directions needs market entries. Should the entry change to a market order?' }
  const entryConditions = mirrorConditions(strategy.entryConditions, 'entry')
  const exitConditions = mirrorConditions(strategy.exitConditions ?? [], 'exit')
  const other = oppositeSide ?? (entryConditions && exitConditions && { entryConditions, exitConditions })
  if (!other) return { clarification: 'What exact rule should open the opposite side? A fixed price level has no mirrored version.', tryProvider: true }
  if (mode === 'both') return { strategy: { ...strategy, oppositeSide: other }, changes: [`${opposite} side added`], notes: [`The ${opposite} side mirrors the ${own} rules`] }
  return { strategy: { ...single, action: { ...strategy.action, type: mode }, ...other }, changes: [`direction switched to ${opposite}`], notes: oppositeSide ? [] : ['The new direction mirrors the previous rules'] }
}

function removeRules(phrase: string, strategy: StrategyDSL): EditResult {
  const scope = /\bexits?\b/.test(phrase) ? 'exit' : /\bentry\b/.test(phrase) ? 'entry' : undefined
  const name = clean(phrase.replace(/\b(?:rules?|conditions?|filters?|requirements?|checks?|confirmation|signals?|indicators?|exits?|entry|when|from)\b/g, ' ').replace(/\s+/g, ' '))
  if (/\b(?:session|weekdays?|trading hours|time of day)\b/.test(phrase) && strategy.filters?.some(filter => filter.sessions || filter.daysOfWeek)) {
    const filters = strategy.filters.map(filter => ({ ...filter, sessions: undefined, daysOfWeek: undefined }))
    return { strategy: { ...strategy, filters }, changes: ['trading hours filter removed'], notes: [] }
  }
  const matcher = ruleMatcher(/\b(?:trend|regime)\b/.test(phrase) ? phrase : name, strategy)
  if (!matcher) return { clarification: `Which rule should be removed? The strategy uses ${[...new Set([...strategy.entryConditions, ...(strategy.exitConditions ?? [])].flatMap(operands).map(operand => operand.type.replaceAll('_', ' ')))].join(', ')}.`, tryProvider: true }
  const leftover = name.replace(new RegExp(timePattern), '').replace(/\d+|\b(?:ema|sma|wma|hma|dema|tema|stoch(?:astic)?|rsi|divergence|macd|volume|spike|adx|supertrend|bollinger|bands?|bb|keltner|channels?|squeeze|donchian|breakout|vwap|ichimoku|cloud|chandelier|cci|mfi|psar|atr|engulfing|obv|choppiness|aroon|trend|regime|higher|timeframe|htf|cross(?:over)?|time|timed|max|hold|cooldown|histogram|signal|line|all|both|every)\b|[\s()/-]/g, '')
  if (leftover) return { clarification: `Which rule does “${phrase}” name?`, tryProvider: true }
  let removed = 0
  let emptied = false
  const prune = (kind: 'entryConditions' | 'exitConditions') => (rules: Condition[]) => {
    const groups = toGroups(rules).map(group => group.filter(rule => { const hit = matcher(rule); removed += Number(hit); return !hit }))
    if (kind === 'entryConditions' && groups.some(group => !group.length)) emptied = true
    return join(groups.filter(group => group.length), kind === 'entryConditions' ? 'entry' : 'exit')
  }
  let next = strategy
  if (scope !== 'exit') next = withRules(next, 'entryConditions', prune('entryConditions'))
  const entryRemoved = removed
  if (scope !== 'entry') next = withRules(next, 'exitConditions', prune('exitConditions'))
  if (scope === undefined && entryRemoved && removed > entryRemoved && !/\b(?:all|every|both)\b/.test(phrase)) {
    return { clarification: `Should the ${name.toUpperCase()} rule be removed from the entry, the exit or both?` }
  }
  if (emptied) return { clarification: 'That rule is the only one opening some trades. What entry rule should replace it?' }
  if (/\bvolume\b/.test(name) && strategy.filters?.some(filter => filter.volumeFilterMinSMA !== undefined)) {
    next = { ...next, filters: strategy.filters.map(filter => ({ ...filter, volumeFilterMinSMA: undefined })) }
    removed++
  }
  if (!removed) return { clarification: `The current strategy has no ${name.toUpperCase()} rule to remove. Which rule should go?` }
  const gate = next.logicGates?.find(candidate => candidate.operator === 'WEIGHTED_SCORE')
  const scored = next.entryConditions.filter(rule => !rule.required).length
  if (gate && (gate.threshold ?? 2) > scored) return { clarification: `Only ${scored} scored rules would remain. How many of them should be required?` }
  return { strategy: next, changes: [`${name.toUpperCase()} rule removed`], notes: [] }
}

function addRules(phrase: string, kind: 'entry' | 'exit', strategy: StrategyDSL, mode: 'join' | 'alternative' | 'replace' = 'join'): EditResult | undefined {
  const notes: string[] = []
  const side = sideOf(strategy)
  const context: RuleContext = { kind, side, trailing: [], notes, timeframe: strategy.timeframe ?? '15m' }
  const candidates = [phrase, phrase.replace(/\s+(?:filter|rule|condition|confirmation|requirement)$/, '')]
  const groups = candidates.reduce<Atom[][] | undefined>((found, candidate) => found ?? parseGroups(candidate, context), undefined)
  if (!groups) return
  if (kind === 'entry' && groups.flat().some(rule => rule.left.type === 'TIME_SINCE_ENTRY')) return { clarification: 'Elapsed time since entry can trigger an exit. What candle rule should filter the entry?' }
  if (isScored(strategy) && kind === 'entry' && (groups.length !== 1 || mode !== 'join')) return { clarification: 'Which single rule should the scored entry require?', tryProvider: true }
  const mirrored = strategy.oppositeSide && mirrorConditions(join(groups, kind), kind)
  if (strategy.oppositeSide && !mirrored) return { clarification: `How should this rule apply to the ${side === 'BUY' ? 'short' : 'long'} side?`, tryProvider: true }
  const next = withRules(strategy, kind === 'entry' ? 'entryConditions' : 'exitConditions', (rules, ruleSide) => {
    const added = ruleSide === side ? groups : strip(mirrored!)
    if (mode === 'replace') return join(added, kind)
    return kind === 'entry' && mode === 'join' ? addToEntry(rules, added, isScored(strategy)) : join([...strip(rules), ...added], kind)
  })
  if (next.entryConditions.length > 80) return { clarification: 'Use fewer entry conditions to keep the combined rule within the supported limit.' }
  return { strategy: next, changes: [`${kind} rule ${mode === 'replace' ? 'replaced' : 'added'}`], notes }
}

function replacePeriod(text: string, current: StrategyDSL): EditResult | undefined {
  const names = 'ema|sma|wma|hma|dema|tema|rsi|atr|adx|cci|mfi|donchian high|donchian low|donchian'
  const forms: Array<[RegExp, (match: RegExpMatchArray) => [string | undefined, string, string | undefined, string]]> = [
    [new RegExp(`^replace\\s+(?:the\\s+)?(?:(entry|exit)\\s+)?(${names})\\s*\\((\\d+)\\)\\s+with\\s+(?:the\\s+)?\\2\\s*\\((\\d+)\\)$`), m => [m[1], m[2], m[3], m[4]]],
    [new RegExp(`^(?:change|replace|switch|set|update|adjust|make|move)\\s+(?:the\\s+)?(?:(entry|exit)\\s+)?(?:(\\d+)\\s+(${names})|(${names})\\s*\\(?(\\d+)\\)?)\\s+(?:to|with|into)\\s+(?:a\\s+|the\\s+)?(?:(?:${names})\\s*\\(?)?(\\d+)\\)?(?:\\s+(?:${names}))?$`), m => [m[1], m[3] ?? m[4], m[2] ?? m[5], m[6]]],
    [new RegExp(`^use\\s+(?:a\\s+|the\\s+)?(?:(\\d+)\\s+(${names})|(${names})\\s*\\(?(\\d+)\\)?)\\s+instead of\\s+(?:the\\s+)?(?:(?:${names})\\s*\\(?)?(\\d+)\\)?(?:\\s+(?:${names}))?$`), m => [undefined, m[2] ?? m[3], m[5], m[1] ?? m[4]]],
    [new RegExp(`^(?:change|set|update|adjust|make|increase|decrease)\\s+(?:the\\s+)?(?:(entry|exit)\\s+)?(${names})\\s+(?:period|length|lookback)\\s+(?:from\\s+(\\d+)\\s+)?to\\s+(\\d+)$`), m => [m[1], m[2], m[3], m[4]]],
    [/^(?:change|set|update|adjust|make|increase|decrease)\s+(?:the\s+)?(?:(entry|exit)\s+)?(?:donchian|breakout)\s+(?:period|length|lookback)\s+(?:from\s+(\d+)\s+)?to\s+(\d+)$/, m => [m[1], 'donchian', m[2], m[3]]],
  ]
  for (const [index, [pattern, read]] of forms.entries()) {
    const match = text.match(pattern)
    if (!match) continue
    const [side, name, before, after] = read(match)
    const period = Number(after)
    if (period < 1 || period > 500) return { clarification: 'Use an integer indicator lookback from 1 to 500 candles.' }
    const type = name.toUpperCase().replaceAll(' ', '_')
    const matches = (value: Condition['right']): value is Indicator => typeof value === 'object' &&
      (value.type === type || (type === 'DONCHIAN' && value.type.startsWith('DONCHIAN'))) && (before === undefined || value.parameters?.period === Number(before))
    const listed = (rules: Condition[] = []) => rules.flatMap(rule => [rule.left, rule.right].filter(matches))
    const entry = side === 'exit' ? [] : listed(current.entryConditions)
    const exit = side === 'entry' ? [] : listed(current.exitConditions)
    const settings = new Set([...entry, ...exit].map(operand => JSON.stringify([operand.type, operand.timeframe ?? current.timeframe,
      operand.source ?? 'close', operand.offset ?? 0, Object.entries(operand.parameters ?? {}).sort()])))
    // "Change the 20 EMA to 9" means the line itself, wherever it is used. The formal wording asks for its side.
    if (settings.size !== 1 || (index === 0 && !side && entry.length && exit.length)) {
      return { clarification: `Which ${name.toUpperCase()}${before ? `(${before})` : ''} should change? Specify the entry or exit rule and its timeframe.` }
    }
    const update = (rules: Condition[]) => rules.map(rule => ({
      ...rule,
      left: matches(rule.left) ? { ...rule.left, parameters: { ...rule.left.parameters, period } } : rule.left,
      right: matches(rule.right) ? { ...rule.right, parameters: { ...rule.right.parameters, period } } : rule.right,
    }))
    let next = current
    if (side !== 'exit') next = withRules(next, 'entryConditions', update)
    if (side !== 'entry' && next.exitConditions) next = withRules(next, 'exitConditions', update)
    return { strategy: next, changes: [`${name.toUpperCase()} period set to ${period}`], notes: [] }
  }
}

function changeThreshold(text: string, current: StrategyDSL): EditResult | undefined {
  const match = text.match(/^(?:change|set|update|adjust|raise|lower|move|make|increase|decrease|tighten|loosen|reduce)\s+(?:the\s+)?(?:(entry|exit|buy|sell|oversold|overbought)\s+)?(stoch rsi|stochastic|rsi|adx|cci|mfi)(?:\s*\(?\d+\)?(?=\s+(?:threshold|level|limit|value)))?(?:\s+(entry|exit))?(?:\s+(?:threshold|level|limit|value))?(?:\s+(?:from|(?:above|below|over|under))\s+(-?\d+(?:\.\d+)?))?\s+to\s+(?:(?:above|below|over|under)\s+)?(-?\d+(?:\.\d+)?)$/)
  if (!match) return
  const scope = match[1] ?? match[3]
  const family = families.find(([name]) => name.test(match[2]))![1]
  const matches = (rule: Condition) => family.test(rule.left.type) && typeof rule.right === 'number' && (match[4] === undefined || rule.right === Number(match[4])) &&
    (scope === 'oversold' ? rule.right < 50 : scope === 'overbought' ? rule.right > 50 : true)
  const entry = /^(?:exit|sell)$/.test(scope ?? '') ? [] : current.entryConditions.filter(matches)
  const exit = /^(?:entry|buy)$/.test(scope ?? '') ? [] : (current.exitConditions ?? []).filter(matches)
  if (entry.length + exit.length !== 1) return { clarification: `Which ${match[2].toUpperCase()} entry or exit threshold should change?` }
  const target = entry[0] ?? exit[0]
  const threshold = Number(match[5])
  const changed: Condition = { ...target, right: threshold }
  const kind = entry.length ? 'entryConditions' : 'exitConditions'
  let next: StrategyDSL = { ...current, [kind]: (current[kind] ?? []).map(rule => rule === target ? changed : rule) }
  if (current.oppositeSide) {
    const before = mirrorConditions([target], 'x')?.[0]
    const after = mirrorConditions([changed], 'x')?.[0]
    const rules = current.oppositeSide[kind] ?? []
    const paired = rules.filter(rule => before && rule.left.type === before.left.type && rule.right === before.right)
    if (!after || paired.length !== 1) return { clarification: 'Should the threshold change on the long side, the short side or both?', tryProvider: true }
    next = { ...next, oppositeSide: { ...current.oppositeSide, [kind]: rules.map(rule => rule === paired[0] ? { ...rule, right: after.right } : rule) } }
  }
  return { strategy: next, changes: [`${match[2].toUpperCase()} threshold set to ${threshold}`], notes: [] }
}

/** "Safer" and "more aggressive" change how much is at stake, never the signals. */
function changeAppetite(strategy: StrategyDSL, safer: boolean): EditResult {
  const { action, riskParameters: risk } = strategy
  const quantityValue = +((action.quantityValue ?? 10) * (safer ? 0.5 : 1.5)).toFixed(4)
  if (action.quantityType === 'PERCENT_OF_ACCOUNT' && quantityValue > 100) return { clarification: 'The position already uses most of the balance. Which risk setting should change?' }
  const sized = `position size ${safer ? 'halved' : 'raised by half'} to ${quantityValue}${/^(?:PERCENT|VOLATILITY)/.test(action.quantityType ?? 'PERCENT') ? '%' : ''}`
  const limited = safer && risk.maxDailyDrawdownPct === undefined
  return {
    strategy: { ...strategy, action: { ...action, quantityValue }, riskParameters: {
      ...risk, ...(risk.riskPerTradePct !== undefined && action.quantityType === 'VOLATILITY_RISK_PCT' ? { riskPerTradePct: quantityValue } : {}), ...(limited ? { maxDailyDrawdownPct: 3 } : {}),
    } },
    changes: [sized, ...(limited ? ['a 3% daily loss limit'] : [])], notes: [],
  }
}

const both = /^(?:(?:add|enable|include|allow|trade|take|make it|make this|go|do|turn on|convert (?:it|this) to|make the strategy)\s+)*(?:(?:the |a )?shorts?(?: side| trades?| entries| positions| selling)?(?: too| also| as well)?|short (?:it|this)(?: too| also| as well)?|both (?:sides|ways|directions)|(?:both )?long and short|long\/short|two[- ]sided|bidirectional)$/

function applyInstruction(instruction: string, strategy: StrategyDSL): EditResult {
  const text = instruction.replace(politeness, '').replace(/[.!?;,\s]+$/, '').replace(/^[,;\s]+/, '')
  const unresolved: EditResult = { clarification: `Which part should “${instruction.trim().slice(0, 100)}” change? You can give a new market, timeframe, size, entry, exit or risk level.`, tryProvider: true }
  if (!text) return { strategy, changes: [], notes: [] }
  const { denied, text: beside } = takeDenials(text)
  if (denied.length && !beside.replace(/[\s,.]+|\b(?:and|also)\b/g, '')) {
    let result: EditResult | undefined = { strategy, changes: [], notes: [] }
    for (const phrase of denied) {
      result = addRules(`not (${phrase})`, 'entry', result.strategy)
      if (!result) return { clarification: `When exactly should “${phrase}” block an entry? Describe it as a level, such as “RSI above 70”.`, tryProvider: true }
      if ('clarification' in result) return result
    }
    return { ...result, changes: [`entries blocked while ${denied.join(' or ')}`] }
  }
  if (/^(?:exit|close|sell|cover|get out)\b/.test(text)) {
    const [market] = getMarkets(text)
    if (market && market.symbol !== strategy.instruments[0].symbol) return { clarification: `The open strategy trades ${strategy.instruments[0].symbol}. Should this exit apply to it, or to a ${market.symbol} strategy?` }
    if (market) return applyInstruction(normalizeVerbs(removeMarket(text)), strategy)
  }
  const targeted = replacePeriod(text, strategy) ?? changeThreshold(text, strategy)
  if (targeted) return targeted
  // "Also" marks an addition, while a bare "make it short" replaces the direction.
  const also = /\b(?:also|too|as well)\b/.test(instruction)
  if (/^(?:flip|reverse|invert|convert|turn|switch|make|change|go)\s*(?:it|this|the (?:strategy|direction|side))?\s*(?:to|into)?\s*(?:a\s+)?(?:short|sell)(?:[- ]only)?(?: side| strategy| instead)?$|^(?:flip|reverse|invert) (?:it|this|the (?:strategy|direction|side))$|^(?:only (?:go )?short|short[- ]only|only shorts)$/.test(text) && !also) {
    return setSides(strategy, /^(?:flip|reverse|invert) (?:it|this|the \w+)$/.test(text) && sideOf(strategy) === 'SELL' ? 'BUY' : 'SELL')
  }
  if (/^(?:flip|convert|turn|switch|make|change|go|trade)?\s*(?:it|this|the (?:strategy|direction|side))?\s*(?:to|into)?\s*(?:only )?(?:long|buy)(?:[- ]only| only)?(?: side| strategy| instead)?$|^(?:remove|disable|drop|delete|no)\s+(?:the\s+)?shorts?(?: side| trades| entries)?$/.test(text)) return setSides(strategy, 'BUY')
  if (both.test(text)) return setSides(strategy, 'both')

  const appetite = text.match(/^(?:make|turn)\s+(?:it|this|the strategy)\s+(?:a (?:bit|little) )?(?:more )?(safer|safe|conservative|less risky|aggressive|risky)$/)
  if (appetite) return changeAppetite(strategy, !/^(?:aggressive|risky)$/.test(appetite[1]))

  if (/\b(?:increase|decrease|tighten|loosen|widen|raise|reduce|lower)\b[^.;]{0,55}\bby\s+\d/.test(text)) return { clarification: 'What exact value should the updated limit or allocation be?' }
  const settings = extractSettings(text)
  if (settings.error) return { clarification: settings.error }
  const applied = applySettings(strategy, settings)
  if ('clarification' in applied) return applied
  let next = applied.strategy
  const changes = [...applied.changes]
  const notes = [...settings.notes]
  let rest = settings.text.replace(/[.!?;,\s]+$/, '')
  const combined = (result: EditResult | undefined): EditResult => !result ? unresolved : 'clarification' in result ? result
    : { strategy: result.strategy, changes: [...changes, ...result.changes], notes: [...notes, ...result.notes] }

  const removal = rest.match(/^(?:remove|delete|drop|disable|get rid of|take out)\s+(.+)$/)
  if (removal) {
    let result: EditResult = { strategy: next, changes: [], notes: [] }
    for (const phrase of removal[1].split(/\s*(?:,|\band\b)\s*/).map(clean).filter(Boolean)) {
      const step = removeRules(phrase, result.strategy)
      if ('clarification' in step) return step
      result = { ...step, changes: [...result.changes, ...step.changes] }
    }
    return combined(result)
  }
  const replaced = rest.match(/^(?:change|replace|set|switch|update|make)\s+(?:the\s+)?(entry|exit)(?: rules?| conditions?| signal)?\s*(?:to|with|:|when|if|so that it)+\s*(?:when |if )?(.+)$/)
  if (replaced) return combined(addRules(replaced[2].replace(/^(?:buy|sell|enter|exit) (?:when|if) /, ''), replaced[1] as 'entry' | 'exit', next, 'replace'))
  const exitRule = rest.match(/^(?:(?:add|append|include|use)\s+)?(?:an?\s+|the\s+)?(?:(?:alternative|alternate|another|second|extra|additional|new|or)\s+)*(?:exit|close|sell|cover)(?: rules?| conditions?| signals?)?(?: (?:my|the|this|it|all|long|short|longs|shorts|position|trade))*\s*(?:when|if|on|:|after|that triggers when)\s+(.+)$/)
  if (exitRule && !(sideOf(next) === 'SELL' && /^sell/.test(rest))) {
    const timed = /\bafter\s+\d/.test(rest) && !/^after/.test(exitRule[1]) ? `after ${exitRule[1]}` : exitRule[1]
    return combined(addRules(timed, 'exit', next) ?? addRules(exitRule[1], 'exit', next))
  }
  const addition = rest.match(/^(?:add|append|require|include|use|put|enable|only(?: enter| buy| trade| short| long)?(?: when| if| in)?|make it require)\s+(.+)$/)
  if (addition) {
    const alternative = /\b(?:alternative|alternate|or)\s+(?:entry|enter)\b/.test(addition[1])
    const phrase = clean(addition[1]).replace(/^(?:(?:alternative|alternate|another|second|extra|additional|new|or)\s+)+(?=entry)/, '')
      .replace(/^(?:entry (?:rules?|conditions?|filter)?\s*(?:that|when|if|:)?|(?:rule|condition|filter|requirement)\s+(?:that|when|if|for|:))\s*/, '').replace(/^(?:when|if)\s+/, '')
    const result = addRules(phrase, 'entry', next, alternative ? 'alternative' : 'join')
    if (result) return combined(result)
  }

  const markets = getMarkets(rest)
  if (markets.length > 1) return { clarification: 'One strategy trades one market pair. Which should this one use?' }
  if (markets[0]) {
    const [market] = markets
    if (/\b(?:when|if)\b/.test(rest)) return unresolved
    next = { ...next, instruments: [{ symbol: market.symbol, assetClass: market.assetClass }], name: next.name.replaceAll(next.instruments[0].symbol, market.symbol) }
    changes.push(`market switched to ${market.symbol}`)
    rest = rest.replace(market.phrase, ' ')
  }
  const frame = rest.match(new RegExp(timePattern))
  if (frame && !/\b(?:ema|sma|trend|filter|rsi|macd|supertrend)\b/.test(rest)) {
    const timeframe = asTimeframe(frame[0])
    next = { ...next, timeframe, name: next.name.replace(` ${next.timeframe} `, ` ${timeframe} `) }
    changes.push(`signal timeframe set to ${timeframe}`)
    rest = rest.replace(frame[0], ' ')
  }
  const remaining = rest.replace(new RegExp(`\\b(?:${editVerb}|the|a|an|to|it|this|that|its|my|strategy|on|at|in|of|for|from|with|and|be|bot|instead|candles?|charts?|bars?|timeframe|time frame|signal|market|pair|coin|symbol|asset|trading|new|value|level)\\b`, 'g'), ' ').replace(/[\s.,;:!?'-]+/g, '')
  if (remaining || !changes.length) return unresolved
  return { strategy: next, changes, notes }
}

/** Applies each requested change to the current strategy and leaves every other field as it was. */
export function editStrategy(prompt: string, normalized: string, current: StrategyDSL): CompileResult {
  const text = normalized.replace(/^(?:keep|leave)\s+(?:every(?:thing)?|all(?: the)?)\s*(?:other|else|rest)?(?: rules?| settings?)?(?:\s+(?:the same|unchanged|as (?:it )?is|as they are))?\s*,?\s*(?:and|but)\s+(?:just |only )?/, '').replace(/(?:[.,;]\s*|\s+)(?:and\s+|but\s+)?(?:keep|leave)\s+(?:every(?:thing)?|all(?: the)?|the)\s*(?:other|else|rest)?(?: rules?| settings?| conditions?)?(?:\s+(?:the same|unchanged|as (?:it )?is|as they are))?\s*[.!]?$/, '')
  const instructions = text.split(new RegExp(`\\s*[;\\n]\\s*|\\.\\s+|,\\s*(?:and\\s+|then\\s+)?(?=(?:also\\s+)?${editVerb}\\s)|\\s+(?:and|then)\\s+(?=(?:then\\s+|also\\s+)?(?:change|set|adjust|tighten|loosen|widen|switch|use|make|increase|decrease|replace|add|remove|delete|drop|disable|update|move|flip|require)\\s)`)).filter(Boolean)
  let strategy = current
  const changes: string[] = []
  const notes: string[] = []
  for (const instruction of instructions) {
    const result = applyInstruction(instruction, strategy)
    if ('clarification' in result) return { clarification: result.clarification, tryProvider: result.tryProvider }
    strategy = result.strategy
    changes.push(...result.changes)
    notes.push(...result.notes)
  }
  if (!changes.length) return { clarification: 'Which part should change? You can give a new market, timeframe, size, entry, exit or risk level.', tryProvider: true }
  const conditions = [...strategy.entryConditions, ...(strategy.exitConditions ?? []), ...(strategy.oppositeSide?.entryConditions ?? []), ...(strategy.oppositeSide?.exitConditions ?? [])]
  const error = limitError(strategy.action, strategy.riskParameters, conditions)
  if (error) return { clarification: error }
  if (!strategy.exitConditions?.length && !hasProtection(strategy.riskParameters)) return { clarification: 'That change leaves nothing to close the position. Which exit rule, stop or target should it use?' }
  return {
    strategy: { ...strategy, description: `${current.description}\nEdit: ${prompt.trim()}`.slice(-1_500) },
    assumptions: [...new Set(notes)],
    changes: [...new Set(changes)],
  }
}

const settingWords: Array<[string, RegExp, (strategy: StrategyDSL) => unknown]> = [
  ['market', /\b(?:switch|market|pair|coin|symbol|trade|use)\b/i, s => s.instruments.map(item => item.symbol)],
  ['timeframe', new RegExp(`${timePattern}|\\btimeframe\\b`, 'i'), s => s.timeframe],
  ['direction', /\b(?:long|short|both|flip|reverse|direction|sides?|sell|buy)\b/i, s => [s.action.type, !!s.oppositeSide]],
  ['position size', /\b(?:size|risk|allocat\w*|equity|balance|position|sizing|safer|aggressive|conservative)\b|[%$]/i, s => [s.action.quantityType, s.action.quantityValue]],
  ['leverage', /\bleverage\b|\d\s*x\b|\b(?:safer|aggressive|conservative)\b/i, s => s.action.leverage ?? s.riskParameters.leverage ?? 1],
  ['risk limits', /\b(?:stop|target|profit|risk|trail\w*|loss|drawdown|break[ -]?even|scale|tiers?|ladder|sl|tp|safer|aggressive|conservative|protect\w*)\b/i, s => ({ ...s.riskParameters, leverage: undefined })],
  ['filters', /\b(?:session|hours|weekdays?|weekends?|days?|volume|volatility|atr|filter|london|tokyo|sydney|york)\b/i, s => (s.filters ?? []).filter(filter => Object.values(filter).some(value => value !== undefined))],
]

const stable = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).filter(([, entry]) => entry !== undefined).sort()) : item)

/** Names a part of the strategy that a provider's edit changed although the request never mentioned it. */
export function unrequestedChange(text: string, before: StrategyDSL, after: StrategyDSL): string | undefined {
  for (const [name, mention, read] of settingWords) {
    if (!mention.test(text) && stable(read(before)) !== stable(read(after))) return `Keep the current ${name} unchanged.`
  }
  const kept = new Set([after.entryConditions, after.exitConditions ?? []].flat().map(rule => stable([rule.left, rule.comparator, rule.right])))
  const lost = [before.entryConditions, before.exitConditions ?? []].flat().filter(rule => !kept.has(stable([rule.left, rule.comparator, rule.right])))
  const mentioned = (rule: Condition) => families.some(([name, types]) => name.test(text.toLowerCase()) && operands(rule).some(operand => types.test(operand.type))) ||
    operands(rule).some(operand => averages.test(operand.type) && new RegExp(`\\b(?:${operand.type}|moving average|ma|trend)`, 'i').test(text))
  const rewrites = /\b(?:entry|entries|exits?|rules?|conditions?|simplif\w*|rewrite|everything|flip|reverse)\b/i.test(text) && !/^\s*(?:also |please |now )*(?:add|append|include)\b/i.test(text)
  const dropped = lost.find(rule => !mentioned(rule))
  if (dropped && !rewrites) return `Keep the existing ${dropped.left.type.replaceAll('_', ' ')} rule unchanged.`
}
