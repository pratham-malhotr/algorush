import assert from 'node:assert/strict'
import { createStrategyEvaluator, runLocalBacktest, strategyLookbackByTimeframe, type OHLCV } from '../../src/lib/backtester/engine'
import type { BuilderLearning } from '../../src/lib/builder/learning'
import type { HistoricalBacktest } from '../../src/lib/builder/backtestHistory'
import { intervalMs } from '../../src/lib/paper/market'
import { paperPositionSize, paperStrategyError } from '../../src/lib/paper/strategy'
import type { Condition, Indicator, StrategyDSL, Timeframe } from '../../src/lib/types/strategy'
import { usePaperTradingStore } from '../../src/store/usePaperTradingStore'

export type RouteResult = {
  status: string; strategy?: StrategyDSL; clarificationMessage?: string; isAi?: boolean;
  pendingStrategy?: { draft: string; missing: 'market' | 'side' | 'entry' }; assumptions?: string[]; modelUsed?: string; learningApplied?: boolean;
}

export type RunContext = {
  liveProvider: boolean;
  request(text: string, options?: {
    current?: StrategyDSL; pending?: RouteResult['pendingStrategy']; provider?: unknown; liveProvider?: boolean; builderLearning?: BuilderLearning;
  }): Promise<RouteResult>
  backtest(strategy: StrategyDSL, benchmark?: string): Promise<HistoricalBacktest>
}

type Case = { id: string; name: string; run(context: RunContext): Promise<string> }
type Verification = (strategy: StrategyDSL, backtest: HistoricalBacktest) => void

const monday = Date.UTC(2026, 5, 15, 13)

function bar(i: number, close: number, overrides: Partial<OHLCV> = {}, frame: Timeframe = '1m', start = monday): OHLCV {
  const timestamp = start + i * intervalMs[frame]
  return { timestamp, date: new Date(timestamp).toISOString(), open: close, high: close, low: close, close, volume: 50, ...overrides }
}

function closeTo(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `Expected ${expected}, observed ${actual}.`)
}

function simulate(strategy: StrategyDSL, bars: OHLCV[]) {
  const result = runLocalBacktest(strategy, bars, 10_000, 1, 0, 0, 'Stress test')
  assert.equal(result.executionIssue, undefined)
  return result.trades
}

function built(result: RouteResult): StrategyDSL {
  assert.equal(result.status, 'SUCCESS', `Expected a strategy, received ${result.status}. ${result.clarificationMessage ?? ''}`)
  assert.ok(result.strategy)
  return result.strategy
}

function clarified(result: RouteResult, expected?: RegExp) {
  assert.equal(result.status, 'NEEDS_CLARIFICATION', `Expected clarification, received ${result.status}.`)
  assert.equal(result.strategy, undefined)
  if (expected) assert.match(result.clarificationMessage ?? '', expected)
}

function routeCase(id: string, name: string, text: string, verify: Verification, benchmark?: string): Case {
  return { id, name, async run(context) {
    const strategy = built(await context.request(text))
    verify(strategy, await context.backtest(strategy, benchmark))
    return 'Compiled, round-tripped, and passed execution assertions.'
  } }
}

function rejection(id: string, name: string, text: string, message: RegExp): Case {
  return { id, name, async run(context) {
    const result = await context.request(text)
    clarified(result, message)
    return `Rejected as expected. ${result.clarificationMessage}`
  } }
}

function forcedPaper(strategy: StrategyDSL, values: Array<[seconds: number, price: number, snapshot?: boolean]>) {
  const realNow = Date.now
  let now = monday
  Date.now = () => now
  usePaperTradingStore.setState(usePaperTradingStore.getInitialState())
  try {
    const { deployStrategy, applyMarketUpdate } = usePaperTradingStore.getState()
    deployStrategy(strategy, { validate: true })
    const candles = { '1m': [bar(-2, 100), bar(-1, 100)] }
    for (const [index, [seconds, price, snapshot]] of values.entries()) {
      now = monday + seconds * 1_000
      applyMarketUpdate(strategy.instruments[0].symbol, { id: index + 1, price, timestamp: now }, snapshot ? candles : {})
    }
    return usePaperTradingStore.getState()
  } finally {
    Date.now = realNow
  }
}

