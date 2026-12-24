import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { createStrategyEvaluator, generateMockData, runLocalBacktest, type OHLCV } from '../src/lib/backtester/engine'
import { splitHistoricalMarket, testedPeriod } from '../src/lib/builder/backtestHistory'
import { describeBuildFailure, isOptimizeCommand, openClarification, parseBacktestCommand } from '../src/lib/builder/chatCommands'
import { bootstrapTrades } from '../src/lib/builder/monteCarlo'
import { builderPresets } from '../src/lib/builder/presets'
import { conditionRoleLabel, riskDistances } from '../src/lib/builder/strategyGraph'
import { generateNodeMonitor, generatePineScriptV5, generatePythonCCXT, generateYaml } from '../src/lib/generators/codeGenerators'
import { measureSensitivity, runGeneticOptimization, simulatedMarket, tunableGenes } from '../src/lib/optimizer/geneticEngine'
import { intervalMs } from '../src/lib/paper/market'
import { paperStrategyError } from '../src/lib/paper/strategy'
import { auditCompiledStrategy } from '../src/lib/parser/strategyAudit'
import { StrategyDSLSchema, type StrategyDSL } from '../src/lib/types/strategy'
import { useBuilderStore } from '../src/store/useBuilderStore'

const maximal: StrategyDSL = {
  id: 'maximal',
  name: 'Two-sided squeeze',
  description: 'Uses every field the builder supports.',
  instruments: [{ symbol: 'ETH/USDC', assetClass: 'CRYPTO', weight: 1 }],
  timeframe: '15m',
  entryConditions: [
    { id: 'trend', left: { type: 'EMA', timeframe: '4h', source: 'hlc3', offset: 1, parameters: { period: 50 } }, comparator: 'GREATER_THAN', right: { type: 'EMA', timeframe: '4h', parameters: { period: 200 } }, logicalOperator: 'AND', required: true, label: 'Trend', description: '4h trend' },
    { id: 'squeeze', left: { type: 'BOLLINGER_WIDTH_PERCENTILE', offset: 1, parameters: { period: 20, multiplier: 2, lookback: 100 } }, comparator: 'LESS_THAN', right: 25, logicalOperator: 'AND' },
    { id: 'stoch', left: { type: 'STOCH_RSI_K', parameters: { period: 14, stochPeriod: 14, smoothK: 3, smoothD: 3 } }, comparator: 'CROSSES_ABOVE', right: { type: 'STOCH_RSI_D', parameters: { period: 14, stochPeriod: 14, smoothK: 3, smoothD: 3 } }, logicalOperator: 'OR' },
    { id: 'pattern', left: { type: 'BULLISH_ENGULFING' }, comparator: 'EQUAL', right: 1 },
  ],
  exitConditions: [{ id: 'long-exit', left: { type: 'PRICE' }, comparator: 'CROSSES_BELOW', right: { type: 'CHANDELIER_LONG', parameters: { period: 22, multiplier: 3 } } }],
  oppositeSide: {
    entryConditions: [
      { id: 'short-trend', left: { type: 'PRICE', source: 'low' }, comparator: 'LESS_THAN', right: { type: 'ICHIMOKU_SENKOU_B', parameters: { base: 26, spanB: 52, displacement: 26 } }, logicalOperator: 'AND', required: true },
      { id: 'short-flow', left: { type: 'CMF', parameters: { period: 20 } }, comparator: 'LESS_THAN', right: -0.05, logicalOperator: 'AND' },
      { id: 'short-volume', left: { type: 'VOLUME' }, comparator: 'GREATER_THAN', right: { type: 'VOLUME_SMA', parameters: { period: 20, factor: 1.5 } } },
    ],
    exitConditions: [{ id: 'short-exit', left: { type: 'PRICE' }, comparator: 'CROSSES_ABOVE', right: { type: 'PSAR', parameters: { step: 0.02, max: 0.2 } } }],
  },
  action: { type: 'BUY', orderType: 'MARKET', quantityType: 'VOLATILITY_RISK_PCT', quantityValue: 1, leverage: 2 },
  riskParameters: {
    atrPeriod: 21, stopLossAtrMultiple: 1.5, takeProfitRMultiple: 2.5, trailingStopAtrMultiple: 3,
    maxDailyDrawdownPct: 4, maxPortfolioLossPct: 20, maxConsecutiveLosses: 5, maxPositionSizeUSD: 50_000, breakEvenTriggerPct: 1.2, leverage: 2,
  },
  filters: [{ id: 'hours', sessions: ['LONDON'], daysOfWeek: [1, 2, 3, 4, 5], minVolatilityATR: 0.1, maxVolatilityATR: 5, volumeFilterMinSMA: 0.5 }],
  logicGates: [{ id: 'gate', operator: 'WEIGHTED_SCORE', threshold: 2 }],
  webhooks: [{ id: 'alert', channel: 'DISCORD', triggerEvents: ['ORDER_FILLED'] }],
}

