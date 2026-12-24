import type { Edge, Node } from 'reactflow'
import type { Action, Condition, Indicator, RiskParameters, StrategyDSL } from '@/lib/types/strategy'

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
  const context = [timeframe ?? defaultTimeframe, source, offset ? `${offset} ${offset === 1 ? 'bar' : 'bars'} ago` : undefined].filter(Boolean)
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

/** The opposite roles belong to strategy.oppositeSide, the direction that action.type does not trade. */
export const conditionRoles = [
  'ENTRY CONDITIONS', 'EXIT CONDITIONS', 'OPPOSITE ENTRY CONDITIONS', 'OPPOSITE EXIT CONDITIONS',
] as const
export type ConditionRole = typeof conditionRoles[number]

export function conditionRole(category: unknown): ConditionRole {
  const role = conditionRoles.find(candidate => candidate === category)
  return role ?? (category === 'exit' || category === 'risk' ? 'EXIT CONDITIONS' : 'ENTRY CONDITIONS')
}

export function conditionRoleLabel(role: ConditionRole, side: Action['type'] | undefined, twoSided = false): string {
  const opposite = role.startsWith('OPPOSITE')
  const purpose = role.includes('EXIT') ? 'EXIT' : 'ENTRY'
  if (!opposite && !twoSided) return `${purpose} CONDITION`
  return `${(side === 'SELL') === opposite ? 'LONG' : 'SHORT'} ${purpose} CONDITION`
}

type RiskDistances = { stop?: string; target?: string; trailing?: string; ratio?: number }

/** Stop, target and trailing distances as written in the strategy, whichever unit each one uses. */
export function riskDistances(risk: RiskParameters | undefined): RiskDistances {
  if (!risk) return {}
  const atr = (multiple: number | undefined) => multiple ? `${multiple}× ATR(${risk.atrPeriod ?? 14})` : undefined
  const percent = (value: number | undefined) => value ? `${value}%` : undefined
  const ratio = risk.takeProfitRMultiple ||
    (risk.stopLossPercentage && risk.takeProfitPercentage ? risk.takeProfitPercentage / risk.stopLossPercentage
      : risk.stopLossAtrMultiple && risk.takeProfitAtrMultiple ? risk.takeProfitAtrMultiple / risk.stopLossAtrMultiple : undefined)
  return {
    stop: percent(risk.stopLossPercentage) ?? atr(risk.stopLossAtrMultiple),
    target: percent(risk.takeProfitPercentage) ?? atr(risk.takeProfitAtrMultiple) ??
      (risk.takeProfitRMultiple ? `${risk.takeProfitRMultiple}R` : undefined),
    trailing: percent(risk.trailingStopPercentage) ?? atr(risk.trailingStopAtrMultiple),
    ratio: ratio || undefined,
  }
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
    y += type === 'conditionNode' ? 340 : 300 // Clears the tallest card of each kind.
  }

  function appendConditions(conditions: Condition[] | undefined, role: ConditionRole) {
    const prefix = role.replace(' CONDITIONS', '').toLowerCase().replace(' ', '-')
    conditions?.forEach((condition, index) => {
      append(`${prefix}-${index + 1}`, 'conditionNode', {
        category: role,
        label: conditionLabel(condition),
        dslCondition: condition,
      }, 250 + alternate * 120)
      alternate *= -1
    })
  }

  append('start-1', 'triggerNode', { label: triggerLabel(strategy) })
  strategy.filters?.forEach((filter, index) =>
    append(`filter-${index + 1}`, 'filterNode', { label: 'Market filter', dslFilter: filter }))
  appendConditions(strategy.entryConditions, 'ENTRY CONDITIONS')
  appendConditions(strategy.oppositeSide?.entryConditions, 'OPPOSITE ENTRY CONDITIONS')
  strategy.logicGates?.forEach((gate, index) =>
    append(`gate-${index + 1}`, 'logicGateNode', { label: gate.operator.replaceAll('_', ' '), dslGate: gate }))
  append('exec-1', 'executeNode', { label: executionLabel(strategy.action), dslAction: strategy.action })
  appendConditions(strategy.exitConditions, 'EXIT CONDITIONS')
  appendConditions(strategy.oppositeSide?.exitConditions, 'OPPOSITE EXIT CONDITIONS')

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

export function triggerLabel(strategy: Pick<StrategyDSL, 'instruments' | 'timeframe'>): string {
  return `${strategy.instruments.map(instrument => instrument.symbol).join(', ')} · ${strategy.timeframe ?? '15m'} candles`
}

export function reachableNodeIds(nodes: Node[], edges: Edge[]): Set<string> {
  const reachable = new Set<string>()
  const queue = nodes.filter(node => node.type === 'triggerNode').map(node => node.id)
  while (queue.length > 0) {
    const id = queue.shift()!
    if (reachable.has(id)) continue
    reachable.add(id)
    queue.push(...edges.filter(edge => edge.source === id).map(edge => edge.target))
  }
  return reachable
}

