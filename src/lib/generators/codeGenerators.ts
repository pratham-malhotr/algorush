import { indicatorParameters, indicatorSettings, indicatorWarmup } from '@/lib/backtester/indicators'
import { candleIndicators } from '@/lib/backtester/engine'
import { conditionLabel, executionLabel, riskDistances } from '@/lib/builder/strategyGraph'
import { intervalMs } from '@/lib/paper/market'
import type { Condition, StrategyDSL } from '@/lib/types/strategy'
import { pythonRuntime } from './pythonRuntime'

export { generatePineScriptV5 } from './pineScript'

const singleLine = (text: string) => text.replace(/[\r\n]+/g, ' ')

function describeRules(rules: Condition[] | undefined, strategy: StrategyDSL): string {
  if (!rules?.length) return 'none'
  return rules.map((rule, index) => `${conditionLabel(rule, strategy.timeframe ?? '15m')}${rule.required ? ' (required)' : ''}` +
    (index === rules.length - 1 ? '' : ` ${rule.logicalOperator ?? 'AND'}`)).join(' ')
}

/** The strategy in plain lines, used as the header of every exported file. */
export function describeStrategy(strategy: StrategyDSL): string[] {
  const { oppositeSide, riskParameters: risk, logicGates, filters } = strategy
  const [side, other] = strategy.action.type === 'SELL' ? ['Short', 'Long'] : ['Long', 'Short']
  const { stop, target, trailing } = riskDistances(risk)
  const gate = logicGates?.find(({ operator }) => operator !== 'ALL_TRUE')
  return [
    `Strategy: ${strategy.name}`,
    `Market: ${strategy.instruments.map(({ symbol }) => symbol).join(', ')} on ${strategy.timeframe ?? '15m'} candles`,
    `Order: ${executionLabel(strategy.action)}`,
    `${side} entry: ${describeRules(strategy.entryConditions, strategy)}`,
    `${side} exit: ${describeRules(strategy.exitConditions, strategy)}`,
    ...(oppositeSide ? [
      `${other} entry: ${describeRules(oppositeSide.entryConditions, strategy)}`,
      `${other} exit: ${describeRules(oppositeSide.exitConditions, strategy)}`,
    ] : []),
    ...(gate ? [`Entry gate: ${gate.operator === 'ANY_TRUE' ? 'any rule' : `required rules plus at least ${gate.threshold ?? 2} of the others`}`] : []),
    `Risk: stop ${stop ?? 'none'}, target ${risk.takeProfitLadder?.length ? `${risk.takeProfitLadder.length} tiers` : target ?? 'none'}, trailing ${trailing ?? 'none'}`,
    ...(filters?.length ? [`Filters: ${filters.map(({ id: _, ...filter }) => JSON.stringify(filter)).join(', ')}`] : []),
  ].map(singleLine)
}

function toPython(value: unknown, indent = ''): string {
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value !== 'object') return String(value)
  const inner = `${indent}    `
  if (Array.isArray(value)) {
    if (value.every(item => typeof item !== 'object')) return `[${value.map(item => toPython(item)).join(', ')}]`
    return `[\n${value.map(item => `${inner}${toPython(item, inner)},\n`).join('')}${indent}]`
  }
  const entries = Object.entries(value).filter(([, item]) => item !== undefined)
  if (entries.every(([, item]) => typeof item !== 'object')) return `{${entries.map(([key, item]) => `${JSON.stringify(key)}: ${toPython(item)}`).join(', ')}}`
  return `{\n${entries.map(([key, item]) => `${inner}${JSON.stringify(key)}: ${toPython(item, inner)},\n`).join('')}${indent}}`
}

function withSettings(rules: Condition[] | undefined) {
  const operand = (value: Condition['right']) => {
    if (typeof value !== 'object') return value
    const settings = indicatorSettings(value)
    return {
      ...value,
      settings: Object.fromEntries(indicatorParameters(value.type).map(key => [key, settings[key]])),
      warmup: value.type.endsWith('VWAP') ? 1 : indicatorWarmup(value.type, settings, intervalMs['1d']),
    }
  }
  return rules?.map(({ left, right, comparator, logicalOperator, required }) =>
    ({ left: operand(left), comparator, right: operand(right), logicalOperator, required }))
}

function unknownIndicators(strategy: StrategyDSL): string[] {
  const { oppositeSide } = strategy
  const rules = [...strategy.entryConditions, ...(strategy.exitConditions ?? []), ...(oppositeSide?.entryConditions ?? []), ...(oppositeSide?.exitConditions ?? [])]
  return [...new Set(rules.flatMap(({ left, right }) => [left, right]).flatMap(operand =>
    typeof operand === 'object' && !candleIndicators.has(operand.type) ? [operand.type] : []))]
}