const plain = (value: unknown) => JSON.parse(JSON.stringify(value))
const state = () => useBuilderStore.getState()
const compiled = () => plain(state().strategyDSL)

function load(strategy: StrategyDSL = maximal) {
  useBuilderStore.setState(useBuilderStore.getInitialState())
  state().loadStrategyIntoCanvas(structuredClone(strategy))
  state().compileGraphToDSL()
}

test('a maximal strategy survives the canvas, layout, undo and redo unchanged', () => {
  assert.ok(StrategyDSLSchema.safeParse(maximal).success)
  load()
  assert.deepEqual(compiled(), maximal)
  state().autoLayoutNodes()
  state().onNodesChange([{ id: 'exec-1', type: 'position', position: { x: 5, y: 5 } }])
  state().compileGraphToDSL()
  assert.deepEqual(compiled(), maximal)

  const risk = state().nodes.find(node => node.type === 'riskNode')!
  state().updateNodeData(risk.id, { dslRisk: { ...risk.data.dslRisk, stopLossAtrMultiple: 2 } })
  assert.deepEqual(compiled(), { ...maximal, riskParameters: { ...maximal.riskParameters, stopLossAtrMultiple: 2 } })
  state().undo()
  assert.deepEqual(compiled(), maximal)
  state().redo()
  assert.equal(compiled().riskParameters.stopLossAtrMultiple, 2)
  assert.deepEqual(state().validateGraph().errors, [])
})

test('every preset is executable and returns from the canvas unchanged', () => {
  for (const preset of Object.values(builderPresets) as StrategyDSL[]) {
    assert.equal(auditCompiledStrategy(preset), undefined, preset.name)
    assert.equal(paperStrategyError(preset), undefined, preset.name)
    load(preset)
    assert.deepEqual(compiled(), plain(preset))
    assert.deepEqual(state().validateGraph(), { isValid: true, warnings: [], errors: [] })
  }
})

test('deleting a rule keeps the rest connected and keeps the remaining OR groups', () => {
  load({ ...maximal, logicGates: undefined, webhooks: undefined })
  const stoch = state().nodes.find(node => node.data.dslCondition?.id === 'stoch')!
  state().removeNodes([stoch.id])
  const { entryConditions, oppositeSide, riskParameters } = compiled()
  assert.deepEqual(entryConditions.map((rule: { id: string; logicalOperator?: string }) => [rule.id, rule.logicalOperator]),
    [['trend', 'AND'], ['squeeze', 'OR'], ['pattern', undefined]])
  assert.deepEqual(oppositeSide, maximal.oppositeSide)
  assert.deepEqual(riskParameters, maximal.riskParameters)
  state().undo()
  assert.deepEqual(compiled().entryConditions, maximal.entryConditions)
})

test('the delete key removes one node in one undo step', () => {
  load()
  const node = state().nodes.find(({ data }) => data.dslCondition?.id === 'short-flow')!
  const edges = state().edges.filter(edge => edge.source === node.id || edge.target === node.id)
  const depth = state().historyIndex
  state().onEdgesChange(edges.map(edge => ({ id: edge.id, type: 'remove' as const })))
  state().onNodesChange([{ id: node.id, type: 'remove' }])
  assert.equal(state().historyIndex, depth + 1)
  assert.deepEqual(compiled().oppositeSide.entryConditions.map((rule: { id: string }) => rule.id), ['short-trend', 'short-volume'])
  assert.deepEqual(compiled().riskParameters, maximal.riskParameters)
  state().undo()
  assert.deepEqual(compiled(), maximal)
})

