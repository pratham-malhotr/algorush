import { indicatorSettings } from '@/lib/backtester/indicators'
import { intervalMs } from '@/lib/paper/market'
import type { Condition, Indicator, StrategyDSL, Timeframe } from '@/lib/types/strategy'
import { describeStrategy, exportBlockers } from './codeGenerators'

const pineTimeframes: Record<Timeframe, string> = {
  '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '2h': '120', '4h': '240', '1d': '1D', '1w': '1W',
}
const zones = {
  LONDON: ['Europe/London', 8, 17], NEW_YORK: ['America/New_York', 8, 17], TOKYO: ['Asia/Tokyo', 9, 18], SYDNEY: ['Australia/Sydney', 8, 17],
} as const

/** The Pine expression for an indicator, without offset, factor or timeframe. Undefined when Pine has no faithful form. */
function pineIndicator(indicator: Indicator): string | undefined {
  const { type } = indicator
  const { period: n, multiplier: m, fast, slow, signal, conversion, base, spanB, displacement, smoothK, smoothD, stochPeriod, lookback, step, max } = indicatorSettings(indicator)
  const x = indicator.source ?? (type === 'HIGHEST' ? 'high' : type === 'LOWEST' ? 'low' : 'close')
  const ema = `ta.ema(${x}, ${n})`
  const mean = `ta.sma(${x}, ${n})`
  const deviation = `${m} * ta.stdev(${x}, ${n})`
  const macd = `(ta.ema(${x}, ${fast}) - ta.ema(${x}, ${slow}))`
  const width = `(2 * ${deviation} / ${mean})`
  const middle = (length: number) => `math.avg(ta.highest(high, ${length}), ta.lowest(low, ${length}))`
  const rsi = `ta.rsi(${x}, ${n})`
  const stochRsi = `ta.sma(ta.stoch(${rsi}, ${rsi}, ${rsi}, ${stochPeriod}), ${smoothK})`
  const range = `math.sum(ta.tr(true), ${n})`
  switch (type) {
    case 'PRICE': return x
    case 'VOLUME': return 'volume'
    case 'SMA': case 'BOLLINGER_MIDDLE': return mean
    case 'EMA': case 'KELTNER_MIDDLE': return ema
    case 'WMA': return `ta.wma(${x}, ${n})`
    case 'HMA': return `ta.wma(2 * ta.wma(${x}, ${Math.floor(n / 2)}) - ta.wma(${x}, ${n}), ${Math.floor(Math.sqrt(n))})`
    case 'DEMA': return `2 * ${ema} - ta.ema(${ema}, ${n})`
    case 'TEMA': return `3 * ${ema} - 3 * ta.ema(${ema}, ${n}) + ta.ema(ta.ema(${ema}, ${n}), ${n})`
    case 'RSI': return rsi
    case 'ATR': return `ta.atr(${n})`
    case 'ATR_PERCENT': return `ta.atr(${n}) / close * 100`
    case 'ATR_PERCENTILE': return `ta.percentrank(ta.atr(${n}) / close, ${lookback})`
    case 'VOLUME_SMA': return `ta.sma(volume, ${n})`
    case 'BOLLINGER_UPPER': return `${mean} + ${deviation}`
    case 'BOLLINGER_LOWER': return `${mean} - ${deviation}`
    case 'BOLLINGER_WIDTH': return `${width} * 100`
    case 'BOLLINGER_WIDTH_PERCENTILE': return `ta.percentrank(${width}, ${lookback})`
    case 'BOLLINGER_PERCENT_B': return `(${x} - (${mean} - ${deviation})) / (2 * ${deviation})`
    case 'MACD': return macd
    case 'MACD_SIGNAL': return `ta.ema(${macd}, ${signal})`
    case 'MACD_HISTOGRAM': return `${macd} - ta.ema(${macd}, ${signal})`
    case 'VWAP': case 'SESSION_VWAP': return 'ta.vwap(hlc3, timeframe.change("1D"))'
    case 'SUPERTREND': return `supertrendLine(${m}, ${n})`
    case 'STOCHASTIC_K': return `ta.sma(ta.stoch(close, high, low, ${n}), ${smoothK})`
    case 'STOCHASTIC_D': return `ta.sma(ta.sma(ta.stoch(close, high, low, ${n}), ${smoothK}), ${smoothD})`
    case 'STOCH_RSI_K': return stochRsi
    case 'STOCH_RSI_D': return `ta.sma(${stochRsi}, ${smoothD})`
    case 'ADX': return `directional(${n}, 0)`
    case 'PLUS_DI': return `directional(${n}, 1)`
    case 'MINUS_DI': return `directional(${n}, -1)`
    case 'CCI': return `ta.cci(hlc3, ${n})`
    case 'OBV': return 'ta.obv'
    case 'WILLIAMS_R': return `ta.wpr(${n})`
    case 'MFI': return `ta.mfi(hlc3, ${n})`
    case 'CMF': return `math.sum(high == low ? 0.0 : (2 * close - high - low) / (high - low) * volume, ${n}) / math.sum(volume, ${n})`
    case 'ZSCORE': return `(${x} - ${mean}) / ta.stdev(${x}, ${n})`
    case 'SLOPE': return `(ta.linreg(${x}, ${n}, 0) - ta.linreg(${x}, ${n}, 1)) / ${mean} * 100`
    case 'CHOPPINESS': return `100 * math.log10(${range} / (ta.highest(high, ${n}) - ta.lowest(low, ${n}))) / math.log10(${n})`
    case 'AROON_UP': return `100 * (ta.highestbars(high, ${n + 1}) + ${n}) / ${n}`
    case 'AROON_DOWN': return `100 * (ta.lowestbars(low, ${n + 1}) + ${n}) / ${n}`
    case 'CHANGE_PCT': return `(${x} / ${x}[${n}] - 1) * 100`
    case 'HIGHEST': return `ta.highest(${x}, ${n})`
    case 'LOWEST': return `ta.lowest(${x}, ${n})`
    case 'DONCHIAN_HIGH': return `ta.highest(high, ${n})[1]`
    case 'DONCHIAN_LOW': return `ta.lowest(low, ${n})[1]`
    case 'DONCHIAN_MIDDLE': return `${middle(n)}[1]`
    case 'KELTNER_UPPER': return `${ema} + ${m} * ta.atr(${n})`
    case 'KELTNER_LOWER': return `${ema} - ${m} * ta.atr(${n})`
    case 'CHANDELIER_LONG': return `ta.highest(high, ${n}) - ${m} * ta.atr(${n})`
    case 'CHANDELIER_SHORT': return `ta.lowest(low, ${n}) + ${m} * ta.atr(${n})`
    case 'ICHIMOKU_TENKAN': return middle(conversion)
    case 'ICHIMOKU_KIJUN': return middle(base)
    case 'ICHIMOKU_SENKOU_A': return `math.avg(${middle(conversion)}, ${middle(base)})[${displacement}]`
    case 'ICHIMOKU_SENKOU_B': return `${middle(spanB)}[${displacement}]`
    case 'PSAR': return `ta.sar(${step}, ${step}, ${max})`
    case 'BULLISH_ENGULFING': return 'engulfing(1)'
    case 'BEARISH_ENGULFING': return 'engulfing(-1)'
    case 'HAMMER': return 'wickCandle(1)'
    case 'SHOOTING_STAR': return 'wickCandle(-1)'
    case 'INSIDE_BAR': return '(high <= high[1] and low >= low[1] and high - low < high[1] - low[1] ? 1 : 0)'
  }
}