/** Reasons why no runnable script can be written for this strategy. */
export function exportBlockers(strategy: StrategyDSL): string[] {
  const orderType = strategy.action.orderType ?? 'MARKET'
  return [
    ...unknownIndicators(strategy).map(type => `the ${type} indicator, which needs data other than candles`),
    ...(!strategy.entryConditions.length ? ['a strategy without entry rules'] : []),
    ...(strategy.instruments.length !== 1 ? ['more than one market'] : []),
    ...(!['BUY', 'SELL'].includes(strategy.action.type) ? [`the ${strategy.action.type} action`] : []),
    ...(!['MARKET', 'LIMIT'].includes(orderType) ? [`${orderType} orders`] : []),
  ]
}

export function generatePythonCCXT(strategy: StrategyDSL): string {
  const blockers = exportBlockers(strategy)
  const header = describeStrategy(strategy).join('\n').replaceAll('\\', '/').replaceAll('"""', "'''")
  if (blockers.length) {
    return `"""\n${header}\n\nNOT EXPORTED: ${blockers.join('; ')}.\n"""\nraise SystemExit(${JSON.stringify(`This strategy cannot run as a script. Not exported: ${blockers.join('; ')}.`)})\n`
  }
  const { name, instruments, timeframe, action, riskParameters, filters, logicGates, oppositeSide } = strategy
  const exported = {
    name, instruments, timeframe: timeframe ?? '15m', action, riskParameters, filters, logicGates,
    entryConditions: withSettings(strategy.entryConditions),
    exitConditions: withSettings(strategy.exitConditions),
    oppositeSide: oppositeSide && {
      entryConditions: withSettings(oppositeSide.entryConditions), exitConditions: withSettings(oppositeSide.exitConditions),
    },
  }
  return `"""
${header}

Paper trades this strategy on live Binance Spot candles. It SENDS NO ORDERS, and shorts and leverage are simulated.
Rules, fills and risk controls follow the AlgoRush backtester. Funding costs are not included.
${strategy.webhooks?.length ? 'NOT EXPORTED: webhook notifications.\n' : ''}Run with Python 3.9 or later after \`pip install ccxt\`.
"""
CAPITAL = 10_000.0
FEE = 0.0005  # share of each fill
SLIPPAGE = 0.0003

STRATEGY = ${toPython(exported)}

${pythonRuntime.trimStart()}`
}

/** A price monitor. The rules are listed but not run, and the file says so. */
export function generateNodeMonitor(strategy: StrategyDSL): string {
  return `/*
${describeStrategy(strategy).map(line => ` * ${line.replaceAll('*/', '* /')}`).join('\n')}
 *
 * NOT EXPORTED: entry rules, exit rules, position sizing and risk controls.
 * This file only prints closed candles. Use the Python export to run the strategy.
 */
const ccxt = require('ccxt') // npm install ccxt

const SYMBOL = ${JSON.stringify(strategy.instruments[0]?.symbol ?? 'BTC/USDT')}
const TIMEFRAME = ${JSON.stringify(strategy.timeframe ?? '15m')}
const exchange = new ccxt.binance({ enableRateLimit: true })
let printed = 0

async function poll() {
  try {
    const candles = await exchange.fetchOHLCV(SYMBOL, TIMEFRAME, undefined, 2)
    const [openedAt, open, high, low, close] = candles[0]
    if (openedAt === printed) return
    printed = openedAt
    console.log(new Date(openedAt).toISOString(), SYMBOL, { open, high, low, close })
  } catch (error) {
    console.error('Market data unavailable:', error.message)
  }
}

poll()
setInterval(poll, 15_000)
`
}

/** Every field of the strategy as YAML. */
export function generateYaml(strategy: StrategyDSL): string {
  function block(value: unknown, indent: string): string {
    if (typeof value !== 'object' || value === null) return ` ${JSON.stringify(value)}\n`
    const entries = Object.entries(value).filter(([, item]) => item !== undefined)
    if (!entries.length) return Array.isArray(value) ? ' []\n' : ' {}\n'
    const lines = entries.map(([key, item]) => `${indent}${Array.isArray(value) ? '-' : `${key}:`}${block(item, `${indent}  `)}`)
    return `\n${lines.join('')}`
  }
  return block(strategy, '').trimStart()
}