test('changing a stop replaces its unit and leaves the other distances alone', () => {
  load()
  state().mutateCurrentStrategy({ stopLoss: 2 })
  const { stopLossAtrMultiple: _, ...rest } = maximal.riskParameters
  assert.deepEqual(compiled().riskParameters, { ...rest, stopLossPercentage: 2 })
  assert.deepEqual(compiled().oppositeSide, maximal.oppositeSide)
  state().setTimeframe('1h')
  assert.deepEqual(compiled().oppositeSide, maximal.oppositeSide)
})

test('validation explains conflicting and incomplete advanced settings', () => {
  load({ ...maximal, logicGates: [{ id: 'gate', operator: 'WEIGHTED_SCORE', threshold: 3 }], riskParameters: { stopLossPercentage: 2, stopLossAtrMultiple: 1 } })
  const { errors } = state().validateGraph()
  assert.ok(errors.some(error => error.includes('percentage or an ATR multiple')))
  assert.ok(errors.some(error => error.includes('only 2 rules are scored')))
  assert.equal(conditionRoleLabel('OPPOSITE ENTRY CONDITIONS', 'BUY'), 'SHORT ENTRY CONDITION')
  assert.equal(conditionRoleLabel('OPPOSITE EXIT CONDITIONS', 'SELL'), 'LONG EXIT CONDITION')
  assert.deepEqual(riskDistances(maximal.riskParameters), { stop: '1.5× ATR(21)', target: '2.5R', trailing: '3× ATR(21)', ratio: 2.5 })
})

test('a request is dropped when the strategy changes meanwhile, and a question survives a rate limit', async t => {
  useBuilderStore.setState(useBuilderStore.getInitialState())
  assert.equal(state().aiModel, 'groq-gpt-120b')
  const pendingStrategy = { draft: 'Buy when RSI is below 30', missing: 'market' }
  const answers = [
    () => Response.json({ status: 'NEEDS_CLARIFICATION', clarificationMessage: 'Which market?', pendingStrategy }),
    () => Response.json({ error: 'Too many AI requests.' }, { status: 429, headers: { 'Retry-After': '30' } }),
    () => {
      state().setAllocation(12)
      return Response.json({ status: 'SUCCESS', strategy: maximal })
    },
  ]
  const bodies: { pendingStrategy?: unknown; currentStrategy?: unknown }[] = []
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    return answers.shift()!()
  })
  assert.equal(await state().executeFullEndToEndBuild('Buy when RSI is below 30'), false)
  assert.equal(await state().executeFullEndToEndBuild('BTC/USDT'), false)
  assert.match(state().chatHistory.at(-1)!.content, /Too many AI requests\. Try again in 30 seconds/)
  assert.equal(await state().executeFullEndToEndBuild('BTC/USDT'), false)
  assert.deepEqual(bodies[2].pendingStrategy, pendingStrategy)
  assert.ok(bodies[2].currentStrategy)
  assert.match(state().chatHistory.at(-1)!.content, /your version was kept/)
  assert.equal(state().strategyDSL?.action.quantityValue, 12)
  assert.equal(state().buildupPipelineStage, 0)
})

test('chat commands never swallow a strategy description', () => {
  assert.deepEqual(parseBacktestCommand('Backtest over 180 days with $50k capital and 0.05% taker fee'), { capital: 50_000, days: 180, feeRate: 0.05 })
  assert.deepEqual(parseBacktestCommand('re-run with $25,000 and 0.1% slippage'), { capital: 25_000, slippage: 0.1 })
  assert.equal(parseBacktestCommand('Backtest ETH over 90 days when 20 EMA crosses above 50 EMA'), undefined)
  assert.equal(isOptimizeCommand('Optimize this strategy'), true)
  assert.equal(isOptimizeCommand('Buy BTC when RSI is below 30 and optimize it'), false)
  assert.match(describeBuildFailure(503, undefined, null), /busy or unavailable/)
  assert.equal(openClarification([{ role: 'assistant', content: '', metadata: { pendingStrategy: { draft: 'x', missing: 'side' } } },
    { role: 'assistant', content: '', metadata: { completesBuild: true } }]), undefined)
})

