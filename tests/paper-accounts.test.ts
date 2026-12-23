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

test('each signed-in user has a separate paper account in the same browser', async () => {
  // Loaded late, because the store looks for browser storage as soon as it is imported.
  const { compilePlainEnglish } = await import('../src/lib/parser/plainEnglish')
  const { switchPaperAccount, usePaperTradingStore: store } = await import('../src/store/usePaperTradingStore')
  const compiled = compilePlainEnglish('Buy BTC/USDT on 15m when RSI(14) is below 30. Exit when RSI(14) is above 60. Use $400.')
  assert.ok('strategy' in compiled)
  const names = () => store.getState().activeStrategies.map(active => `${active.name} ${active.status}`)

  store.getState().deployStrategy(compiled.strategy)
  store.setState({ balance: 90_000 })
  switchPaperAccount('alice') // The first sign-in keeps the guest's work.
  assert.equal(names().length, 1)
  assert.equal(store.getState().balance, 90_000)

  switchPaperAccount(null)
  assert.deepEqual([names(), store.getState().balance], [[], 100_000])
  switchPaperAccount('bob')
  assert.deepEqual([names(), store.getState().balance], [[], 100_000])

  const saved = [{ id: 'saved-1', name: 'From another device', definition: compiled.strategy }]
  store.getState().restoreStrategies(saved)
  store.getState().restoreStrategies(saved)
  assert.deepEqual(names(), ['From another device STOPPED'])

  switchPaperAccount('alice')
  assert.equal(store.getState().balance, 90_000)
  assert.ok(!names().includes('From another device STOPPED'))
})
