import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { NextRequest } from 'next/server'
import { POST as CONNECT } from '../src/app/api/exchange-connections/route'
import { POST as READ_ACCOUNT } from '../src/app/api/exchange-connections/binance-testnet/account/route'
import { POST as SEND_ORDER } from '../src/app/api/exchange-connections/binance-testnet/orders/route'
import { requestTestnet } from '../src/lib/exchanges/binanceSpot'
import { decimal, floorTo, fromUnits, share, subtract, toUnits } from '../src/lib/exchanges/testnetDecimal'
import { executeTestnetOrder, testnetClient, testnetOrderId, type TestnetOrder } from '../src/lib/exchanges/testnetOrders'
import { advanceTestnetRun, largestPaperOrder, testnetScale, testnetStrategyError, type OrderRequest, type PaperView, type TestnetRun } from '../src/lib/exchanges/testnetRuns'
import type { Trade } from '../src/lib/paper/account'
import { compilePlainEnglish } from '../src/lib/parser/plainEnglish'
import { roundTrip } from '../scripts/testnet-round-trip'
import { credentials, FakeExchange } from './helpers/fakeBinance'


const buyOrder = (exchange: FakeExchange, change: Partial<Extract<TestnetOrder, { side: 'BUY' }>> = {}): TestnetOrder => ({
  side: 'BUY', runId: 'run', fillId: 'entry', symbol: 'BTCUSDT', quoteQty: '50', filledAt: Date.now() + exchange.clockOffset, allowNew: true, ...change,
})
const sellOrder = (change: Partial<Extract<TestnetOrder, { side: 'SELL' }>> = {}): TestnetOrder => ({
  side: 'SELL', runId: 'run', fillId: 'exit', symbol: 'BTCUSDT', quantity: '0.4995', entryFillId: 'entry', ...change,
})

test('amounts are exact decimals', () => {
  assert.equal(subtract('0.3', '0.1'), '0.2')
  assert.equal(subtract('0.1', '0.3'), '0')
  assert.equal(fromUnits(floorTo(toUnits('0.29'), toUnits('0.01'))), '0.29')
  assert.equal(fromUnits(floorTo(toUnits('1.23456789'), toUnits('0.0001'))), '1.2345')
  assert.equal(fromUnits(floorTo(toUnits('5'), BigInt(0))), '5')
  assert.equal(share('0.4995', 1, 3), '0.1664999999998335')
  assert.deepEqual([decimal(1e-9), decimal(NaN), decimal(0.1 + 0.2), decimal(1e21)], ['0', '0', '0.3', '0'])
  assert.throws(() => toUnits('1e5'))
})

test('no other host and no real-money key can be used', async t => {
  const exchange = new FakeExchange().install(t)
  assert.throws(() => testnetClient({ ...credentials, isTestnet: false }), /Only Binance Spot Testnet/)
  await assert.rejects(executeTestnetOrder({ ...credentials, isTestnet: undefined as unknown as boolean }, buyOrder(exchange)), /Only Binance Spot Testnet/)
  await assert.rejects(requestTestnet('//api.binance.com/api/v3/time', AbortSignal.timeout(100)), /Only Binance Spot Testnet/)
  assert.equal(exchange.placements, 0)
})

test('a buy and sell respect filters, fees and the quantity this run bought', async t => {
  const exchange = new FakeExchange().install(t)
  const bought = await executeTestnetOrder(credentials, buyOrder(exchange))
  assert.ok(bought.status === 'done')
  assert.deepEqual([bought.executedQty, bought.netQty, bought.quoteQty], ['0.5', '0.4995', '50'])

  // Asking for far more than was bought must not touch the user's other 1 BTC.
  const sold = await executeTestnetOrder(credentials, sellOrder({ quantity: '1.2' }))
  assert.ok(sold.status === 'done')
  assert.equal(sold.executedQty, '0.499')
  assert.equal(fromUnits(exchange.balances.BTC), '1.0005')

  assert.deepEqual(await executeTestnetOrder(credentials, sellOrder({ fillId: 'other', entryFillId: 'unknown' })).then(result => result.status === 'skipped' && result.kind), 'lost')
  const small = await executeTestnetOrder(credentials, sellOrder({ fillId: 'dust', quantity: '0.01' }))
  assert.equal(small.status === 'skipped' && small.kind, 'too_small')
  const poor = await executeTestnetOrder(credentials, buyOrder(exchange, { fillId: 'poor', quoteQty: '10000' }))
  assert.match(poor.status === 'skipped' ? poor.reason : '', /not have enough USDT/)
  const tiny = await executeTestnetOrder(credentials, buyOrder(exchange, { fillId: 'tiny', quoteQty: '9.99' }))
  assert.equal(tiny.status === 'skipped' && tiny.kind, 'too_small')
})

