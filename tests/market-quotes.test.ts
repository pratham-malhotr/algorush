import assert from 'node:assert/strict'
import test from 'node:test'
import { formatMarketPrice, isFreshQuote, normalizeMarketSymbol } from '../src/lib/prices/marketQuote'
import { parseSpotQuote } from '../src/lib/prices/spotQuotes'

test('spot quotes keep their exact pair, venue, exchange time, and small-token precision', () => {
  const now = Date.now()
  const quote = parseSpotQuote(['pepe_usdt', '0.00000346', '0.29', '0.0000036', '0.0000031', '1234567', '4.25', now], 'lbank_spot')
  assert.equal(quote?.symbol, 'PEPE/USDT')
  assert.equal(quote?.source, 'lbank_spot')
  assert.equal(quote?.asOf, now)
  assert.equal(formatMarketPrice(quote?.price), '$0.00000346')
  assert.equal(normalizeMarketSymbol('ETHUSDC'), 'ETH/USDC')
  assert.equal(normalizeMarketSymbol('ETH-BTC'), 'ETH/BTC')
  assert.equal(normalizeMarketSymbol('ETH'), undefined)
  assert.equal(formatMarketPrice(undefined), '—')
})

test('malformed, stale and zero-volume prices stay unavailable', () => {
  const now = Date.now()
  const valid = parseSpotQuote(['BTCUSDT', '60000', '0', '61000', '59000', '2', '120000', now], 'binance_spot')
  assert.ok(valid)
  assert.equal(isFreshQuote(valid, now + 31_000), false)
  for (const [price, volume, asOf] of [['60000', '0', now], ['70000', '1', now], ['60000', '1', now - 100_000]]) {
    assert.equal(parseSpotQuote(['BTCUSDT', price, '0', '61000', '59000', volume, '120000', asOf], 'binance_spot'), undefined)
  }
})
