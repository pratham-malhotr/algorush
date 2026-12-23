import assert from 'node:assert/strict'
import test from 'node:test'

const stored = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value) },
    removeItem: (key: string) => { stored.delete(key) },
  },
})

Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: globalThis.localStorage } })

test('a signed-in account lives on the server and never mixes with the guest account', async t => {
  // Loaded late, because the store looks for browser storage as soon as it is imported.
  const { compilePlainEnglish } = await import('../src/lib/parser/plainEnglish')
  const { newPaperAccount } = await import('../src/lib/paper/account')
  const { switchPaperAccount, usePaperTradingStore: store } = await import('../src/store/usePaperTradingStore')
  const compiled = compilePlainEnglish('Buy BTC/USDT on 15m when RSI(14) is below 30. Exit when RSI(14) is above 60. Use $400.')
  assert.ok('strategy' in compiled)
  const sent: { action: string }[] = []
  let userId = 'alice'
  let created = true
  let version = 5
  let balance = 90_000
  let refuse = false
  t.mock.method(globalThis, 'fetch', async (_url: string, options?: RequestInit) => {
    if (refuse && options?.method === 'POST') return Response.json({ error: 'Busy' }, { status: 503 })
    if (options?.method === 'POST') sent.push(JSON.parse(String(options.body)))
    const answer = Response.json({ userId, created, version, account: { ...newPaperAccount(), balance } })
    created = false
    return answer
  })
  const settle = () => new Promise(resolve => setTimeout(resolve, 20))

  store.getState().deployStrategy(compiled.strategy)
  store.setState({ balance: 50_000 })
  switchPaperAccount('alice')
  await settle()
  assert.equal(store.getState().balance, 90_000)
  assert.deepEqual(sent.map(({ action }) => action), ['deploy'], 'the guest strategy moves into the new account')
  assert.doesNotMatch(JSON.stringify([...stored]), /90000/, 'the account is not written to the browser')

  version = 4
  balance = 1
  await store.getState().sync()
  assert.equal(store.getState().balance, 90_000, 'an older answer is ignored')

  store.getState().executeTrade('BUY', 'BTC/USDT', 1, 100)
  store.getState().executeTrade('SELL', 'BTC/USDT', 1, 101)
  store.getState().haltAllTrading()
  await settle()
  assert.deepEqual(sent.slice(1).map(({ action }) => action), ['trade', 'trade', 'halt'])

  switchPaperAccount(null)
  assert.deepEqual([store.getState().activeStrategies.length, store.getState().balance], [0, 100_000])
  store.getState().deployStrategy(compiled.strategy)
  switchPaperAccount('bob')
  version = 9
  await store.getState().sync() // Still answering for Alice.
  assert.equal(store.getState().balance, 100_000)
  userId = 'bob'
  created = true
  refuse = true
  await store.getState().sync()
  switchPaperAccount(null)
  assert.equal(store.getState().activeStrategies.length, 1, 'a strategy the server refused stays with the guest')
})