test('an unclear answer never leads to a second order', async t => {
  for (const fault of ['lost-after', 'error-after', 'unknown-code-after'] as const) {
    await t.test(fault, async t => {
      const exchange = new FakeExchange().install(t)
      exchange.faults = [fault]
      const first = await executeTestnetOrder(credentials, buyOrder(exchange))
      assert.ok(first.status === 'done' && first.netQty === '0.4995', 'the fill and its fee are recovered by client order id')
      const again = await executeTestnetOrder(credentials, buyOrder(exchange, { filledAt: 1, allowNew: false }))
      assert.deepEqual(again, first)
      assert.equal(exchange.placements, 1)
    })
  }

  await t.test('never reached the exchange', async t => {
    const exchange = new FakeExchange().install(t)
    exchange.faults = ['lost-before']
    await assert.rejects(executeTestnetOrder(credentials, buyOrder(exchange)), /did not confirm/)
    assert.equal(exchange.placements, 0)
    const late = await executeTestnetOrder(credentials, buyOrder(exchange, { filledAt: Date.now() + exchange.clockOffset - 121_000 }))
    assert.equal(late.status === 'skipped' && late.kind, 'stale')
    const halted = await executeTestnetOrder(credentials, buyOrder(exchange, { allowNew: false }))
    assert.equal(halted.status === 'skipped' && halted.kind, 'halted')
    assert.equal((await executeTestnetOrder(credentials, buyOrder(exchange))).status, 'done')
    assert.equal(exchange.placements, 1)
  })

  await t.test('two requests at once', async t => {
    const exchange = new FakeExchange().install(t)
    const results = await Promise.all([1, 2, 3].map(() => executeTestnetOrder(credentials, buyOrder(exchange))))
    assert.equal(exchange.placements, 1)
    assert.deepEqual(results[1], results[0])
  })
})

test('an order left open is cancelled and only its filled part counts', async t => {
  const exchange = new FakeExchange().install(t)
  exchange.liquidity = [400]
  await executeTestnetOrder(credentials, buyOrder(exchange))
  exchange.orders[0].status = 'PARTIALLY_FILLED'
  const result = await executeTestnetOrder(credentials, buyOrder(exchange))
  assert.equal(result.status === 'done' && result.executedQty, '0.2')
  assert.equal(exchange.orders[0].status, 'CANCELED')
  assert.equal(testnetOrderId({ runId: 'a', fillId: 'b' }), testnetOrderId({ runId: 'a', fillId: 'b', leg: 0 }))
  assert.notEqual(testnetOrderId({ runId: 'a', fillId: 'b' }), testnetOrderId({ runId: 'a', fillId: 'b', leg: 1 }))
})

function setup(t: TestContext) {
  const exchange = new FakeExchange().install(t)
  let time = Date.now()
  let halted = false
  let saved: TestnetRun = {
    id: randomUUID(), accountId: randomUUID(), owner: null, paperStrategyId: 'paper-1', name: 'Test', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT',
    ratio: 0.05, budget: '5000', startedAt: time, tab: 'tab',
  }
  const paper = { activeStrategies: [{ id: 'paper-1', status: 'RUNNING' }], positions: [{ strategyId: 'paper-1' }], trades: [] } as unknown as PaperView & { trades: Trade[] }
  const requests: OrderRequest[] = []
  let crash = false
  return {
    exchange, paper, requests,
    get run() { return saved },
    set run(run) { saved = run },
    wait: (ms: number) => { time += ms },
    halt: () => { halted = true },
    crashOnNextAnswer: () => { crash = true },
    fill: (type: 'BUY' | 'SELL', qty: number, id: string, age = 0) => {
      paper.trades.unshift({ id, symbol: 'BTC/USDT', type, qty, price: 100, time: new Date(time - age).toISOString(), strategyId: 'paper-1' })
    },
    advance: () => advanceTestnetRun(saved, {
      paper: () => paper, halted: () => halted, now: () => time,
      save: run => { saved = JSON.parse(JSON.stringify(run)) },
      send: async request => {
        requests.push(request)
        // Moves the exchange's clock with the test's clock.
        exchange.clockOffset = time - Date.now()
        const result = await executeTestnetOrder(credentials, request)
        if (crash) { crash = false; throw new Error('The page closed.') }
        return result
      },
    }),
  }
}