const crossing: StrategyDSL = {
  name: 'Cross', description: '', instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }], timeframe: '1h',
  entryConditions: [{ id: 'up', left: { type: 'EMA', parameters: { period: 8 } }, comparator: 'CROSSES_ABOVE', right: { type: 'EMA', parameters: { period: 21 } } }],
  oppositeSide: { entryConditions: [{ id: 'down', left: { type: 'EMA', parameters: { period: 8 } }, comparator: 'CROSSES_BELOW', right: { type: 'EMA', parameters: { period: 21 } } }] },
  action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 50 },
  riskParameters: { stopLossAtrMultiple: 2, takeProfitRMultiple: 2 },
}

test('the optimizer tunes the strategy it was given and keeps the later candles out of the choice', async () => {
  const market = simulatedMarket(crossing)
  const result = runGeneticOptimization(crossing, 'SHARPE', 4, 20, market)
  const genes = tunableGenes(crossing)
  assert.deepEqual(genes.map(gene => gene.label), ['EMA period', 'EMA period', 'Stop ATR×', 'Target R'])
  assert.equal(genes[0].paths.length, 2)

  const { strategy } = result.bestChromosome
  const [left, right] = [strategy.entryConditions[0].left, strategy.entryConditions[0].right as typeof strategy.entryConditions[0]['left']]
  assert.ok(left.parameters!.period < right.parameters!.period)
  assert.equal(strategy.oppositeSide!.entryConditions[0].left.parameters!.period, left.parameters!.period)
  assert.equal(strategy.riskParameters.stopLossPercentage, undefined)
  assert.ok(strategy.riskParameters.stopLossAtrMultiple! > 0)
  assert.ok(result.bestChromosome.metrics.score >= result.topCandidates.at(-1)!.metrics.score)

  const [early, late] = splitHistoricalMarket(market, 0.7)
  assert.equal(early.bars.at(-1)!.timestamp + intervalMs['1h'], late.visible[0].timestamp)
  assert.equal(result.period.splitAt, late.first)
  // Rewriting the later candles changes the held-back result and nothing about the choice.
  const bars = market.bars.map(bar => bar.timestamp < late.first ? bar : { ...bar, open: 100, high: 101, low: 99, close: 100 })
  const again = runGeneticOptimization(crossing, 'SHARPE', 4, 20, { ...market, bars, visible: bars })
  const choice = ({ topCandidates }: typeof result) => topCandidates.map(({ genes: values, metrics }) => [values, metrics])
  assert.deepEqual(choice(again), choice(result))
  assert.equal(runGeneticOptimization(crossing, 'SHARPE', 1).dataSource, 'SIMULATED')

  const grid = await measureSensitivity(crossing, { capital: 10_000, days: 90, feeRate: 0, slippage: 0, benchmark: '' }, new AbortController().signal, market)
  assert.equal(grid.rows.flatMap(row => row.cells).filter(cell => cell.isCurrent).length, 1)
})

test('resampling needs enough trades and the shown period is the tested one', () => {
  const { trades } = runLocalBacktest(crossing, generateMockData(90, 60_000, '1h'), 10_000)
  assert.equal(bootstrapTrades({ trades: trades.slice(0, 5) }, 10_000), undefined)
  const { returns, histogram } = bootstrapTrades({ trades }, 10_000)!
  assert.ok(returns.p1 <= returns.p5 && returns.p5 <= returns.p50 && returns.p50 <= returns.p95)
  assert.equal(histogram.reduce((sum, bin) => sum + bin.count, 0), 1_000)
  const history = { source: 'Binance Spot' as const, from: 0, candleCount: 1, timeframe: '5m' as const, feeRate: 0, slippage: 0, benchmark: '', requestedDays: 90 }
  assert.equal(testedPeriod({ ...history, through: 90 * intervalMs['1d'] }), '90 days')
  assert.equal(testedPeriod({ ...history, through: 69.4 * intervalMs['1d'] }), '69 of 90 days')
})

function resample(bars: OHLCV[], size: number): OHLCV[] {
  const first = bars.findIndex(bar => bar.timestamp % (size * intervalMs['15m']) === 0)
  return Array.from({ length: Math.floor((bars.length - first) / size) }, (_, index) => {
    const part = bars.slice(first + index * size, first + (index + 1) * size)
    return {
      ...part[0], close: part.at(-1)!.close, high: Math.max(...part.map(bar => bar.high)), low: Math.min(...part.map(bar => bar.low)),
      volume: part.reduce((sum, bar) => sum + bar.volume, 0),
    }
  })
}

