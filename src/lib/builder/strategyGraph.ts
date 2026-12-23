import type { Edge, Node } from 'reactflow'
import type { Action, Condition, Indicator, StrategyDSL } from '@/lib/types/strategy'

export const comparatorLabels: Record<Condition['comparator'], string> = {
  GREATER_THAN: '>',
  LESS_THAN: '<',
  EQUAL: '=',
  GREATER_THAN_OR_EQUAL: '≥',
  LESS_THAN_OR_EQUAL: '≤',
  CROSSES_ABOVE: 'crosses above',
  CROSSES_BELOW: 'crosses below',
}

export function indicatorLabel(indicator: Indicator, defaultTimeframe?: string): string {
  const { type, timeframe, source, offset, parameters } = indicator
  const name = type.replaceAll('_', ' ')
  const values = Object.entries(parameters ?? {}).map(([key, value]) => key === 'period' ? String(value) : `${key} ${value}`)
  const context = [timeframe ?? defaultTimeframe, source, offset ? `${offset} bars ago` : undefined].filter(Boolean)
  return `${name}${values.length ? `(${values.join(', ')})` : ''}${context.length ? ` [${context.join(' · ')}]` : ''}`
}

export function conditionLabel(condition: Condition, timeframe?: string): string {
  const right = typeof condition.right === 'object' ? indicatorLabel(condition.right, timeframe) : condition.right
  return `${indicatorLabel(condition.left, timeframe)} ${comparatorLabels[condition.comparator]} ${right}`
}

export function executionLabel(action: Action): string {
  const size = action.quantityValue
  const quantity = {
    SHARES: `${size} units`,
    PERCENT_OF_ACCOUNT: `${size}% of account`,
    USD_VALUE: `$${size}`,
    FIXED_USD: `$${size}`,
    VOLATILITY_RISK_PCT: `${size}% volatility risk`,
    KELLY_CRITERION: `Kelly ${size}`,
  }
  return [
    action.type.replaceAll('_', ' '),
    action.orderType?.replaceAll('_', ' '),
    size !== undefined && action.quantityType ? quantity[action.quantityType] : undefined,
    (action.leverage ?? 1) > 1 ? `${action.leverage}× leverage` : undefined,
  ].filter(Boolean).join(' · ')
}

export function projectStrategyGraph(strategy: StrategyDSL) {
  const nodes: Node[] = []
  const edges: Edge[] = []
  let y = 40
  let alternate = -1

  function append(id: string, type: string, data: Node['data'], x = 250) {
    const previous = nodes.at(-1)
    nodes.push({ id, type, position: { x, y }, data })
    if (previous) edges.push({ id: `e-${id}`, source: previous.id, target: id, animated: true })
    y += 130
  }

  function appendConditions(conditions: Condition[], role: 'ENTRY' | 'EXIT') {
    conditions.forEach((condition, index) => {
      append(`${role.toLowerCase()}-${index + 1}`, 'conditionNode', {
        category: `${role} CONDITIONS`,
        label: conditionLabel(condition),
        dslCondition: condition,
      }, 250 + alternate * 120)
      alternate *= -1
    })
  }

  const symbols = strategy.instruments.map(instrument => instrument.symbol).join(', ')
  append('start-1', 'triggerNode', { label: `${symbols} · ${strategy.timeframe ?? '15m'} candles` })
  strategy.filters?.forEach((filter, index) =>
    append(`filter-${index + 1}`, 'filterNode', { label: 'Market filter', dslFilter: filter }))
  appendConditions(strategy.entryConditions, 'ENTRY')
  strategy.logicGates?.forEach((gate, index) =>
    append(`gate-${index + 1}`, 'logicGateNode', { label: gate.operator.replaceAll('_', ' '), dslGate: gate }))
  append('exec-1', 'executeNode', { label: executionLabel(strategy.action), dslAction: strategy.action })
  appendConditions(strategy.exitConditions ?? [], 'EXIT')

  const { takeProfitLadder, ...risk } = strategy.riskParameters
  if (Object.values(risk).some(value => value !== undefined)) {
    append('risk-1', 'riskNode', { label: 'Risk controls', dslRisk: risk })
  }
  if (takeProfitLadder !== undefined) {
    append('ladder-1', 'takeProfitLadderNode', { label: 'Take-profit ladder', dslLadder: takeProfitLadder })
  }
  strategy.webhooks?.forEach((webhook, index) =>
    append(`webhook-${index + 1}`, 'webhookNode', { label: `${webhook.channel} notification`, dslWebhook: webhook }))
  return { nodes, edges }
}