test('a run copies the entry at its fixed ratio and partial exits in proportion', async t => {
  const run = setup(t)
  run.fill('BUY', 100, 'b1') // $10,000 of paper becomes $500.
  await run.advance()
  assert.deepEqual([run.run.position?.bought, run.run.position?.held], ['4.995', '4.995'])
  await run.advance()
  assert.equal(run.exchange.placements, 1, 'the same fill is copied once')

  run.fill('SELL', 50, 's1')
  run.fill('SELL', 30, 's2')
  await run.advance()
  assert.deepEqual(run.exchange.orders.slice(1).map(order => order.executedQty), ['2.497', '1.499'])
  run.fill('SELL', 20, 's3')
  run.paper.positions.length = 0
  await run.advance()
  assert.equal(run.run.position, undefined)
  assert.equal(fromUnits(run.exchange.balances.BTC), '1', 'the other 1 BTC is untouched')

  run.fill('BUY', 100, 'b2')
  run.paper.positions.push({ strategyId: 'paper-1' } as PaperView['positions'][number])
  await run.advance()
  assert.equal((run.run as TestnetRun).position?.entryFillId, 'b2')
  assert.ok(JSON.stringify(run.run).length < 1_000)
})

test('a partial exit too small to send is included in the next one', async t => {
  const run = setup(t)
  run.fill('BUY', 4, 'b1') // $20 on the testnet.
  run.fill('SELL', 0.5, 's1') // $2.50 is below the $5 minimum.
  await run.advance()
  assert.deepEqual([run.exchange.placements, run.run.position?.paperQty], [1, 3.5])
  run.fill('SELL', 1.5, 's2')
  await run.advance()
  assert.equal(run.exchange.orders[1].executedQty, '0.099')
})

test('old entries are skipped, and exits for held quantity are sent however late', async t => {
  const run = setup(t)
  run.fill('BUY', 100, 'old', 10 * 60_000)
  await run.advance()
  assert.equal(run.exchange.placements, 0)
  assert.match(run.run.message ?? '', /too old/)
  run.fill('SELL', 100, 'old-exit')
  await run.advance()
  assert.equal(run.requests.length, 1, 'nothing is held, so there is nothing to sell')

  run.fill('BUY', 100, 'b1')
  run.fill('SELL', 100, 's1')
  await run.advance()
  assert.equal(run.exchange.placements, 0, 'an entry that has already closed is not opened')

  run.fill('BUY', 100, 'b2')
  await run.advance()
  run.wait(8 * 3_600_000)
  run.fill('SELL', 100, 's2', 7 * 3_600_000)
  await run.advance()
  assert.equal(run.exchange.placements, 2)
  assert.equal(run.run.position, undefined)

  run.fill('BUY', 100, 'b3')
  await run.advance()
  run.paper.trades.length = 0
  run.paper.positions.length = 0
  await run.advance()
  assert.equal(run.run.position, undefined, 'an exit missing from the limited history is still carried out')
})

test('a reload or outage during an order continues with the same order', async t => {
  const run = setup(t)
  run.crashOnNextAnswer()
  run.fill('BUY', 100, 'b1')
  await run.advance()
  assert.deepEqual([run.exchange.placements, run.run.order?.fillId, run.run.position], [1, 'b1', undefined])
  await run.advance()
  assert.equal(run.requests.length, 1, 'waits until the first request can no longer arrive')
  run.wait(21_000)
  await run.advance()
  assert.deepEqual([run.exchange.placements, run.run.position?.held], [1, '4.995'])

  // The browser stopped between saving the order and hearing back.
  run.fill('SELL', 100, 's1')
  run.exchange.offline = true
  await run.advance()
  run.exchange.offline = false
  run.run = { ...run.run, retryAt: undefined }
  await run.advance()
  assert.equal(run.exchange.placements, 1)
  run.wait(21_000)
  await run.advance()
  assert.deepEqual([run.exchange.placements, run.run.position], [2, undefined])
})

test('a sale that only partly fills is finished with further orders', async t => {
  const run = setup(t)
  run.fill('BUY', 100, 'b1')
  await run.advance()
  run.exchange.liquidity = [300, 0]
  run.fill('SELL', 100, 's1')
  for (let i = 0; i < 4; i++) { await run.advance(); run.wait(200_000) }
  assert.deepEqual(run.exchange.orders.slice(1).map(order => order.executedQty), ['1.498', '0', '3.497'])
  assert.equal(run.run.position, undefined)
  assert.equal(new Set(run.exchange.orders.map(order => order.clientOrderId)).size, 4)
})

