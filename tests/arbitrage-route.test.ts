import assert from 'node:assert/strict'
import test from 'node:test'
import { GET } from '../src/app/api/arbitrage/route'
import { calculateVwapSlippage, formatPriceDisplay, formatPricePrecision, type SpatialArbitrageOpportunity } from '../src/lib/arbitrage/radarEngine'

function mockExchanges(t: test.TestContext, funding: string, hours = 8) {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    calls++
    const url = String(input)
    if (url.includes('bookTicker')) return Response.json([{ symbol: 'BTCUSDT', bidPrice: '100', askPrice: '100.1', bidQty: '2', askQty: '3' }])
    if (url.includes('ticker/24hr')) return Response.json([{ symbol: 'BTCUSDT', lastPrice: '100', quoteVolume: '5000000' }])
    if (url.includes('fundingInfo')) return Response.json([{ symbol: 'BTCUSDT', fundingIntervalHours: hours }])
    if (url.includes('premiumIndex')) return Response.json([{ symbol: 'BTCUSDT', markPrice: '100', lastFundingRate: funding, nextFundingTime: Date.now() + 60_000 }])
    if (url.includes('category=spot')) return Response.json({ result: { list: [{ symbol: 'BTCUSDT', bid1Price: '100.4', ask1Price: '100.5', bid1Size: '1', ask1Size: '1', lastPrice: '100.4', turnover24h: '5000000' }] } })
    return new Response(null, { status: 503 })
  })
  return () => calls
}

test('arbitrage uses real fees, quoted size and only live venues, and shares one scan', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const calls = mockExchanges(t, '-0.0005')
  const responses = await Promise.all([1, 2, 3].map(() => GET(new Request('http://localhost/api/arbitrage'))))
  assert.equal(calls(), 10)
  const data = await responses[0].json()
  assert.deepEqual(data.scannedExchanges, ['Binance', 'Bybit'])
  const [btc] = data.spatial
  assert.equal(btc.buyExchange, 'Binance')
  assert.equal(btc.sellExchange, 'Bybit')
  assert.equal(btc.buyFeeRatePct + btc.sellFeeRatePct, 0.2)
  assert.equal(btc.maxTradeVolumeUsdt, 100)
  assert.deepEqual(data.basis, [], 'negative funding is a cost, not a yield')

  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  now += 5_000
  assert.equal((await (await GET(new Request('http://localhost/api/arbitrage'))).json()).stale, true)
  now += 60_000
  assert.equal((await GET(new Request('http://localhost/api/arbitrage'))).status, 503)

  mockExchanges(t, '0.0001')
  const positive = await (await GET(new Request('http://localhost/api/arbitrage'))).json()
  assert.equal(positive.basis[0].annualizedApyPct, 10.95)

  now += 60_000
  mockExchanges(t, '0.0001', 4)
  const fourHourly = await (await GET(new Request('http://localhost/api/arbitrage'))).json()
  assert.equal(fourHourly.basis[0].annualizedApyPct, 21.9, 'funding paid every four hours counts twice as often')
})

test('arbitrage results use only the quoted book, and small prices keep their digits', () => {
  assert.equal(formatPricePrecision(0.00041237), 0.00041237)
  assert.equal(formatPriceDisplay(0.0000034567), '0.0000034567')
  const level = (price: number, quantity: number) => ({ price, quantity, totalUsdt: price * quantity })
  const arb = {
    buyPrice: 100, sellPrice: 101, buyFeeRatePct: 0.1, sellFeeRatePct: 0.1, networkGasFeeUsdt: 0,
    buyOrderBook: { asks: [level(100, 1), level(100.5, 1)], bids: [] }, sellOrderBook: { bids: [level(101, 1.5)], asks: [] },
  } as unknown as SpatialArbitrageOpportunity
  const small = calculateVwapSlippage(arb, 100)
  assert.deepEqual([small.effectiveBuyPrice, small.effectiveSellPrice, small.slippageCostUsdt, small.canAbsorbVolume], [100, 101, 0, true])
  assert.equal(small.netPnLUsdt, 0.8) // 1.00 spread less 0.10 and 0.101 in fees
  const large = calculateVwapSlippage(arb, 10_000)
  assert.deepEqual([large.quantity, large.filledUsdt, large.canAbsorbVolume], [1.5, 150.25, false])
  assert.equal(large.slippageCostUsdt, 0.25)
})