const everyIndicator: StrategyDSL = {
  ...crossing, name: 'Every indicator', timeframe: '15m',
  entryConditions: (['WMA', 'HMA', 'DEMA', 'TEMA', 'RSI', 'MACD_HISTOGRAM', 'KELTNER_UPPER', 'BOLLINGER_PERCENT_B', 'SUPERTREND', 'STOCHASTIC_D', 'STOCH_RSI_D',
    'ADX', 'PLUS_DI', 'CCI', 'OBV', 'WILLIAMS_R', 'MFI', 'CMF', 'ZSCORE', 'SLOPE', 'ATR_PERCENT', 'ATR_PERCENTILE', 'BOLLINGER_WIDTH_PERCENTILE', 'CHOPPINESS',
    'AROON_UP', 'PSAR', 'CHANDELIER_SHORT', 'SESSION_VWAP', 'ICHIMOKU_SENKOU_A', 'DONCHIAN_MIDDLE', 'CHANGE_PCT', 'HIGHEST'] as const).map((type, index) => ({
    id: type, left: { type }, comparator: 'GREATER_THAN' as const, right: { type, offset: 1 }, ...(index % 4 === 3 ? { logicalOperator: 'OR' as const } : {}),
  })),
  exitConditions: [
    { id: 'd', left: { type: 'RSI_DIVERGENCE' }, comparator: 'EQUAL', right: -1, logicalOperator: 'OR' },
    { id: 'e', left: { type: 'BEARISH_ENGULFING' }, comparator: 'EQUAL', right: 1, logicalOperator: 'OR' },
    { id: 'h', left: { type: 'SHOOTING_STAR' }, comparator: 'EQUAL', right: 1, logicalOperator: 'OR' },
    { id: 't', left: { type: 'TIME_SINCE_ENTRY' }, comparator: 'GREATER_THAN', right: 14_400 },
  ],
  oppositeSide: { entryConditions: [{ id: 'k', left: { type: 'PRICE' }, comparator: 'CROSSES_BELOW', right: { type: 'KELTNER_LOWER' } }] },
  riskParameters: {
    stopLossPercentage: 2, maxDailyDrawdownPct: 3,
    takeProfitLadder: [{ targetPercentage: 0.5, allocationPercentage: 40, moveToBreakEven: true }, { targetPercentage: 1, allocationPercentage: 30, trailingStopPct: 0.5 }],
  },
}

const limitShort: StrategyDSL = {
  ...crossing, name: 'Limit short', oppositeSide: undefined, timeframe: '15m',
  action: { type: 'SELL', orderType: 'LIMIT', limitPriceOffsetPct: 0.1, quantityType: 'FIXED_USD', quantityValue: 2_000 },
  riskParameters: { stopLossPercentage: 1, trailingStopPercentage: 0.7, takeProfitPercentage: 2, breakEvenTriggerPct: 0.5 },
}

// Shorter averages than `maximal`, so that 18 days of candles warm them up.
const scored: StrategyDSL = {
  ...maximal, name: 'Scored',
  entryConditions: [{ ...maximal.entryConditions[0], right: { type: 'EMA', timeframe: '4h', parameters: { period: 12 } }, left: { ...maximal.entryConditions[0].left, parameters: { period: 5 } } }, ...maximal.entryConditions.slice(1)],
  filters: [{ ...maximal.filters![0], sessions: ['LONDON', 'NEW_YORK'] }],
  logicGates: [{ id: 'gate', operator: 'WEIGHTED_SCORE', threshold: 1 }],
}

const python = spawnSync('python3', ['-c', 'import zoneinfo; zoneinfo.ZoneInfo("Europe/London")']).status === 0
const harness = `
import json, sys
data = json.load(sys.stdin)
scope = {"__name__": "exported"}
exec(compile(data["code"], "strategy.py", "exec"), scope)
rules, trader = scope["Rules"](data["frames"]), scope["PaperTrader"](10000, log=lambda text: None)
for index in range(len(rules.bars) - 1):
    trader.step(rules, index)
print(json.dumps({"trades": trader.trades, "signals": [rules.signal(index, {}) for index in range(len(rules.bars))]}))`

