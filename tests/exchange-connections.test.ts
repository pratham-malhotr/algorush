import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { NextRequest } from 'next/server'
import { DELETE, GET, PATCH, POST } from '../src/app/api/exchange-connections/route'
import { POST as POST_BINANCE_TESTNET } from '../src/app/api/exchange-connections/binance-testnet/route'
import { buildSignedAccountCheck, verifyExchangeAccount } from '../src/lib/exchanges/verifyAccount'

const credentials = { apiKey: 'sample-public-key', apiSecret: 'test-only-secret', passphrase: 'test passphrase', isTestnet: false }
const timestamp = 1795712759000

test('signers use the documented URL, network, payload and authentication headers', () => {
  const binance = buildSignedAccountCheck('binance', { ...credentials, isTestnet: true }, timestamp)
  const binanceUrl = new URL(binance.url)
  assert.equal(binanceUrl.hostname, 'testnet.binance.vision')
  const query = `timestamp=${timestamp}&recvWindow=5000`
  assert.equal(binanceUrl.searchParams.get('signature'), createHmac('sha256', credentials.apiSecret).update(query).digest('hex'))

  const kucoin = buildSignedAccountCheck('kucoin', { ...credentials, keyVersion: '3' }, timestamp)
  const kucoinHeaders = new Headers(kucoin.options.headers)
  assert.equal(kucoinHeaders.get('KC-API-KEY-VERSION'), '3')
  assert.equal(kucoinHeaders.get('KC-API-PASSPHRASE'), createHmac('sha256', credentials.apiSecret).update(credentials.passphrase).digest('base64'))
  assert.throws(() => buildSignedAccountCheck('kucoin', { ...credentials, passphrase: '' }), /passphrase/)

  const okx = buildSignedAccountCheck('okx', { ...credentials, isTestnet: true }, timestamp)
  assert.equal(new Headers(okx.options.headers).get('x-simulated-trading'), '1')
  const demo = new Headers(okx.options.headers)
  assert.equal(demo.get('OK-ACCESS-SIGN'), createHmac('sha256', credentials.apiSecret)
    .update(new Date(timestamp).toISOString() + 'GET/api/v5/account/balance').digest('base64'))
  assert.equal(new Headers(buildSignedAccountCheck('okx', credentials).options.headers).get('x-simulated-trading'), null)
  assert.equal(new URL(buildSignedAccountCheck('okx', { ...credentials, okxRegion: 'eea' }).url).hostname, 'eea.okx.com')
  assert.equal(new URL(buildSignedAccountCheck('okx', credentials).url).hostname, 'www.okx.com')

  const lbank = buildSignedAccountCheck('lbank', credentials, timestamp, 'a'.repeat(32))
  assert.equal(lbank.options.method, 'POST')
  assert.equal(new Headers(lbank.options.headers).get('signature_method'), 'HmacSHA256')
  assert.equal((lbank.options.body as URLSearchParams).get('api_key'), credentials.apiKey)
  assert.equal(new URL(buildSignedAccountCheck('bybit', { ...credentials, isTestnet: true }).url).hostname, 'api-testnet.bybit.com')
  assert.match(new Headers(buildSignedAccountCheck('gateio', credentials, timestamp).options.headers).get('SIGN') ?? '', /^[a-f0-9]{128}$/)
  assert.throws(() => buildSignedAccountCheck('lbank', { ...credentials, isTestnet: true }), /testnet/)
})

test('Bitget, MEXC, Kraken and BingX sign the request and read the balance', () => {
  const secret = credentials.apiSecret
  const hmac = (value: string, encoding: 'hex' | 'base64') => createHmac('sha256', secret).update(value).digest(encoding)
  const bitget = buildSignedAccountCheck('bitget', credentials, timestamp)
  assert.equal(new Headers(bitget.options.headers).get('ACCESS-SIGN'), hmac(`${timestamp}GET/api/v2/spot/account/assets`, 'base64'))
  assert.throws(() => buildSignedAccountCheck('bitget', { ...credentials, passphrase: '' }), /passphrase/)
  assert.deepEqual(bitget.balances({ code: '00000', data: [{ coin: 'usdt', available: '5' }] }), [{ asset: 'USDT', amount: 5 }])

  const mexc = buildSignedAccountCheck('mexc', credentials, timestamp)
  assert.equal(new URL(mexc.url).searchParams.get('signature'), hmac(`timestamp=${timestamp}&recvWindow=5000`, 'hex'))
  const bingx = buildSignedAccountCheck('bingx', credentials, timestamp)
  assert.equal(new URL(bingx.url).searchParams.get('signature'), hmac(`recvWindow=5000&timestamp=${timestamp}`, 'hex'))
  assert.deepEqual(bingx.balances({ code: 0, data: { balances: [{ asset: 'BTC', free: '0.5' }] } }), [{ asset: 'BTC', amount: 0.5 }])
  assert.equal(bingx.balances({ code: 100413 }), undefined)

  const kraken = buildSignedAccountCheck('kraken', { ...credentials, apiSecret: Buffer.from('key').toString('base64') }, timestamp)
  assert.equal(kraken.options.body, `nonce=${timestamp}`)
  assert.equal(Buffer.from(new Headers(kraken.options.headers).get('API-Sign')!, 'base64').length, 64)
  assert.deepEqual(kraken.balances({ error: [], result: { XXBT: '0.2', USDT: '9' } }), [{ asset: 'BTC', amount: 0.2 }, { asset: 'USDT', amount: 9 }])
  assert.equal(kraken.balances({ error: ['EAPI:Invalid key'] }), undefined)
})