// An optional block that the strategy already had stays present when its last node is removed.
function optionalBlock<T>(blocks: T[], previous: T[] | undefined): T[] | undefined {
  return blocks.length > 0 || previous !== undefined ? blocks : undefined
}

/** Reads the rules, order, risk and filters back from the nodes that are connected to the start node. */
export function compileStrategyGraph(nodes: Node[], edges: Edge[], previous: StrategyDSL | null, defaultAllocation: number) {
  const reachable = reachableNodeIds(nodes, edges)
  const active = reachable.size > 0 ? nodes.filter(node => reachable.has(node.id)) : nodes
  const conditions: Record<ConditionRole, Condition[]> = {
    'ENTRY CONDITIONS': [], 'EXIT CONDITIONS': [], 'OPPOSITE ENTRY CONDITIONS': [], 'OPPOSITE EXIT CONDITIONS': [],
  }
  const filters: NonNullable<StrategyDSL['filters']> = []
  const logicGates: NonNullable<StrategyDSL['logicGates']> = []
  const webhooks: NonNullable<StrategyDSL['webhooks']> = []
  let action: Action = { type: 'BUY', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: defaultAllocation }
  let riskParameters: RiskParameters = {}

  for (const { id, type, data } of active) {
    if (type === 'conditionNode' && data.dslCondition) {
      conditions[conditionRole(data.category)].push({ ...data.dslCondition, id: data.dslCondition.id ?? id })
    }
    if (type === 'logicGateNode' && data.dslGate) logicGates.push({ ...data.dslGate, id: data.dslGate.id ?? id })
    if (type === 'filterNode' && data.dslFilter) filters.push(data.dslFilter)
    if (type === 'webhookNode' && data.dslWebhook) webhooks.push(data.dslWebhook)
    if (type === 'executeNode' && data.dslAction) action = { ...data.dslAction }
    if (type === 'riskNode' && data.dslRisk) riskParameters = { ...riskParameters, ...data.dslRisk }
    if (type === 'takeProfitLadderNode' && data.dslLadder) riskParameters.takeProfitLadder = data.dslLadder
  }

  const oppositeEntry = conditions['OPPOSITE ENTRY CONDITIONS']
  const oppositeExit = conditions['OPPOSITE EXIT CONDITIONS']
  return {
    entryConditions: conditions['ENTRY CONDITIONS'],
    exitConditions: optionalBlock(conditions['EXIT CONDITIONS'], previous?.exitConditions),
    ...(oppositeEntry.length || oppositeExit.length ? {
      oppositeSide: {
        entryConditions: oppositeEntry,
        ...(oppositeExit.length || previous?.oppositeSide?.exitConditions ? { exitConditions: oppositeExit } : {}),
      },
    } : {}),
    action,
    riskParameters: Object.fromEntries(Object.entries(riskParameters).filter(([, value]) => value !== undefined)) as RiskParameters,
    filters: optionalBlock(filters, previous?.filters),
    webhooks: optionalBlock(webhooks, previous?.webhooks),
    logicGates: optionalBlock(logicGates, previous?.logicGates),
  }
}

/**
 * A connector belongs to the rule before it. When the last rule of an AND group leaves its list,
 * the rule before it takes over the OR, so the remaining groups keep their meaning.
 */
export function releaseConnector(nodes: Node[], id: string): Node[] {
  const leaving = nodes.find(node => node.id === id)
  if (leaving?.type !== 'conditionNode' || leaving.data.dslCondition?.logicalOperator !== 'OR') return nodes
  const role = conditionRole(leaving.data.category)
  const peers = nodes.filter(node => node.type === 'conditionNode' && node.data.dslCondition && conditionRole(node.data.category) === role)
  const position = peers.indexOf(leaving)
  const before = peers[position - 1]
  if (!before || position === peers.length - 1) return nodes
  return nodes.map(node => node === before
    ? { ...node, data: { ...node.data, dslCondition: { ...node.data.dslCondition, logicalOperator: 'OR' } } } : node)
}

/** Removes nodes and joins their neighbours, so the rest of the strategy stays connected to the start node. */
export function removeGraphNodes(nodes: Node[], edges: Edge[], ids: Iterable<string>) {
  const removed = new Set(ids)
  let joined = edges
  for (const id of removed) {
    const sources = joined.filter(edge => edge.target === id && edge.source !== id).map(edge => edge.source)
    const targets = joined.filter(edge => edge.source === id && edge.target !== id).map(edge => edge.target)
    joined = joined.filter(edge => edge.source !== id && edge.target !== id)
    for (const source of sources) {
      for (const target of targets) {
        if (source === target || joined.some(edge => edge.source === source && edge.target === target)) continue
        joined.push({ id: `e-${source}-${target}`, source, target, animated: true })
      }
    }
  }
  const remaining = nodes.map(node => node.id).filter(id => removed.has(id)).reverse()
    .reduce((current, id) => releaseConnector(current, id).filter(node => node.id !== id), nodes)
  return { nodes: remaining, edges: joined }
}
