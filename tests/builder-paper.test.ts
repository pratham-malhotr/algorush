import assert from 'node:assert/strict'
import test from 'node:test'
import { createCandleEvaluator, type OHLCV } from '../src/lib/backtester/engine'
import { intervalMs, latestCloseTime } from '../src/lib/paper/market'
import { addStrategyDetail, compilePlainEnglish } from '../src/lib/parser/plainEnglish'
import { auditCompiledStrategy } from '../src/lib/parser/strategyAudit'
import { usePaperTradingStore } from '../src/store/usePaperTradingStore'
import type { Condition, StrategyDSL } from '../src/lib/types/strategy'

function compile(prompt: string, current?: StrategyDSL) {
  const result = compilePlainEnglish(prompt, current)
  assert.ok('strategy' in result, 'clarification' in result ? result.clarification : undefined)
  return result
}

test('plain English preserves nested Boolean groups, units, decimal risk, and exit conjunctions', () => {
  const { strategy } = compile(
    'Buy Bitcoin on 15-minute candles when (RSI(14) crosses below 30 or 20 EMA crosses above 50 EMA) ' +
    'and volume is above 1.5x 20-bar average volume. Exit when RSI rises above 65 and price closes below EMA(20). ' +
    'Use $2,500, a 2% stop loss and a 4.5% take profit.',
  )
  assert.equal(strategy.timeframe, '15m')
  assert.equal(strategy.action.quantityValue, 2500)
  assert.equal(strategy.action.quantityType, 'FIXED_USD')
  assert.equal(strategy.riskParameters.takeProfitPercentage, 4.5)
  assert.deepEqual(strategy.entryConditions.map(rule => [rule.left.type, rule.logicalOperator]), [
    ['RSI', 'AND'], ['VOLUME', 'OR'], ['EMA', 'AND'], ['VOLUME', 'AND'],
  ])
  assert.equal(strategy.exitConditions?.[0].logicalOperator, 'AND')
  assert.equal(strategy.exitConditions?.[0].comparator, 'CROSSES_ABOVE')
  assert.equal(strategy.exitConditions?.[1].comparator, 'LESS_THAN')
  assert.deepEqual(strategy.entryConditions[1].right, { type: 'VOLUME_SMA', timeframe: undefined, parameters: { period: 20, factor: 1.5 } })
})

test('a follow-up changes only the requested fields and retains the actual quote currency', () => {
  const { strategy } = compile('Short ETH/USDC on 5m when RSI crosses below 40. Exit after 2 hours. Use $500 and a 2.5% stop loss.')
  const edited = compile('Change the stop loss to 3%.', strategy).strategy
  assert.deepEqual(edited.instruments, [{ symbol: 'ETH/USDC', assetClass: 'CRYPTO' }])
  assert.deepEqual(edited.action, strategy.action)
  assert.deepEqual(edited.entryConditions, strategy.entryConditions)
  assert.deepEqual(edited.exitConditions, strategy.exitConditions)
  assert.equal(edited.riskParameters.stopLossPercentage, 3)
  assert.equal(edited.exitConditions?.[0].right, 7200)
})

test('the compiler asks instead of inventing conditions or accepting an incomplete Boolean expression', () => {
  assert.ok('clarification' in compilePlainEnglish('Build me a BTC strategy.'))
  assert.ok('clarification' in compilePlainEnglish('Buy BTC when RSI is above 40 and the market is friendly.'))
  assert.ok('clarification' in compilePlainEnglish('Buy BTC when RSI is below 103.'))
})

function candle(timestamp: number, close: number): OHLCV {
  return { timestamp, date: new Date(timestamp).toISOString(), open: close, high: close, low: close, close, volume: 50 }
}

test('higher timeframe signals use only data closed at the evaluation time', () => {
  const minute = intervalMs['1m']
  const base = [candle(0, 10), candle(minute, 10), candle(2 * minute, 10)]
  const threeMinute = [candle(-3 * minute, 10), candle(0, 20)]
  const cross: Condition = {
    id: 'cross', left: { type: 'PRICE', timeframe: '3m' }, comparator: 'CROSSES_ABOVE', right: 15,
  }
  const evaluate = createCandleEvaluator('1m', base, { '3m': threeMinute })
  assert.equal(evaluate([cross], 1), false)
  assert.equal(evaluate([cross], 2), true)
  assert.equal(evaluate([{ ...cross, left: { type: 'RSI', parameters: { period: 14 } } }], 2), false)
})