test('a wrong server clock does not fail a valid key, and refusals say what to fix', async t => {
  const exchangeTime = Date.now() + 60_000
  let accept = true
  const mock = t.mock.method(globalThis, 'fetch', async (url: string) => {
    const headers = { date: new Date(exchangeTime).toUTCString() }
    const signedAt = Number(new URL(url).searchParams.get('timestamp'))
    if (!accept) return Response.json({ code: -1022, msg: credentials.apiSecret }, { status: 400, headers: { date: new Date().toUTCString() } })
    return Math.abs(signedAt - exchangeTime) > 1_000
      ? Response.json({ code: -1021 }, { status: 400, headers })
      : Response.json({ balances: [{ asset: 'USDT', free: '7' }] }, { headers })
  })
  assert.equal((await verifyExchangeAccount('binance', credentials)).balanceUsdt, 7)
  assert.equal(mock.mock.callCount(), 2)
  accept = false
  await assert.rejects(verifyExchangeAccount('binance', credentials), /Binance did not accept the API secret/)
  assert.equal(mock.mock.callCount(), 3)
})

const base = 'http://127.0.0.1:3000'
const endpoint = base + '/api/exchange-connections'

function request(method: string, opts: { id?: string; cookie?: string; origin?: string; body?: object; path?: string } = {}) {
  return new NextRequest(endpoint + (opts.path ?? '') + (opts.id ? '?id=' + opts.id : ''), {
    method,
    headers: { Host: new URL(base).host, 'Content-Type': 'application/json', Origin: opts.origin ?? base, ...(opts.cookie ? { Cookie: opts.cookie } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
}

test('connect, list, refresh and disconnect keep credentials out of browser-readable results', async t => {
  let authorized = true
  let balance = '182.25'
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(new URL(url).pathname, '/api/v3/account')
    return authorized
      ? Response.json({ balances: [{ asset: 'USDT', free: balance }, { asset: 'BTC', free: '0.1' }] })
      : Response.json({ code: -2015, msg: credentials.apiSecret }, { status: 401 })
  })

  const created = await POST(request('POST', { body: { exchangeId: 'binance', name: 'Sandbox', credentials: { ...credentials, isTestnet: true } } }))
  assert.equal(created.status, 201)
  const cookieHeader = created.headers.get('set-cookie')!
  assert.match(cookieHeader, /HttpOnly/i)
  assert.match(cookieHeader, /SameSite=strict/i)
  assert.doesNotMatch(cookieHeader, /test-only-secret|sample-public-key|test passphrase/)
  const cookie = cookieHeader.split(';')[0]
  const createdBody = await created.text()
  assert.doesNotMatch(createdBody, /test-only-secret|sample-public-key|test passphrase/)
  const { account } = JSON.parse(createdBody)
  assert.equal(account.balanceUsdt, 182.25)
  assert.deepEqual(account.permissions, { canRead: true, canTrade: false, canFutures: false, canWithdraw: false })
  assert.equal((await (await GET(request('GET', { cookie }))).json()).accounts.length, 1)
  assert.equal((await (await GET(request('GET'))).json()).accounts.length, 0)
  assert.equal((await PATCH(request('PATCH', { id: account.id, cookie, origin: 'https://example.com' }))).status, 403)

  authorized = false
  const failure = await PATCH(request('PATCH', { id: account.id, cookie }))
  assert.equal(failure.status, 422)
  const failureBody = await failure.text()
  assert.doesNotMatch(failureBody, /test-only-secret/)
  assert.equal(JSON.parse(failureBody).account.status, 'ERROR')
  const failedCookie = failure.headers.get('set-cookie')!.split(';')[0]

  authorized = true
  balance = '204.00'
  const refreshed = await PATCH(request('PATCH', { id: account.id, cookie: failedCookie }))
  assert.equal((await refreshed.json()).account.balanceUsdt, 204)
  assert.match(DELETE(request('DELETE', { id: account.id, cookie })).headers.get('set-cookie') ?? '', /Max-Age=0/i)
})

test('Binance strategy check accepts only a same-origin Testnet session and signs a non-executing order', async t => {
  let rejectOrder = false
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    const url = new URL(input)
    calls.push(url.pathname)
    assert.equal(options.redirect, 'error')
    if (url.pathname === '/api/v3/account') return Response.json({ balances: [{ asset: 'USDT', free: '182.25' }] })
    assert.equal(url.origin, 'https://testnet.binance.vision')
    if (url.pathname === '/api/v3/exchangeInfo') {
      assert.equal(url.searchParams.get('symbol'), 'BTCUSDT')
      return Response.json({ symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', quoteAsset: 'USDT', orderTypes: ['MARKET'],
        isSpotTradingAllowed: true, quoteOrderQtyMarketAllowed: true, quoteAssetPrecision: 8,
        filters: [{ filterType: 'NOTIONAL', minNotional: '7', maxNotional: '100', applyMinToMarket: true, applyMaxToMarket: true }],
      }] })
    }
    if (url.pathname === '/api/v3/time') return Response.json({ serverTime: timestamp })

    assert.equal(url.pathname, '/api/v3/order/test')
    assert.equal(options.method, 'POST')
    assert.equal(new Headers(options.headers).get('X-MBX-APIKEY'), credentials.apiKey)
    const params = new URLSearchParams(String(options.body))
    const signature = params.get('signature')
    params.delete('signature')
    assert.deepEqual(Object.fromEntries(params), { symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quoteOrderQty: '8.75',
      timestamp: String(timestamp), recvWindow: '5000' })
    assert.equal(signature, createHmac('sha256', credentials.apiSecret).update(params.toString()).digest('hex'))
    return rejectOrder ? Response.json({ code: -2015, msg: credentials.apiSecret }, { status: 401 }) : Response.json({})
  })

  async function connect(isTestnet: boolean) {
    const created = await POST(request('POST', { body: { exchangeId: 'binance', name: 'Binance', credentials: { ...credentials, isTestnet } } }))
    assert.equal(created.status, 201)
    const { account } = await created.json()
    return { cookie: created.headers.get('set-cookie')!.split(';')[0], body: { id: account.id, symbol: 'BTC/USDT' }, path: '/binance-testnet' }
  }

  const testnet = await connect(true)
  const mainnet = await connect(false)
  assert.equal((await POST_BINANCE_TESTNET(request('POST', mainnet))).status, 422)
  assert.equal((await POST_BINANCE_TESTNET(request('POST', { ...testnet, cookie: undefined }))).status, 404)
  assert.equal((await POST_BINANCE_TESTNET(request('POST', { ...testnet, origin: 'https://example.com' }))).status, 403)
  assert.equal((await POST_BINANCE_TESTNET(request('POST', { ...testnet, body: { ...testnet.body, endpoint: '/api/v3/order' } }))).status, 400)
  assert.deepEqual(calls, ['/api/v3/account', '/api/v3/account'])

  const result = await POST_BINANCE_TESTNET(request('POST', testnet))
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { status: 'validated', executed: false, symbol: 'BTCUSDT', quoteOrderQty: '8.75', quoteAsset: 'USDT' })
  assert.deepEqual(calls.slice(2), ['/api/v3/exchangeInfo', '/api/v3/time', '/api/v3/order/test'])

  rejectOrder = true
  const rejected = await POST_BINANCE_TESTNET(request('POST', testnet))
  assert.equal(rejected.status, 422)
  assert.doesNotMatch(await rejected.text(), /test-only-secret/)
})

test('successful balance responses use the venue-specific asset and amount fields', () => {
  const cases = [
    ['binance', { balances: [{ asset: 'USDT', free: '42.5' }] }],
    ['kucoin', { code: '200000', data: [{ currency: 'USDT', available: '42.5' }] }],
    ['okx', { code: '0', data: [{ details: [{ ccy: 'USDT', availBal: '42.5' }] }] }],
    ['lbank', { result: 'true', error_code: 0, data: [{ coin: 'usdt', usableAmt: '42.5' }] }],
    ['bybit', { retCode: 0, result: { list: [{ coin: [{ coin: 'USDT', walletBalance: '42.5' }] }] } }],
    ['gateio', [{ currency: 'USDT', available: '42.5' }]],
  ] as const

  for (const [exchange, response] of cases) {
    const { balances } = buildSignedAccountCheck(exchange, credentials)
    assert.deepEqual(balances(response), [{ asset: 'USDT', amount: 42.5 }])
    assert.equal(balances({ code: 'INVALID_KEY' }), undefined)
  }
})
