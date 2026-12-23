import assert from 'node:assert/strict'
import test from 'node:test'
import { builderLearningHints, getBuilderLearningStorage, learnBuilderLessons, learnBuilderOutcome, readBuilderLearning } from '../src/lib/builder/learning'
import { intervalMs } from '../src/lib/paper/market'
import type { StrategyDSL, Timeframe } from '../src/lib/types/strategy'
import { useBuilderStore } from '../src/store/useBuilderStore'

function memoryStorage() {
  const items = new Map<string, string>()
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value) },
  }
}

const scope = { symbol: 'BTC/USDT', timeframe: '15m', side: 'BUY' } as const

function breakout(period: number, suppressEntries = false): StrategyDSL {
  return {
    name: 'Learned breakout',
    description: 'Description stays in the draft.',
    instruments: [{ symbol: scope.symbol, assetClass: 'CRYPTO' }],
    timeframe: scope.timeframe,
    entryConditions: [
      {
        id: 'breakout', left: { type: 'PRICE' }, comparator: 'CROSSES_ABOVE',
        right: { type: 'DONCHIAN_HIGH', parameters: { period } },
      },
      ...(suppressEntries ? [{ id: 'blocked', left: { type: 'PRICE' }, comparator: 'LESS_THAN', right: 0 }] as const : []),
    ],
    exitConditions: [{ id: 'elapsed', left: { type: 'TIME_SINCE_ENTRY' }, comparator: 'GREATER_THAN_OR_EQUAL', right: 900 }],
    action: { type: 'BUY', quantityType: 'FIXED_USD', quantityValue: 456 },
    riskParameters: { stopLossPercentage: 2 },
  }
}

test('learning data rejects unknown fields and values, remains bounded, and uses exact scope matches', () => {
  const memory = readBuilderLearning({
    version: 1,
    lessons: ['OFFSET_RANGE', 'OFFSET_RANGE', 'invalid free text', 'TIMER_SHAPE'],
    patterns: [
      { ...scope, breakoutPeriod: 5000 },
      { ...scope, timeframe: '99s', breakoutPeriod: 20 },
      { ...scope, symbol: 'BTC/USDT\nwait', breakoutPeriod: 20 },
      { ...scope, breakoutPeriod: 35, rawPrompt: 'must not survive', quantityValue: 456, profit: 500 },
      ...Array.from({ length: 40 }, (_, index) => ({ ...scope, symbol: `T${index}/USDT`, breakoutPeriod: 20 })),
    ],
  })
  assert.deepEqual(memory.lessons, ['OFFSET_RANGE', 'TIMER_SHAPE'])
  assert.equal(memory.patterns.length, 16)
  assert.deepEqual(memory.patterns[0], { ...scope, breakoutPeriod: 35 })
  assert.equal(builderLearningHints(memory, scope).breakoutPeriod, 35)
  assert.match(builderLearningHints(memory, scope).hint, /only when the user leaves/)
  assert.equal(builderLearningHints(memory, { ...scope, side: 'SELL' }).breakoutPeriod, undefined)
  assert.equal(builderLearningHints(memory, { ...scope, timeframe: '1h' }).breakoutPeriod, undefined)
  assert.equal(builderLearningHints(memory, { symbol: scope.symbol, timeframe: scope.timeframe }).breakoutPeriod, undefined)
  assert.deepEqual(readBuilderLearning({ ...memory, version: 2 }), { version: 1, lessons: [], patterns: [] })
})

test('persisted lessons are scoped to account and recover cleanly from missing or oversized storage', () => {
  const storage = memoryStorage()
  const alice = getBuilderLearningStorage('Alice@Example.com', storage)
  const bob = getBuilderLearningStorage('bob@example.com', storage)
  const guest = getBuilderLearningStorage(null, storage)
  alice.update(memory => learnBuilderLessons(memory, ['TIMER_SHAPE']))
  bob.update(memory => learnBuilderLessons(memory, ['INVALID_RULE']))
  assert.deepEqual(getBuilderLearningStorage(' alice@example.com ', storage).read().lessons, ['TIMER_SHAPE'])
  assert.deepEqual(bob.read().lessons, ['INVALID_RULE'])
  assert.deepEqual(guest.read().lessons, [])
  const [key] = storage.items.keys()
  storage.setItem(key, ' '.repeat(5_000) + JSON.stringify({ version: 1, lessons: ['OFFSET_RANGE'] }))
  assert.deepEqual(alice.read().lessons, [])
  const blocked = getBuilderLearningStorage('alice@example.com', {
    getItem() { throw new Error('Storage disabled') },
    setItem() { throw new Error('Storage disabled') },
  })
  assert.deepEqual(blocked.read().lessons, [])
  assert.doesNotThrow(() => blocked.update(memory => learnBuilderLessons(memory, ['OFFSET_RANGE'])))
})