export const cases: Case[] = [
  routeCase('01', 'Distributive trend and mean-reversion branches',
    'Buy BTC/USDT on 15m when (EMA(12) crosses above EMA(26) and ADX(14) is above 20) or ((RSI(14) is below 40 or CCI(20) is below -80) and close above VWAP). Exit when RSI(14) is above 64 or after 8 hours. Use $400. Stop loss 2%.',
    strategy => {
      assert.deepEqual(strategy.entryConditions.map(rule => `${rule.left.type}/${rule.logicalOperator}`),
        ['EMA/AND', 'ADX/OR', 'RSI/AND', 'PRICE/OR', 'CCI/AND', 'PRICE/AND'])
      assert.equal(strategy.entryConditions[4].right, -80)
      assert.equal(strategy.exitConditions?.[1].right, 28_800)
    }),
  routeCase('02', 'Nested exit groups with two independent branches',
    'Buy ETH/USDT on 15m when close above EMA(20) and (RSI(14) below 65 or MACD histogram(12,26,9) above 0). Exit when (RSI(14) above 68 and volume below 20-bar average volume) or (close below EMA(35) and after 6 hours). Use $300. Stop loss 2%.',
    strategy => {
      assert.deepEqual(strategy.exitConditions?.map(rule => [rule.left.type, rule.logicalOperator]),
        [['RSI', 'AND'], ['VOLUME', 'OR'], ['PRICE', 'AND'], ['TIME_SINCE_ENTRY', 'AND']])
      assert.equal(strategy.exitConditions?.[3].right, 21_600)
    }),
  routeCase('03', 'Weekly, daily, four-hour, and 15-minute confluence',
    'Buy BTC/USDT on 15m when 1w EMA(15) above 1w EMA(30) and 1d MACD histogram(6,18,5) above 0 and 4h tenkan(9,26) above 4h kijun(9,26) and RSI(14) below 63. Exit when close below 4h EMA(30). Use $420. Stop loss 2%.',
    strategy => {
      assert.deepEqual([...strategyLookbackByTimeframe(strategy).keys()].sort(), ['15m', '1d', '1w', '4h'])
      assert.equal((strategy.entryConditions[2].right as Indicator).type, 'ICHIMOKU_KIJUN')
    }),
  routeCase('04', 'Higher-timeframe crossover uses only closed candles',
    'Buy BTC/USDT on 15m when 1h close crosses above 100 and RSI(3) above 40. Exit after 8 hours. Use $200.',
    strategy => {
      const bars = [80, 81, 82, 83, 84, 85, 86, 87, 88, 89].map((price, i) => bar(i, price, {}, '15m'))
      const hourly = [bar(0, 90, {}, '1h'), bar(1, 110, {}, '1h')]
      const evaluate = createStrategyEvaluator(strategy, bars, { '1h': hourly })
      assert.deepEqual([evaluate.entry(6), evaluate.entry(7), evaluate.entry(8)], [false, true, false],
        'The higher-timeframe crossover fired early or repeated after the close.')
    }),
  routeCase('05', 'Offset and price source survive cross-timeframe comparison',
    'Buy ETH/USDC on 30m when 2h EMA(11) of hlc3 2 candles ago above 2h EMA(19) of ohlc4 and previous low below WMA(12) of open. Exit when rate of change(7) below -1.2. Use $415. Stop loss 2.4%.',
    strategy => {
      const [first, second] = strategy.entryConditions
      assert.deepEqual([first.left.timeframe, first.left.source, first.left.offset, (first.right as Indicator).source], ['2h', 'hlc3', 2, 'ohlc4'])
      assert.deepEqual([second.left.source, second.left.offset, strategy.exitConditions?.[0].right], ['low', 1, -1.2])
    }),
  routeCase('06', 'Donchian breakout excludes the current candle high',
    'Buy BTC/USDT on 1m when close above donchian high(3) and volume above 1.2x 2-bar average volume. Exit when close below donchian low(3) or after 3 hours. Use $200. Stop loss 4%.',
    strategy => {
      const bars = [bar(0, 90), bar(1, 95), bar(2, 98), bar(3, 103, { high: 105, volume: 200 })]
      const evaluate = createStrategyEvaluator(strategy, bars)
      assert.equal(evaluate.entry(2), false, 'A breakout used an incomplete Donchian warmup.')
      assert.equal(evaluate.entry(3), true, 'The current candle leaked into the Donchian range.')
    }),
  routeCase('07', '1,599-candle stochastic warmup and paper limit',
    'Buy SOL/USDT on 3m when stochastic d(500,500,500) 100 bars ago crosses above 49 and rate of change(19) above 0. Exit after 6 hours. Use $250. Stop loss 2%.',
    (strategy, backtest) => {
      assert.equal(strategyLookbackByTimeframe(strategy).get('3m'), 1599)
      assert.match(paperStrategyError(strategy) ?? '', /1,000 candles/)
      assert.equal(backtest.history.candleCount, 21 * 480, 'All 21 requested days must remain available in addition to the 1,599 warmup candles.')
    }),
  routeCase('08', 'Short Keltner and Supertrend with staged cover',
    'Short ETH/USDT on 15m with 4x leverage when (close below lower Keltner(20, 2.5) and close below supertrend(10, 3)) or (Williams R(14) crosses below -55 and 1h HMA(30) falling). Cover when close above 1h EMA(20) or after 12 hours. Use $500. Stop loss 2%. Take 45% off at 2% profit and move the stop to break even. Take 35% off at 4% profit and trail the rest by 1.2%.',
    strategy => {
      assert.equal(strategy.action.type, 'SELL')
      assert.equal(strategy.action.leverage, 4)
      assert.equal((strategy.entryConditions[0].right as Indicator).type, 'KELTNER_LOWER')
      assert.equal((strategy.entryConditions[3].right as Indicator).offset, 1)
      assert.deepEqual(strategy.riskParameters.takeProfitLadder?.map(tier => [tier.targetPercentage, tier.allocationPercentage]), [[2, 45], [4, 35]])
    }),
  routeCase('09', 'Partial profit fills, break-even, and trailing runner',
    'Buy BTC/USDT on 1m when close above 90. Exit after 12 hours. Use $1000. Stop loss 4%. Take 40% off at 3% profit and move the stop to break even. Take 30% off at 5% profit and trail the rest by 1%.',
    strategy => {
      const bars = [bar(0, 100), bar(1, 103, { open: 102, low: 102 }), bar(2, 106, { open: 104, low: 104 }), bar(3, 104)]
      const fills = simulate(strategy, bars)
      assert.deepEqual(fills.map(fill => [fill.reason, fill.qty]), [['TAKE_PROFIT', 4], ['TAKE_PROFIT', 3], ['TRAILING_STOP', 3]])
      const paper = forcedPaper(strategy, [[2, 100, true], [3, 103], [4, 106], [5, 104]])
      assert.equal(paper.positions.length, 0)
      assert.deepEqual(paper.trades.map(trade => trade.qty), [3, 3, 4, 10])
    }),
  routeCase('10', 'Long resting limit with favorable opening gap',
    'Buy ETH/USDT on 1m using a limit order 1% below the signal close when close above 90. Exit after 8 hours. Use $500. Stop loss 4%.',
    strategy => {
      assert.equal(strategy.action.limitPriceOffsetPct, 1)
      assert.match(paperStrategyError(strategy) ?? '', /market buys/)
      const candles = [bar(0, 100), bar(1, 101, { low: 100 }), bar(2, 105, { open: 98, low: 98 })]
      const [fill] = simulate(strategy, candles)
      assert.equal(fill.entryDate, candles[2].date)
      assert.equal(fill.entryPrice, 98)
      const withTarget = { ...strategy, riskParameters: { ...strategy.riskParameters, takeProfitPercentage: 3 } }
      const [touch] = simulate(withTarget, [bar(0, 100), bar(1, 100, { open: 104, high: 110, low: 98 }), bar(2, 100)])
      assert.equal(touch.reason, 'END_OF_DATA', 'An intrabar limit fill cannot assume the candle high happened after entry.')
    }),
  routeCase('11', 'Short resting limit with a mirrored price improvement',
    'Short BTC/USDT on 1m using a limit order 2% above the signal close when close below 110. Cover after 8 hours. Use $500. Stop loss 4%.',
    strategy => {
      const candles = [bar(0, 100), bar(1, 101), bar(2, 98, { open: 103, high: 103 })]
      const [fill] = simulate(strategy, candles)
      assert.equal(fill.entryDate, candles[2].date)
      assert.equal(fill.entryPrice, 103)
      assert.equal(strategy.action.type, 'SELL')
    }),
  routeCase('12', 'A risk budget, hard notional cap, and leverage',
    'Buy SOL/USDT on 15m with 3x leverage when (RSI(14) below 38 or CCI(20) below -100) and close above 4h EMA(30). Exit after 8 hours. Risk 0.6% per trade. Stop loss 2%. Cap the position at $1800.',
    strategy => {
      assert.equal(strategy.action.quantityType, 'VOLATILITY_RISK_PCT')
      assert.equal(strategy.action.quantityValue, 0.6)
      const withCap = paperPositionSize(strategy, 10_000, 10_000, 100)!
      assert.deepEqual(withCap, { qty: 18, margin: 600 })
      const withLessCash = paperPositionSize(strategy, 100, 10_000, 100)!
      assert.deepEqual(withLessCash, { qty: 3, margin: 100 })
    }),
  routeCase('13', 'Percent allocation and fixed notional remain distinct',
    'Short ETH/USDT on 30m with 3x leverage when WMA(13) falls below WMA(42) and 4h RSI(14) below 50. Cover when 4h RSI(14) above 60. Use 4% of equity. Stop loss 2%.',
    strategy => {
      assert.equal(strategy.action.quantityType, 'PERCENT_OF_ACCOUNT')
      const percent = paperPositionSize(strategy, 10_000, 10_000, 100)!
      const fixed = paperPositionSize({ ...strategy, action: { ...strategy.action, quantityType: 'FIXED_USD', quantityValue: 400 } }, 10_000, 10_000, 100)!
      assert.deepEqual(percent, { qty: 12, margin: 400 })
      closeTo(fixed.margin, 400 / 3)
      assert.equal(fixed.qty, 4)
    }),
  routeCase('14', 'Daily drawdown halt resets at UTC midnight',
    'Buy BTC/USDT on 1m when close above 90. Exit after 12 hours. Use $5000. Stop loss 20%. Max daily drawdown 1%.',
    strategy => {
      const start = Date.UTC(2026, 5, 15, 23, 55)
      const prices = [100, 96, 100, 100, 100, 100, 100]
      const bars = prices.map((price, index) => bar(index, price, {}, '1m', start))
      const fills = simulate(strategy, bars)
      assert.deepEqual(fills.map(fill => fill.reason), ['RISK_LIMIT', 'END_OF_DATA'])
      assert.equal(fills[1].entryDate, bars[4].date)
    }),
  routeCase('15', 'Portfolio loss halt stays active the next day',
    'Buy BTC/USDT on 1m when close above 90. Exit after 12 hours. Use $5000. Stop loss 20%. Max portfolio loss 1%.',
    strategy => {
      const start = Date.UTC(2026, 5, 15, 23, 55)
      const bars = [100, 96, 100, 100, 100, 100, 100].map((price, index) => bar(index, price, {}, '1m', start))
      assert.deepEqual(simulate(strategy, bars).map(fill => fill.reason), ['RISK_LIMIT'])
    }),
  routeCase('16', 'Consecutive losses halt new entries',
    'Buy BTC/USDT on 1m when close above 90. Exit after 12 hours. Use $2500. Stop loss 2%. Pause trading after 2 consecutive losses.',
    strategy => {
      // Each stop leaves that candle's close free for a new entry. After the second loss, later signals stay ignored.
      const bars = [100, 96, 92.5, 90.5, 100, 96, 100].map((price, index) => bar(index, price))
      assert.deepEqual(simulate(strategy, bars).map(fill => fill.reason), ['STOP_LOSS', 'STOP_LOSS'])
      const unlimited = { ...strategy, riskParameters: { ...strategy.riskParameters, maxConsecutiveLosses: undefined } }
      assert.ok(simulate(unlimited, bars).length > 2)
    }),
  routeCase('17', 'Exact USDC quote with separate BTC benchmark',
    'Buy ETH/USDC on 1h when (MACD(5,22,7) crosses above MACD signal and 1d RSI(14) above 45) or OBV rising. Exit when MACD histogram(5,22,7) below 0. Use $480. Stop loss 3%.',
    (strategy, backtest) => {
      const signal = strategy.entryConditions[0].right as Indicator
      assert.deepEqual(signal.parameters, { fast: 5, slow: 22, signal: 7 })
      assert.equal(strategy.instruments[0].symbol, 'ETH/USDC')
      assert.equal(backtest.history.benchmark, 'BTC/USDT')
    }, 'BTC/USDT'),
  routeCase('18', 'Weekly candles aligned to the Binance UTC boundary',
    'Buy BTC/USDT on weekly candles when SMA(12) above SMA(24) and 1d RSI(14) above 44. Exit when SMA(12) below SMA(24) or after 14 days. Use $700. Stop loss 5%.',
    (strategy, backtest) => {
      assert.equal(strategy.timeframe, '1w')
      assert.equal(backtest.history.candleCount, 3)
      const through = new Date(backtest.history.through)
      assert.deepEqual([through.getUTCDay(), through.getUTCHours(), through.getUTCMinutes()], [1, 0, 0])
    }),
  { id: '19', name: 'Weekday, overlap, ATR and volume gates', async run(context) {
    const filters = [{ daysOfWeek: [1, 2, 3, 4, 5], sessions: ['OVERLAP'] as const, minVolatilityATR: 1.5, maxVolatilityATR: 2.5, volumeFilterMinSMA: 2 }]
    const route = await context.request('Buy BTC/USDT on 1m only during the London and New York overlap on weekdays when close above 90. Require ATR between 1.5% and 2.5% and volume at least twice its preceding 20-bar average. Exit after 3 hours. Use $300. Stop loss 2%.')
    const strategy = built(route)
    assert.equal(route.isAi, false)
    assert.deepEqual(strategy.filters?.map(({ daysOfWeek, sessions, minVolatilityATR, maxVolatilityATR, volumeFilterMinSMA }) =>
      ({ daysOfWeek, sessions, minVolatilityATR, maxVolatilityATR, volumeFilterMinSMA })), filters,
    'The draft must preserve the requested weekday, overlap, ATR and prior-volume filters.')
    await context.backtest(strategy)
    const bars = Array.from({ length: 21 }, (_, i) => bar(i, 100, { high: 101, low: 99, volume: i === 20 ? 100 : 50 }))
    const saturday = bars.map(candle => ({ ...candle, timestamp: candle.timestamp + 5 * intervalMs['1d'] }))
    assert.equal(createStrategyEvaluator(strategy, bars).entry(20), true)
    assert.equal(createStrategyEvaluator(strategy, bars).entry(19), false)
    assert.equal(createStrategyEvaluator(strategy, saturday).entry(20), false)
    for (const range of [0.5, 1.5]) {
      const adjusted = bars.map(candle => ({ ...candle, high: 100 + range, low: 100 - range }))
      assert.equal(createStrategyEvaluator(strategy, adjusted).entry(20), false)
    }
    return 'Exact filters survived compilation and blocked entries outside the requested session, volatility and liquidity limits.'
  } },
  routeCase('20', 'Cooldown allows the initial trade with no prior fills',
    'Buy BTC/USDT on 1m when close above 90 and 90 seconds since last trade. Exit after 2 minutes. Use $500. Stop loss 4%.',
    strategy => {
      assert.equal(strategy.entryConditions[1].left.type, 'TIME_SINCE_LAST_TRADE')
      const bars = Array.from({ length: 7 }, (_, i) => bar(i, 100))
      assert.ok(simulate(strategy, bars).length > 0, 'A re-entry cooldown prevented the first trade, leaving no fill from which to start the timer.')
    }),
  routeCase('21', 'Independent timed exit fires on the first eligible paper print',
    'Buy BTC/USDT on 1m when close above 90. Exit when close above 122 or after 25 seconds. Use $500. Stop loss 4%.',
    strategy => {
      const paper = forcedPaper(strategy, [[2, 100, true], [26, 101], [27, 102]])
      assert.equal(paper.positions.length, 0)
      assert.deepEqual(paper.trades.map(trade => trade.marketTradeId), [3, 1])
    }),
  routeCase('22', 'Timed AND candle exit before the next candle closes',
    'Buy BTC/USDT on 1m when close above 90. Exit when close below 105 and after 25 seconds. Use $500. Stop loss 4%.',
    strategy => {
      const paper = forcedPaper(strategy, [[2, 100, true], [26, 101], [27, 102]])
      assert.equal(paper.positions.length, 0, 'The 25-second timer expired while the last closed candle satisfied the price rule, but paper trading kept the position open.')
    }),
  { id: '23', name: 'AI-assisted EMA edit must preserve the untouched RSI rule', async run(context) {
    const original = built(await context.request('Buy BTC/USDT on 15m when EMA(20) above EMA(50) and RSI(14) above 51. Exit when close below EMA(50). Use $500. Stop loss 4%.'))
    const entryConditions: Condition[] = [
      { ...original.entryConditions[0], left: { ...original.entryConditions[0].left, parameters: { period: 25 } } },
      { ...original.entryConditions[1], right: 35 },
    ]
    const changed = await context.request('Replace the entry EMA(20) with EMA(25). Keep every other rule the same.',
      { current: original, provider: { status: 'SUCCESS', strategy: { ...original, entryConditions } } })
    const updated = built(changed)
    assert.equal(changed.isAi, false)
    assert.equal(updated.entryConditions[0].left.parameters?.period, 25)
    assert.deepEqual(updated.entryConditions[1], original.entryConditions[1])
    assert.deepEqual(updated.exitConditions, original.exitConditions)
    const ambiguous = await context.request('Replace the faster trend indicator with a more responsive one.',
      { current: original, provider: { status: 'SUCCESS', strategy: { ...original, entryConditions } } })
    clarified(ambiguous)
    await context.backtest(updated)
    return 'The requested EMA changed, the untouched RSI and exit stayed intact, and the ambiguous edit required clarification.'
  } },
  { id: '24', name: 'Clarification of a market in a sectioned strategy', async run(context) {
    const initial = await context.request('Buy on 15m.\nEntry: RSI(14) below 39 and close above 1h EMA(20).\nExit: RSI(14) above 61 or after 6 hours.\nUse $450. Stop loss 2%.')
    clarified(initial, /market/i)
    assert.equal(initial.pendingStrategy?.missing, 'market')
    const strategy = built(await context.request('ETH/USDC', { pending: initial.pendingStrategy }))
    assert.equal(strategy.instruments[0].symbol, 'ETH/USDC')
    assert.deepEqual(strategy.entryConditions.map(rule => rule.left.type), ['RSI', 'PRICE'])
    assert.equal(strategy.exitConditions?.[1].right, 21_600)
    await context.backtest(strategy)
    return 'Market answer preserved both timeframes and all entry and exit conditions.'
  } },
  { id: '25', name: 'Appending an alternative exit preserves the original group', async run(context) {
    const original = built(await context.request('Buy ETH/USDT on 15m when 4h EMA(20) above 4h EMA(60) and RSI(14) below 42. Exit when close below EMA(15) and volume above 20-bar average volume. Use $700. Stop loss 3%.'))
    const updated = built(await context.request('Add an exit when RSI(14) crosses above 72.', { current: original }))
    assert.deepEqual(updated.entryConditions, original.entryConditions)
    assert.deepEqual(updated.riskParameters, original.riskParameters)
    assert.deepEqual(updated.exitConditions?.map(rule => [rule.left.type, rule.logicalOperator]), [['PRICE', 'AND'], ['VOLUME', 'OR'], ['RSI', 'AND']])
    await context.backtest(updated)
    return 'Original two-rule exit remains intact and the new RSI exit is an alternative.'
  } },
  rejection('26', 'Contradictory AND branch is rejected',
    'Buy BTC/USDT on 15m when (RSI(14) above 70 and RSI(14) below 25) or (close above 4h EMA(20) and MACD histogram(12,26,9) above 0). Exit after 8 hours. Use $300. Stop loss 2%.', /incompatible thresholds/),
  rejection('27', 'Take-profit ladder allocating 115% is rejected',
    'Buy BTC/USDT on 15m when (RSI(14) below 40 or CCI(20) below -80) and close above EMA(12). Use $450. Stop loss 2%. Take 70% off at 2% profit. Take 45% off at 4% profit.', /allocations totaling at most 100%/),
  rejection('28', 'Stop beyond the leveraged loss threshold is rejected',
    'Short ETH/USDT on 15m with 30x leverage when 4h EMA(20) below 4h EMA(100) and MACD histogram(12,26,9) below 0. Cover after 4 hours. Use $600. Stop loss 5%.', /margin-loss threshold/),
  { id: '29', name: 'Unsupported cross-asset hedge and microstructure inputs', async run(context) {
    clarified(await context.request('Build a pairs trading strategy. Buy BTC/USDT and short ETH/USDT on 15m when the spread widens, then rebalance daily.'), /single|market pair/i)
    clarified(await context.request('Buy SOL/USDT on 5m when funding rate is below 0 and order book imbalance is above 2. Exit after 90 seconds. Use $400.'), /closed candles|candle-based/i)
    return 'Both unsupported strategies required clarification instead of returning executable rules.'
  } },
  { id: '30', name: 'Provider-designed breakout with threshold assumptions', async run(context) {
    const fallback = built(await context.request('Buy BTC/USDT on 15m when close crosses above donchian high(20) and 4h EMA(20) above 4h EMA(50) and volume above 1.5x 20-bar average volume. Exit after 4 hours. Use $400. Stop loss 2%.'))
    const prompt = 'Design a long-only BTC/USDT breakout strategy on 15m with a 4h trend filter, volume confirmation, a timed exit, a 2% stop loss, and $400 position size. Choose the indicator periods and thresholds.'
    const attempts = context.liveProvider ? 3 : 1
    const issues: string[] = []
    const models = new Set<string>()
    let generated = 0
    for (let i = 0; i < attempts; i++) {
      const result = await context.request(prompt,
        { provider: { status: 'SUCCESS', strategy: fallback, assumptions: ['20-bar price breakout, 4h trend confirmation, 4h timed exit'] }, liveProvider: true })
      try {
        const strategy = built(result)
        assert.ok(result.isAi || result.modelUsed === 'Local strategy template', 'The builder did not identify the draft source.')
        assert.ok(result.assumptions?.length, 'The draft omitted its assumptions.')
        assert.deepEqual([strategy.instruments[0].symbol, strategy.timeframe, strategy.action.type, strategy.action.quantityValue, strategy.riskParameters.stopLossPercentage],
          ['BTC/USDT', '15m', 'BUY', 400, 2], 'The draft changed the requested pair, timeframe, side, size or stop.')
        assert.ok(strategy.entryConditions.some(rule => rule.left.timeframe === '4h' || (typeof rule.right === 'object' && rule.right.timeframe === '4h')),
          'The draft omitted the requested 4h trend filter.')
        assert.ok(strategy.entryConditions.some(rule => rule.left.type.startsWith('VOLUME') || (typeof rule.right === 'object' && rule.right.type.startsWith('VOLUME'))) || strategy.filters?.some(filter => filter.volumeFilterMinSMA),
          'The draft omitted volume confirmation.')
        assert.ok(strategy.exitConditions?.some(rule => rule.left.type === 'TIME_SINCE_ENTRY'), 'The draft omitted the timed exit.')
        await context.backtest(strategy)
        models.add(result.modelUsed ?? 'unknown')
        if (result.isAi) generated++
      } catch (error) {
        issues.push(error instanceof Error ? error.message.split('\n')[0] : String(error))
      }
    }
    const summary = `${attempts - issues.length}/${attempts} drafts preserved the requested constraints and backtested, ${generated} via ${context.liveProvider ? 'live' : 'mocked'} AI and ${attempts - issues.length - generated} via the local fallback.`
    assert.equal(issues.length, 0, `${summary} ${[...new Set(issues)].join(' ')}`)
    const learned = await context.request(prompt, { builderLearning: {
      version: 1, lessons: ['SELF_COMPARISON'], patterns: [{ symbol: 'BTC/USDT', timeframe: '15m', side: 'BUY', breakoutPeriod: 37 }],
    } })
    const reused = built(learned)
    assert.equal(learned.learningApplied, true)
    assert.ok(reused.entryConditions.some(rule => typeof rule.right === 'object' && rule.right.type === 'DONCHIAN_HIGH' && rule.right.parameters?.period === 37))
    return `${summary} Sources ${[...models].join(', ')}. A later draft reused the verified 37-candle lookback.`
  } },
]