const helpers = {
  supertrendLine: `supertrendLine(float factor, simple int length) =>
    [band, trend] = ta.supertrend(factor, length)
    band`,
  directional: `directional(simple int length, int part) =>
    [plus, minus, strength] = ta.dmi(length, length)
    part == 0 ? strength : part == 1 ? plus : minus`,
  engulfing: `engulfing(int side) =>
    prior = (open[1] - close[1]) * side
    prior > 0 and (close - open[1]) * side >= 0 and (close[1] - open) * side >= -0.05 * prior and (close - open) * side > prior ? 1 : 0`,
  wickCandle: `wickCandle(int side) =>
    upper = high - math.max(open, close)
    lower = math.min(open, close) - low
    high > low and (side == 1 ? lower : upper) >= 2 * math.abs(close - open) and (side == 1 ? upper : lower) <= (high - low) * 0.1 ? 1 : 0`,
}

function pineOperands(strategy: StrategyDSL) {
  const base = strategy.timeframe ?? '15m'
  const names = new Map<string, string>()
  const lines: string[] = []
  const blockers = new Set<string>()
  let usesOtherTimeframe = false

  function name(operand: Condition['right']): string {
    if (typeof operand !== 'object') return String(Number(operand))
    const key = JSON.stringify(operand)
    const known = names.get(key)
    if (known) return known
    const factor = operand.parameters?.factor ?? 1
    let expression: string | undefined
    if (operand.type === 'TIME_SINCE_ENTRY') expression = 'strategy.opentrades > 0 ? (time_close - strategy.opentrades.entry_time(0)) / 1000 : na'
    else expression = pineIndicator(operand)
    if (!expression) {
      blockers.add(`the ${operand.type} indicator`)
      return 'na'
    }
    const variable = `v${names.size + 1}`
    names.set(key, variable)
    const frame = operand.timeframe ?? base
    if (frame === base || operand.type === 'TIME_SINCE_ENTRY') {
      lines.push(`${variable}s = ${expression}`)
      lines.push(`${variable} = ${variable}s${operand.offset ? `[${operand.offset}]` : ''}${factor === 1 ? '' : ` * ${factor}`}`)
    } else {
      if (intervalMs[frame] < intervalMs[base]) blockers.add(`${frame} rules on a ${base} chart`)
      usesOtherTimeframe = true
      lines.push(`${variable}f() =>`, `    raw = ${expression}`, `    raw[${1 + (operand.offset ?? 0)}]`)
      lines.push(`${variable} = request.security(syminfo.tickerid, "${pineTimeframes[frame]}", ${variable}f(), lookahead=barmerge.lookahead_on)${factor === 1 ? '' : ` * ${factor}`}`)
    }
    return variable
  }
  return { name, lines, blockers, higherTimeframes: () => usesOtherTimeframe }
}