test('repeat builder requests reuse typed lessons and filled breakout periods, preferring a verified correction', async t => {
  const storage = memoryStorage()
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage } })
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  t.mock.method(Date, 'now', () => Date.UTC(2026, 10, 30, 12, 7))
  useBuilderStore.setState(useBuilderStore.getInitialState())
  const builder = useBuilderStore.getState()
  builder.setBacktestConfig({ days: 2, benchmark: scope.symbol })

  const requests: unknown[] = []
  const responses = [
    { status: 'NEEDS_CLARIFICATION', clarificationMessage: 'Check the offset.', learningFeedback: ['OFFSET_RANGE', 'untrusted text'] },
    { status: 'SUCCESS', strategy: breakout(70, true) },
    { status: 'SUCCESS', strategy: breakout(20) },
    { status: 'SUCCESS', strategy: breakout(35) },
    { status: 'SUCCESS', strategy: breakout(50) },
    { status: 'NEEDS_CLARIFICATION', clarificationMessage: 'Add an entry.' },
  ]
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input === '/api/parse-strategy') {
      const payload = JSON.parse(String(init?.body))
      requests.push(payload.builderLearning)
      return Response.json(responses.shift())
    }
    const query = new URL(input, 'http://localhost').searchParams
    const frame = query.get('interval')! as Timeframe
    const limit = Number(query.get('limit'))
    const before = Number(query.get('before'))
    return Response.json({
      source: 'binance_spot',
      candles: Array.from({ length: limit }, (_, index) => {
        const timestamp = before - (limit - index) * intervalMs[frame]
        const close = 100 + (timestamp / intervalMs[frame]) % 80
        return { timestamp, date: new Date(timestamp).toISOString(), open: close, high: close + 0.2, low: close - 0.2, close, volume: 50 }
      }),
    })
  })
  assert.equal(await builder.executeFullEndToEndBuild('Check a breakout with private prompt details'), false)
  assert.equal(await builder.executeFullEndToEndBuild('Run a breakout draft with no entry matches'), true)
  assert.equal(useBuilderStore.getState().backtestResult?.trades.length, 0)
  assert.equal(await builder.executeFullEndToEndBuild('Build a 20-bar breakout'), true)
  const { backtestResult: result, backtestHistory: history } = useBuilderStore.getState()
  assert.ok(result?.trades.length)
  assert.ok(history)
  const intrabar = breakout(20)
  intrabar.entryConditions[0].left.source = 'high'
  const empty = readBuilderLearning(undefined)
  assert.equal(learnBuilderOutcome(empty, intrabar, { ...result, history }), empty)
  assert.equal(await builder.executeFullEndToEndBuild('Change the Donchian period to 35'), true)
  assert.ok(useBuilderStore.getState().backtestResult?.trades.length)
  assert.equal(await builder.executeFullEndToEndBuild('Generate another draft with a 50-bar breakout'), true)
  assert.ok(useBuilderStore.getState().backtestResult?.trades.length)
  assert.equal(await builder.executeFullEndToEndBuild('Check my breakout draft'), false)
  assert.deepEqual(requests, [
    { version: 1, lessons: [], patterns: [] },
    { version: 1, lessons: ['OFFSET_RANGE'], patterns: [] },
    { version: 1, lessons: ['OFFSET_RANGE'], patterns: [] },
    { version: 1, lessons: ['OFFSET_RANGE'], patterns: [{ ...scope, breakoutPeriod: 20 }] },
    { version: 1, lessons: ['OFFSET_RANGE'], patterns: [{ ...scope, breakoutPeriod: 35, corrected: true }] },
    { version: 1, lessons: ['OFFSET_RANGE'], patterns: [{ ...scope, breakoutPeriod: 35, corrected: true }] },
  ])
  const storedText = [...storage.items.values()].join('')
  assert.doesNotMatch(storedText, /private prompt|Description stays|quantity|456|pnl/i)
})
