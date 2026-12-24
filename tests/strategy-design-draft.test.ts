import assert from 'node:assert/strict'
import test from 'node:test'
import { designFallback } from '../src/lib/parser/designDraft'
import { auditCompiledStrategy } from '../src/lib/parser/strategyAudit'

const draft = 'Design a long-only BTC/USDT breakout strategy on 15m with a 4h trend filter, volume confirmation, a timed exit, a 2% stop loss, and $400 position size. Choose the indicator periods and thresholds.'

test('delegated design fallback preserves execution constraints and discloses selected rules', () => {
  const result = designFallback(draft, { breakoutPeriod: 40 })
  assert.ok(result)
  const { strategy, assumptions } = result
  assert.equal(auditCompiledStrategy(strategy), undefined)
  assert.deepEqual([strategy.instruments[0].symbol, strategy.timeframe, strategy.action.type, strategy.action.quantityValue,
    strategy.riskParameters.stopLossPercentage], ['BTC/USDT', '15m', 'BUY', 400, 2])
  assert.deepEqual(strategy.entryConditions.map(({ left, comparator }) => [left.type, left.timeframe ?? null, comparator]),
    [['PRICE', null, 'CROSSES_ABOVE'], ['EMA', '4h', 'GREATER_THAN'], ['VOLUME', null, 'GREATER_THAN']])
  assert.deepEqual(strategy.entryConditions[0].right, { type: 'DONCHIAN_HIGH', timeframe: undefined, parameters: { period: 40 } })
  assert.deepEqual(strategy.entryConditions[2].right, { type: 'VOLUME_SMA', timeframe: undefined, offset: 1, parameters: { period: 20, factor: 1.5 } })
  assert.equal(strategy.exitConditions?.[0].right, 14_400)
  assert.ok(assumptions.some(assumption => assumption.includes('preceding 40 candles')))
  assert.ok(assumptions.some(assumption => assumption.includes('after 4 hours')))
})

test('short breakout reverses both directions and bounds learned periods', () => {
  const result = designFallback('Build a short ETH/USDC breakout strategy on 30m with a higher timeframe trend filter, a timed exit after 3 hours, a 2.5% stop loss, and $1,250.50 position size. Pick the lookbacks.', { breakoutPeriod: 501 })
  assert.ok(result)
  const { strategy, assumptions } = result
  assert.equal(auditCompiledStrategy(strategy), undefined)
  assert.equal(strategy.instruments[0].symbol, 'ETH/USDC')
  assert.deepEqual(strategy.entryConditions[0].right, { type: 'DONCHIAN_LOW', timeframe: undefined, parameters: { period: 20 } })
  assert.deepEqual(strategy.entryConditions.map(({ comparator, left }) => [comparator, left.timeframe ?? null]),
    [['CROSSES_BELOW', null], ['LESS_THAN', '1h']])
  assert.equal(strategy.action.quantityValue, 1250.50)
  assert.equal(strategy.exitConditions?.[0].right, 10_800)
  assert.ok(!assumptions.some(assumption => assumption.includes('Exit after')))
})

test('fallback declines explicit indicator rules, unknown constraints, and missing delegation', () => {
  for (const text of [
    draft.replace('4h trend filter', '4h EMA(19) trend filter'),
    draft.replace('volume confirmation', 'volume confirmation and a London session filter'),
    draft.replace('breakout strategy', '50-bar breakout strategy'),
    draft.replace('BTC/USDT', 'ETH/BTC'),
    draft.replace(' Choose the indicator periods and thresholds.', ''),
    draft.replace('a 2% stop loss', 'a 2% stop loss and a 4% stop loss'),
  ]) assert.equal(designFallback(text, { breakoutPeriod: 35 }), undefined, text)
})