test('paper fills require a fresh market print and a matching closed candle, and stay attached to their strategy', t => {
  const minute = intervalMs['1m']
  const closeTime = latestCloseTime('1m', Date.now())
  const now = closeTime + 10_000
  t.mock.method(Date, 'now', () => now)
  usePaperTradingStore.setState(usePaperTradingStore.getInitialState())
  const { deployStrategy, applyMarketUpdate, haltAllTrading } = usePaperTradingStore.getState()
  const long = compile('Buy BTC on 1m when price is above 90. Use $250 and a 2% stop loss.').strategy
  const short = compile('Short BTC on 1m when price is above 90. Use $300 and a 4% stop loss.').strategy
  const falseSignal = compile('Buy BTC on 1m when price is below 10. Use $250.').strategy
  for (const strategy of [long, short, falseSignal]) deployStrategy(strategy, { validate: true })
  const bars = { '1m': [candle(closeTime - 2 * minute, 100), candle(closeTime - minute, 100)] }

  applyMarketUpdate('BTC/USDT', { id: 1, price: 101, timestamp: now - 20_000 }, bars)
  applyMarketUpdate('BTC/USDT', { id: 2, price: 101, timestamp: now + 1 }, {})
  assert.equal(usePaperTradingStore.getState().trades.length, 0)

  const entry = { id: 3, price: 100.010001, timestamp: now + 10 }
  applyMarketUpdate('BTC/USDT', entry, bars)
  applyMarketUpdate('BTC/USDT', entry, bars)
  const running = usePaperTradingStore.getState()
  assert.equal(running.trades.length, 2)
  assert.equal(running.positions.length, 2)
  assert.equal(running.balance, 99450)
  assert.ok(running.trades.every(trade => trade.marketTradeId === entry.id && trade.price === entry.price))
  const closed = { id: 4, price: 96, timestamp: now + 20 }
  applyMarketUpdate('BTC/USDT', closed, {})
  assert.equal(usePaperTradingStore.getState().positions[0].side, 'SHORT')
  assert.equal(usePaperTradingStore.getState().trades[0].strategyId, running.positions.find(p => p.side === 'LONG')?.strategyId)

  haltAllTrading()
  assert.equal(usePaperTradingStore.getState().positions.length, 1)
  applyMarketUpdate('BTC/USDT', { id: 5, price: 95, timestamp: now + 30 }, {})
  const halted = usePaperTradingStore.getState()
  assert.equal(halted.positions.length, 0)
  assert.equal(halted.trades[0].type, 'BUY')
  assert.equal(halted.pendingHalt, false)
  assert.ok(halted.activeStrategies.every(active => active.status === 'STOPPED'))
})

test('a standalone time exit uses the first fresh trade after the elapsed interval', t => {
  const minute = intervalMs['1m']
  const closeTime = latestCloseTime('1m', Date.now())
  let now = closeTime + 10_000
  t.mock.method(Date, 'now', () => now)
  usePaperTradingStore.setState(usePaperTradingStore.getInitialState())
  const { deployStrategy, applyMarketUpdate } = usePaperTradingStore.getState()
  deployStrategy(compile('Buy BTC on 1m when price is above 90. Exit after 10 seconds. Use $250.').strategy, { validate: true })
  applyMarketUpdate('BTC/USDT', { id: 1, price: 100, timestamp: ++now }, {
    '1m': [candle(closeTime - 2 * minute, 100), candle(closeTime - minute, 100)],
  })
  now += 9_999
  applyMarketUpdate('BTC/USDT', { id: 2, price: 101, timestamp: now }, {})
  assert.equal(usePaperTradingStore.getState().positions.length, 1)
  applyMarketUpdate('BTC/USDT', { id: 3, price: 102, timestamp: ++now }, {})
  assert.equal(usePaperTradingStore.getState().positions.length, 0)
  assert.equal(usePaperTradingStore.getState().trades[0].price, 102)
})

test('unsupported qualifiers and conflicting requested values require clarification', () => {
  for (const prompt of [
    'Buy BTC on 10-minute candles when price is above $90.',
    'Buy BTC only during weekends when RSI is below 40.',
    'Buy BTC using margin when price is above $90.',
    'Buy BTC when price is above $90. Use a 2% stop loss and a 5% stop loss.',
  ]) {
    assert.ok('clarification' in compilePlainEnglish(prompt), prompt)
  }
})

test('compiled strategies are audited for contradictory signals and margin constraints', () => {
  const contradictory = compile('Buy BTC when RSI is above 70 and RSI is below 30. Use a 2% stop loss.').strategy
  assert.match(auditCompiledStrategy(contradictory) ?? '', /incompatible thresholds/)
  const separate = compile('Buy BTC when RSI is above 70 or RSI is below 30. Use a 2% stop loss.').strategy
  assert.equal(auditCompiledStrategy(separate), undefined)
  const impossibleStop = compile('Buy BTC with 50x leverage when RSI is below 30. Use a 3% stop loss.').strategy
  assert.match(auditCompiledStrategy(impossibleStop) ?? '', /margin-loss threshold/)
})

test('clarification answers fill the missing field while preserving the rest of the draft', () => {
  const initial = 'Buy when RSI crosses above 30. Exit when RSI exceeds 70.'
  const first = compilePlainEnglish(initial)
  assert.ok('clarification' in first)
  assert.equal(first.missing, 'market')
  const draft = addStrategyDetail(initial, 'ETH/USDC', first.missing)
  assert.ok(draft)
  const { strategy } = compile(draft)
  assert.equal(strategy.instruments[0].symbol, 'ETH/USDC')
  assert.equal(strategy.entryConditions[0].comparator, 'CROSSES_ABOVE')
  assert.equal(strategy.exitConditions?.[0].right, 70)
})