const symbols = { GREATER_THAN: '>', LESS_THAN: '<', EQUAL: '==', GREATER_THAN_OR_EQUAL: '>=', LESS_THAN_OR_EQUAL: '<=' } as const

export function generatePineScriptV5(strategy: StrategyDSL): string {
  const { action, riskParameters: risk, oppositeSide, filters = [], logicGates = [] } = strategy
  const operands = pineOperands(strategy)
  const leverage = action.leverage ?? risk.leverage ?? 1
  const primary = action.type === 'SELL' ? 'short' : 'long'
  const gate = logicGates.find(({ operator }) => operator === 'WEIGHTED_SCORE') ?? logicGates.find(({ operator }) => operator === 'ANY_TRUE')
  const ruleLines: string[] = []
  let ruleCount = 0

  // Rules get their own variables because Pine must evaluate every indicator on every bar.
  function ruleNames(rules: Condition[]): string[] {
    return rules.map(({ left, comparator, right }) => {
      const [a, b] = [operands.name(left), operands.name(right)]
      const variable = `r${++ruleCount}`
      const test = comparator === 'CROSSES_ABOVE' ? `${a} > ${b} and ${a}[1] <= ${typeof right === 'object' ? `${b}[1]` : b}`
        : comparator === 'CROSSES_BELOW' ? `${a} < ${b} and ${a}[1] >= ${typeof right === 'object' ? `${b}[1]` : b}`
        : comparator === 'EQUAL' ? `math.abs(${a} - ${b}) < 0.00000001` : `${a} ${symbols[comparator]} ${b}`
      ruleLines.push(`${variable} = ${test}`)
      return variable
    })
  }
  function combined(rules: Condition[] | undefined, entry: boolean): string {
    if (!rules?.length) return 'false'
    const names = ruleNames(rules)
    if (entry && gate?.operator === 'ANY_TRUE') return names.join(' or ')
    if (entry && gate?.operator === 'WEIGHTED_SCORE') {
      const required = names.filter((_, index) => rules[index].required)
      const scored = names.filter((_, index) => !rules[index].required).map(name => `(${name} ? 1 : 0)`)
      return [...required, `${scored.join(' + ') || '0'} >= ${gate.threshold ?? 2}`].join(' and ')
    }
    const groups: string[][] = [[]]
    names.forEach((name, index) => {
      groups.at(-1)!.push(name)
      if (rules[index].logicalOperator === 'OR' && index < names.length - 1) groups.push([])
    })
    return groups.map(group => groups.length > 1 && group.length > 1 ? `(${group.join(' and ')})` : group.join(' and ')).join(' or ')
  }

  const mainEntry = combined(strategy.entryConditions, true)
  const mainExit = combined(strategy.exitConditions, false)
  const otherEntry = combined(oppositeSide?.entryConditions, true)
  const otherExit = combined(oppositeSide?.exitConditions, false)
  const [longEntry, shortEntry] = primary === 'long' ? [mainEntry, otherEntry] : [otherEntry, mainEntry]
  const [longExit, shortExit] = primary === 'long' ? [mainExit, otherExit] : [otherExit, mainExit]

  const blockers = [
    ...exportBlockers(strategy), ...operands.blockers,
    ...(action.orderType === 'LIMIT' ? ['limit entries'] : []),
  ]
  const omitted = [
    ...(risk.maxDailyDrawdownPct ? [`the ${risk.maxDailyDrawdownPct}% daily drawdown halt`] : []),
    ...(risk.maxPortfolioLossPct ? [`the ${risk.maxPortfolioLossPct}% account loss halt`] : []),
    ...(risk.maxConsecutiveLosses ? [`the halt after ${risk.maxConsecutiveLosses} losses in a row`] : []),
    ...(strategy.webhooks?.length ? ['webhook notifications'] : []),
  ]
  const comments = [
    ...describeStrategy(strategy),
    `Apply this script to a ${strategy.timeframe ?? '15m'} chart of ${strategy.instruments[0]?.symbol ?? 'the market'}.`,
    'Slippage is not modelled here, so results differ slightly from an AlgoRush backtest.',
    ...(operands.higherTimeframes() ? ['Higher-timeframe values arrive one chart bar after their candle closes, so they never repaint.'] : []),
    ...(blockers.length ? [`NOT EXPORTED: ${[...new Set(blockers)].join('; ')}. This script does not trade.`] : []),
    ...(!blockers.length && omitted.length ? [`NOT EXPORTED: ${omitted.join('; ')}. The script keeps trading where AlgoRush would stop.`] : []),
  ].map(line => `// ${line}`).join('\n')
  const title = JSON.stringify(strategy.name.replace(/[\r\n"\\]+/g, ' '))
  if (blockers.length) {
    return `//@version=5\n${comments}\nindicator(${title}, overlay=true)\nif barstate.islast\n    runtime.error("Not exported: ${[...new Set(blockers)].join('; ')}")\nplot(close)\n`
  }

  const filterTests = filters.flatMap(filter => {
    const at = (zone: keyof typeof zones) => {
      const [place, open, close] = zones[zone]
      return `(hour(time_close, "${place}") >= ${open} and hour(time_close, "${place}") < ${close})`
    }
    return [
      ...(filter.daysOfWeek?.length ? [`(${filter.daysOfWeek.map(day => `dayofweek(time_close, "UTC") == ${day % 7 + 1}`).join(' or ')})`] : []),
      ...(filter.sessions?.length ? [`(${filter.sessions.map(session => session === 'OVERLAP' ? `(${at('LONDON')} and ${at('NEW_YORK')})` : at(session)).join(' or ')})`] : []),
      ...(filter.minVolatilityATR !== undefined ? [`filterAtr >= close * ${filter.minVolatilityATR}`] : []),
      ...(filter.maxVolatilityATR !== undefined ? [`filterAtr <= close * ${filter.maxVolatilityATR}`] : []),
      ...(filter.volumeFilterMinSMA !== undefined ? [`volume >= averageVolume * ${filter.volumeFilterMinSMA}`] : []),
    ]
  })

  const distance = (percent?: number, multiple?: number) => multiple ? `${multiple} * riskAtr` : percent ? `close * ${percent} / 100` : 'na'
  const stopDistance = distance(risk.stopLossPercentage, risk.stopLossAtrMultiple)
  const targetDistance = risk.takeProfitRMultiple ? `${risk.takeProfitRMultiple} * stopNow` : distance(risk.takeProfitPercentage, risk.takeProfitAtrMultiple)
  const trailShare = risk.trailingStopAtrMultiple ? `${risk.trailingStopAtrMultiple} * riskAtr / close` : risk.trailingStopPercentage ? `${risk.trailingStopPercentage} / 100` : 'na'
  const amount = action.quantityValue ?? 10
  const perTrade = action.quantityType === 'VOLATILITY_RISK_PCT' ? Math.min(amount, risk.riskPerTradePct ?? Infinity) : risk.riskPerTradePct
  const byRisk = `strategy.equity * ${perTrade} / 100 / stopNow`
  const size = {
    PERCENT_OF_ACCOUNT: `strategy.equity * ${amount} / 100 * ${leverage} / close`,
    USD_VALUE: `${amount} / close`, FIXED_USD: `${amount} / close`, SHARES: `${amount}`, VOLATILITY_RISK_PCT: byRisk,
    KELLY_CRITERION: `strategy.equity * ${Math.min(1, amount) * (risk.kellyFraction ?? 1)} * ${leverage} / close`,
  }[action.quantityType ?? 'PERCENT_OF_ACCOUNT']
  const caps = [size, `strategy.equity * ${leverage} / close`, ...(perTrade !== undefined && size !== byRisk ? [byRisk] : []),
    ...(risk.maxPositionSizeUSD ? [`${risk.maxPositionSizeUSD} / close`] : [])]
  const tiers = [...(risk.takeProfitLadder ?? [])].sort((a, b) => a.targetPercentage - b.targetPercentage)

  function side(direction: 'long' | 'short'): string {
    const long = direction === 'long'
    const [id, sign, best] = long ? ['Long', '-', 'math.max(bestPrice, high)'] : ['Short', '+', 'math.min(bestPrice, low)']
    const inPosition = long ? 'strategy.position_size > 0' : 'strategy.position_size < 0'
    const level = (percent: number) => `entryPrice * ${1 + (long ? 1 : -1) * percent / 100}`
    const reached = (percent: number) => long ? `high >= ${level(percent)}` : `low <= ${level(percent)}`
    return [
      `if ${inPosition}`,
      ...tiers.flatMap((tier, index) => [
        `    if tier == ${index} and ${reached(tier.targetPercentage)}`, `        tier := ${index + 1}`,
        ...(tier.moveToBreakEven ? ['        breakEven := true'] : []),
        ...(tier.trailingStopPct ? [`        trail := ${tier.trailingStopPct} / 100`] : []),
      ]),
      ...(risk.breakEvenTriggerPct ? [`    if ${reached(risk.breakEvenTriggerPct)}`, '        breakEven := true'] : []),
      `    bestPrice := ${best}`,
      `if ${direction}Signal and not (${inPosition})`,
      '    entryPrice := close', '    bestPrice := close', '    entryQty := qtyNow', '    stopSize := stopNow', '    targetSize := targetNow',
      '    trail := trailNow', '    breakEven := false', '    tier := 0',
      `    strategy.entry("${id}", strategy.${direction}, qty=qtyNow)`,
      `else if ${inPosition} and ${direction}Exit`,
      `    strategy.close("${id}")`,
      `if (${direction}Signal and not (${inPosition})) or (${inPosition} and not ${long ? 'short' : 'long'}Signal)`,
      `    fixedStop = breakEven ? entryPrice : entryPrice ${sign} stopSize`,
      `    trailingStop = bestPrice * (1 ${sign} trail)`,
      `    stopPrice = na(fixedStop) ? trailingStop : na(trailingStop) ? fixedStop : ${long ? 'math.max' : 'math.min'}(fixedStop, trailingStop)`,
      ...(tiers.length ? [
        ...tiers.flatMap((tier, index) => [
          `    if tier <= ${index}`,
          `        strategy.exit("${id} target ${index + 1}", "${id}", qty=entryQty * ${tier.allocationPercentage / 100}, limit=${level(tier.targetPercentage)}, stop=stopPrice)`,
        ]),
        ...(tiers.reduce((sum, tier) => sum + tier.allocationPercentage, 0) < 100 - 1e-9 ? [`    strategy.exit("${id} rest", "${id}", stop=stopPrice)`] : []),
      ] : [`    strategy.exit("${id} risk", "${id}", limit=entryPrice ${long ? '+' : '-'} targetSize, stop=stopPrice)`]),
    ].join('\n')
  }

  const directions = oppositeSide ? ['long', 'short'] as const : [primary] as const
  const body = [...operands.lines, ...ruleLines].join('\n')
  const usedHelpers = Object.entries(helpers).filter(([name]) => body.includes(`${name}(`)).map(([, code]) => code)
  return `//@version=5
${comments}
strategy(${title}, overlay=true, initial_capital=10000, pyramiding=0, process_orders_on_close=true, commission_type=strategy.commission.percent, commission_value=0.05, margin_long=${100 / leverage}, margin_short=${100 / leverage})
${usedHelpers.length ? `\n${usedHelpers.join('\n\n')}\n` : ''}
// Indicators and rules
${body}

longRules = ${longEntry}
shortRules = ${shortEntry}
longExit = ${longExit}
shortExit = ${shortExit}
filterAtr = ta.atr(14) * 100
averageVolume = ta.sma(volume, 20)[1]
filtersPass = ${filterTests.join(' and ') || 'true'}

// Distances and size are fixed when a position opens
riskAtr = ta.atr(${risk.atrPeriod ?? 14})
float stopNow = ${stopDistance}
float targetNow = ${targetDistance}
float trailNow = ${trailShare}
qtyNow = ${caps.reduce((a, b) => `math.min(${a}, ${b})`)}
canPlace = ${risk.stopLossAtrMultiple ? `stopNow < close / ${leverage} and ` : ''}qtyNow > 0
longSignal = longRules and not shortRules and filtersPass and canPlace
shortSignal = shortRules and not longRules and filtersPass and canPlace

var float entryPrice = na
var float bestPrice = na
var float entryQty = na
var float stopSize = na
var float targetSize = na
var float trail = na
var bool breakEven = false
var int tier = 0

${directions.map(side).join('\n\n')}
`
}