test('the exported Python script makes the same trades as the backtester', { skip: !python && 'Python 3.9 is not installed' }, () => {
  const candles = generateMockData(18, 3_000, '15m', 0.05)
  const frames = { '15m': candles, '4h': resample(candles, 16) }
  const wire = (bars: OHLCV[]) => bars.map(({ timestamp: t, open: o, high: h, low: l, close: c, volume: v }) => ({ t, o, h, l, c, v }))
  const { bollinger_squeeze, supertrend_reversal, scored_momentum } = builderPresets
  for (const strategy of [everyIndicator, limitShort, scored, bollinger_squeeze, supertrend_reversal, scored_momentum].map(item => ({ ...item, timeframe: '15m' } as StrategyDSL))) {
    const expected = runLocalBacktest(strategy, candles, 10_000, strategy.action.leverage ?? 1, 0.05, 0.03, 'Spot', frames)
    assert.equal(expected.executionIssue, undefined)
    const run = spawnSync('python3', ['-I', '-c', harness], {
      input: JSON.stringify({ code: generatePythonCCXT(strategy), frames: { '15m': wire(candles), '4h': wire(frames['4h']) } }), encoding: 'utf8', maxBuffer: 1e8,
    })
    assert.equal(run.status, 0, run.stderr)
    const actual = JSON.parse(run.stdout) as { trades: { side: number; entry: number; exit: number; qty: number; reason: string }[]; signals: number[] }
    const evaluator = createStrategyEvaluator(strategy, candles, frames)
    assert.deepEqual(actual.signals, candles.map((_, index) => evaluator.signal(index, {}) ?? 0), strategy.name)
    const summary = (side: number, entry: number, exit: number, qty: number, reason: string) => [side, entry.toPrecision(9), exit.toPrecision(9), qty.toPrecision(7), reason].join(' ')
    // The script stops before the last candle, where a backtest closes whatever is still open.
    const last = candles.at(-1)!.date
    const wanted = expected.trades.filter(trade => trade.exitDate !== last)
      .map(trade => summary(trade.side === 'BUY_LONG' ? 1 : -1, trade.entryPrice, trade.exitPrice, trade.qty, trade.reason))
    assert.ok(wanted.length > 0, `${strategy.name} made no trades`)
    assert.deepEqual(actual.trades.map(trade => summary(trade.side, trade.entry, trade.exit, trade.qty, trade.reason)), wanted, strategy.name)
  }
})

test('generated code carries the advanced rules or says what is missing', () => {
  const pine = generatePineScriptV5(maximal)
  assert.match(pine, /strategy\.entry\("Long"/)
  assert.match(pine, /strategy\.entry\("Short"/)
  assert.match(pine, /1\.5 \* riskAtr/)
  assert.match(pine, /riskAtr = ta\.atr\(21\)/)
  assert.match(pine, /2\.5 \* stopNow/)
  assert.match(pine, /longRules = r1 and \(r2 \? 1 : 0\) \+ \(r3 \? 1 : 0\) \+ \(r4 \? 1 : 0\) >= 2/)
  assert.match(pine, /request\.security\(syminfo\.tickerid, "240"/)
  assert.match(pine, /NOT EXPORTED: the 4% daily drawdown halt/)

  const divergence = generatePineScriptV5({ ...crossing, exitConditions: [{ id: 'd', left: { type: 'RSI_DIVERGENCE' }, comparator: 'EQUAL', right: -1 }] })
  assert.match(divergence, /NOT EXPORTED: the RSI_DIVERGENCE indicator/)
  assert.doesNotMatch(divergence, /strategy\.entry/)
  const unsupported = generatePythonCCXT({ ...crossing, entryConditions: [{ id: 'f', left: { type: 'FUNDING_RATE' }, comparator: 'GREATER_THAN', right: 0 }] })
  assert.match(unsupported, /NOT EXPORTED: the FUNDING_RATE indicator/)
  assert.match(unsupported, /raise SystemExit/)
  assert.doesNotMatch(unsupported, /PaperTrader/)

  assert.match(generateNodeMonitor(maximal), /NOT EXPORTED: entry rules/)
  const yaml = generateYaml(maximal)
  for (const field of ['oppositeSide:', 'stopLossAtrMultiple: 1.5', 'takeProfitRMultiple: 2.5', 'required: true', 'atrPeriod: 21']) assert.ok(yaml.includes(field), field)
})