test('halting stops entries, sells what the run holds and ends it', async t => {
  const run = setup(t)
  run.fill('BUY', 100, 'b1')
  await run.advance()
  run.halt()
  run.fill('SELL', 100, 's1')
  run.fill('BUY', 100, 'b2')
  await run.advance()
  assert.deepEqual(run.exchange.orders.map(order => order.side), ['BUY', 'SELL'])
  assert.equal(fromUnits(run.exchange.balances.BTC), '1')
  assert.ok(run.run.endedAt)

  const stopped = setup(t)
  stopped.exchange.faults = ['lost-before']
  stopped.fill('BUY', 100, 'b1')
  await stopped.advance()
  stopped.paper.activeStrategies[0].status = 'STOPPED'
  stopped.wait(21_000)
  await stopped.advance()
  assert.equal(stopped.exchange.placements, 0, 'an unconfirmed entry is looked up after a halt, not sent')
  assert.ok(stopped.run.endedAt)
})

test('a missing purchase ends the run instead of selling other funds', async t => {
  const run = setup(t)
  run.fill('BUY', 100, 'b1')
  await run.advance()
  run.exchange.orders = [] // A testnet reset.
  run.fill('SELL', 100, 's1')
  await run.advance()
  assert.equal(run.exchange.placements, 1)
  assert.match(run.run.message ?? '', /no record/)
  assert.ok(run.run.endedAt)
})

test('strategies that spot cannot hold are refused with a reason', () => {
  const compiled = compilePlainEnglish('Buy BTC/USDT on 15m when RSI(14) is below 30. Exit when RSI(14) is above 60. Use $400.')
  assert.ok('strategy' in compiled)
  const { strategy } = compiled
  assert.equal(testnetStrategyError(strategy), undefined)
  assert.match(testnetStrategyError({ ...strategy, action: { ...strategy.action, type: 'SELL' } }) ?? '', /short/)
  assert.match(testnetStrategyError({ ...strategy, oppositeSide: { entryConditions: strategy.entryConditions } }) ?? '', /short/)
  assert.match(testnetStrategyError({ ...strategy, action: { ...strategy.action, leverage: 3 } }) ?? '', /leverage/)
  assert.match(testnetStrategyError({ ...strategy, riskParameters: { leverage: 2 } }) ?? '', /leverage/)
  assert.equal(largestPaperOrder(strategy, 100_000), 400)
  assert.deepEqual(testnetScale(10_000, 50, 100_000), { budget: 5_000, ratio: 0.05 })
  assert.equal(testnetScale(1_000_000, 100, 100_000).budget, 10_000)
})

const base = 'http://127.0.0.1:3000'
function request(path: string, body: object, headers: Record<string, string> = {}) {
  return new NextRequest(base + '/api/exchange-connections' + path, {
    method: 'POST', body: JSON.stringify(body), headers: { Host: '127.0.0.1:3000', Origin: base, 'Content-Type': 'application/json', ...headers },
  })
}

