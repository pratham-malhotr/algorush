import assert from 'node:assert/strict'
import test from 'node:test'
import { loadHistoricalMarket, simulateHistoricalMarket } from '../src/lib/builder/backtestHistory'
import { intervalMs } from '../src/lib/paper/market'
import type { StrategyDSL, Timeframe } from '../src/lib/types/strategy'
import { useBuilderStore } from '../src/store/useBuilderStore'

const strategy: StrategyDSL = {
  id: 'multi-timeframe',
  name: 'Multi-timeframe breakout',
  description: 'Trade a breakout with confirmed higher-timeframe trend.',
  instruments: [{ symbol: 'ETH/USDC', assetClass: 'CRYPTO' }],
  timeframe: '15m',
  entryConditions: [
    {
      id: 'trend',
      left: { type: 'EMA', timeframe: '1h', source: 'hlc3', offset: 2, parameters: { period: 20 } },
      comparator: 'GREATER_THAN_OR_EQUAL',
      right: { type: 'EMA', timeframe: '1h', source: 'hlc3', parameters: { period: 50 } },
      logicalOperator: 'OR',
    },
    {
      id: 'breakout',
      left: { type: 'PRICE', source: 'high' },
      comparator: 'CROSSES_ABOVE',
      right: { type: 'DONCHIAN_HIGH', parameters: { period: 20 } },
    },
  ],
  exitConditions: [{ id: 'close', left: { type: 'TIME_SINCE_ENTRY' }, comparator: 'GREATER_THAN_OR_EQUAL', right: 3600 }],
  action: { type: 'BUY', orderType: 'LIMIT', quantityType: 'FIXED_USD', quantityValue: 750, limitPriceOffsetPct: 0.5 },
  riskParameters: {
    stopLossPercentage: 2,
    maxDailyDrawdownPct: 3,
    takeProfitLadder: [{ targetPercentage: 4, allocationPercentage: 60, moveToBreakEven: true }],
  },
  filters: [{ id: 'session', sessions: ['LONDON'], daysOfWeek: [1, 2, 3, 4, 5] }],
  logicGates: [{ id: 'gate', operator: 'ANY_TRUE' }],
  webhooks: [{ id: 'alert', channel: 'DISCORD', triggerEvents: ['ORDER_FILLED'] }],
}

test('loading and editing a strategy preserves the full executable definition', () => {
  useBuilderStore.setState(useBuilderStore.getInitialState())
  const store = useBuilderStore.getState()
  store.loadStrategyIntoCanvas(strategy)
  const canonical = useBuilderStore.getState().strategyDSL
  assert.deepEqual(canonical, strategy)
  store.onNodesChange([{ type: 'select', id: 'entry-1', selected: true }])
  assert.equal(useBuilderStore.getState().strategyDSL, canonical)

  store.updateNodeData('entry-2', { dslCondition: { ...strategy.entryConditions[1], comparator: 'GREATER_THAN' } })
  assert.deepEqual(useBuilderStore.getState().strategyDSL, {
    ...strategy,
    entryConditions: [strategy.entryConditions[0], { ...strategy.entryConditions[1], comparator: 'GREATER_THAN' }],
  })
  store.undo()
  assert.deepEqual(useBuilderStore.getState().strategyDSL, canonical)
})

test('graph round trips preserve empty optional blocks and anonymous filters and notifications', () => {
  const strategies: StrategyDSL[] = [
    { ...strategy, exitConditions: [], logicGates: [], filters: [], webhooks: [] },
    {
      ...strategy,
      timeframe: undefined,
      exitConditions: undefined,
      logicGates: undefined,
      filters: [{ sessions: ['OVERLAP'], daysOfWeek: [1, 2, 3, 4, 5], volumeFilterMinSMA: 2 }],
      webhooks: [{ channel: 'DISCORD', triggerEvents: ['ORDER_FILLED'] }],
    },
  ]
  for (const draft of strategies) {
    useBuilderStore.setState(useBuilderStore.getInitialState())
    const store = useBuilderStore.getState()
    store.loadStrategyIntoCanvas(draft)
    store.compileGraphToDSL()
    assert.deepEqual(
      JSON.parse(JSON.stringify(useBuilderStore.getState().strategyDSL)),
      JSON.parse(JSON.stringify(draft)),
    )
    if (draft.timeframe === undefined) {
      store.setTimeframe('15m')
      assert.equal(useBuilderStore.getState().strategyDSL?.timeframe, '15m')
    }
  }
})

test('strategy history pages real candles with warmup, consistent boundaries, and benchmark coverage', async t => {
  const now = Date.UTC(2026, 10, 30, 12, 7)
  t.mock.method(Date, 'now', () => now)
  const requests: Array<{ symbol: string; frame: string; limit: number; before: number }> = []
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const query = new URL(input, 'http://localhost').searchParams
    const symbol = query.get('symbol')!
    const frame = query.get('interval')! as Timeframe
    const limit = Number(query.get('limit'))
    const before = Number(query.get('before'))
    requests.push({ symbol, frame, limit, before })
    assert.equal(query.get('source'), 'binance_spot')
    return Response.json({
      source: 'binance_spot',
      candles: Array.from({ length: limit }, (_, index) => {
        const timestamp = before - (limit - index) * intervalMs[frame]
        const close = 100 + ((timestamp / intervalMs[frame]) % 1000) / 100
        return { timestamp, date: new Date(timestamp).toISOString(), open: close, high: close + 1, low: close - 1, close, volume: 50 }
      }),
    })
  })
  const config = { capital: 20_000, days: 15, feeRate: 0.5, slippage: 0, benchmark: 'BTC/USDT' }
  const market = await loadHistoricalMarket(strategy, config, new AbortController().signal)
  const result = simulateHistoricalMarket(strategy, config, market)
  assert.equal(result.history.candleCount, 15 * 96)
  assert.equal(result.history.through, Date.UTC(2026, 10, 30, 12))
  assert.equal(result.history.through - result.history.from, 15 * intervalMs['1d'])
  assert.equal(result.history.feeRate, 0.5)
  assert.equal(result.history.slippage, 0)
  assert.equal(result.history.benchmark, 'BTC/USDT')
  assert.ok(requests.some(request => request.symbol === 'ETH/USDC' && request.frame === '1h' && request.limit > 15 * 24))
  assert.equal(requests.filter(request => request.symbol === 'ETH/USDC' && request.frame === '15m').length, 2)
  assert.ok(requests.every(request => request.limit <= 1000))
})

test('generation keeps the strategy when Binance history is unavailable', async t => {
  useBuilderStore.setState(useBuilderStore.getInitialState())
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    if (input === '/api/parse-strategy') {
      return Response.json({ status: 'SUCCESS', strategy, isAi: false, modelUsed: 'Plain English compiler' })
    }
    return Response.json({ error: 'Unavailable' }, { status: 503 })
  })
  assert.equal(await useBuilderStore.getState().executeFullEndToEndBuild('Build my breakout strategy'), true)
  const state = useBuilderStore.getState()
  assert.deepEqual(state.strategyDSL, strategy)
  assert.equal(state.backtestResult, null)
  assert.equal(state.isBacktesting, false)
  assert.match(state.lastBuildupReport?.reasoning ?? '', /Historical simulation unavailable/)
})