test('the order route needs the caller\'s own testnet session and strict, limited input', async t => {
  const exchange = new FakeExchange()
  let mainnet = false
  t.mock.method(globalThis, 'fetch', (url: string, options: RequestInit) => mainnet
    ? Promise.resolve(Response.json({ balances: [{ asset: 'USDT', free: '1' }] }))
    : exchange['handle'](new URL(url), { redirect: 'error', ...options }))
  exchange.clockOffset = 0
  const connect = async (isTestnet: boolean) => {
    mainnet = !isTestnet
    const created = await CONNECT(request('', { exchangeId: 'binance', name: 'Test', credentials: { ...credentials, isTestnet } }))
    mainnet = false
    return { id: (await created.json()).account.id as string, cookie: created.headers.get('set-cookie')!.split(';')[0] }
  }
  const { id, cookie } = await connect(true)
  const order = { id, runId: randomUUID(), fillId: randomUUID(), symbol: 'BTCUSDT', side: 'BUY', quoteQty: '50', filledAt: Date.now(), allowNew: true }
  const path = '/binance-testnet/orders'
  const status = async (body: object, headers: Record<string, string> = { Cookie: cookie }) => (await SEND_ORDER(request(path, body, headers))).status

  assert.equal(await status(order, {}), 404)
  assert.equal(await status(order, { Cookie: cookie, Origin: 'https://example.com' }), 403)
  assert.equal(await status({ ...order, quoteQty: '10000.01' }), 400)
  assert.equal(await status({ ...order, quoteQty: '-5' }), 400)
  assert.equal(await status({ ...order, host: 'https://api.binance.com' }), 400)
  assert.equal(await status({ ...order, symbol: 'BTCEUR' }), 400)
  const real = await connect(false)
  assert.equal(await status({ ...order, id: real.id }, { Cookie: real.cookie }), 422)
  assert.equal(exchange.placements, 0)

  const placed = await SEND_ORDER(request(path, order, { Cookie: cookie }))
  assert.equal(placed.status, 200)
  assert.equal(placed.headers.get('cache-control'), 'no-store')
  const text = await placed.text()
  assert.doesNotMatch(text, /fake-testnet/)
  assert.equal(JSON.parse(text).netQty, '0.4995')
  assert.equal(await status(order), 200)
  assert.equal(exchange.placements, 1)

  const account = await READ_ACCOUNT(request('/binance-testnet/account', { id, symbol: 'BTCUSDT' }, { Cookie: cookie }))
  assert.deepEqual(await account.json(), { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', freeQuote: '9950', minimumEntry: '10' })
})

test('the platform-wide halt stops entries, and exits stay possible', async t => {
  const exchange = new FakeExchange().install(t)
  exchange.clockOffset = 0
  const created = await CONNECT(request('', { exchangeId: 'binance', name: 'Test', credentials }))
  const Cookie = created.headers.get('set-cookie')!.split(';')[0]
  const { account: { id } } = await created.json()
  const runId = randomUUID()
  const shared = { id, runId, symbol: 'BTCUSDT' }
  const send = async (body: object) => (await SEND_ORDER(request('/binance-testnet/orders', { ...shared, ...body }, { Cookie }))).json()
  await send({ side: 'BUY', fillId: 'b1', quoteQty: '50', filledAt: Date.now(), allowNew: true })
  const database = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none' // An unreadable switch counts as halted.
  t.after(() => { if (database === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = database })
  assert.equal((await send({ side: 'BUY', fillId: 'b2', quoteQty: '50', filledAt: Date.now(), allowNew: true })).kind, 'halted')
  assert.equal((await send({ side: 'SELL', fillId: 's1', leg: 0, quantity: '0.4995', entryFillId: 'b1' })).executedQty, '0.499')
})

test('the round-trip script sells exactly what it bought', async t => {
  const exchange = new FakeExchange().install(t)
  exchange.clockOffset = 0
  exchange.minNotional = '20'
  exchange.faults = ['lost-after']
  const lines: string[] = []
  const { bought, sold } = await roundTrip(credentials, 'BTCUSDT', line => lines.push(line), 1)
  assert.equal(bought.netQty, '0.3996')
  assert.equal(sold.executedQty, '0.399')
  assert.equal(exchange.placements, 2)
  assert.equal(lines.length, 5)
})

test('deploying gives the strategy id, and stopping all trading halts every testnet run', async () => {
  const stored = new Map<string, string>()
  const localStorage = {
    get length() { return stored.size },
    key: (index: number) => [...stored.keys()][index] ?? null,
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value) },
    removeItem: (key: string) => { stored.delete(key) },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { localStorage }) })
  const { usePaperTradingStore: store } = await import('../src/store/usePaperTradingStore')
  const { openTestnetRuns, startTestnetRun, testnetRunHalted, testnetRuns, saveTestnetRun } = await import('../src/lib/exchanges/testnetRunStorage')
  const compiled = compilePlainEnglish('Buy BTC/USDT on 15m when RSI(14) is below 30. Exit when RSI(14) is above 60. Use $400.')
  assert.ok('strategy' in compiled)
  const paperStrategyId = await store.getState().deployStrategy(compiled.strategy, { validate: true })
  assert.equal(store.getState().activeStrategies[0].id, paperStrategyId)
  const details = { accountId: 'a', owner: null, name: 'Test', symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', ratio: 0.05, budget: '5000' }
  const run = startTestnetRun({ ...details, paperStrategyId: paperStrategyId! })
  assert.equal(testnetRunHalted(run.id), false)
  assert.doesNotMatch([...stored].filter(([key]) => key.includes('testnet')).join(), /fake-testnet/)
  store.getState().haltAllTrading()
  assert.equal(testnetRunHalted(run.id), true)

  saveTestnetRun({ ...run, endedAt: Date.now() })
  assert.equal(openTestnetRuns().length, 0)
  const next = startTestnetRun({ ...details, paperStrategyId: 'other' })
  assert.deepEqual(testnetRuns().map(({ id }) => id), [next.id])
  assert.equal(testnetRunHalted(next.id), false)
})
