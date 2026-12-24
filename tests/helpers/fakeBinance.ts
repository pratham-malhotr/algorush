import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import type { TestContext } from 'node:test'
import { floorTo, fromUnits, toUnits } from '../../src/lib/exchanges/testnetDecimal'

export const credentials = { apiKey: 'fake-testnet-key', apiSecret: 'fake-testnet-secret', isTestnet: true }

export interface FakeOrder {
  symbol: string; orderId: number; clientOrderId: string; side: string; status: string; executedQty: string; cummulativeQuoteQty: string
  fills: { qty: string; price: string; commission: string; commissionAsset: string }[]
}

type Fault = 'lost-before' | 'lost-after' | 'error-after' | 'unknown-code-after'

/** Behaves like Binance Spot: like the real one, it accepts a client order id again once the first order has filled. */
export class FakeExchange {
  price = toUnits('100')
  step = '0.001'
  minQty = '0.001'
  minNotional = '5'
  maxMarketQty = '1000'
  feeAsset = 'BTC'
  clockOffset = 40_000
  balances: Record<string, bigint> = { USDT: toUnits('10000'), BTC: toUnits('1') }
  orders: FakeOrder[] = []
  faults: Fault[] = []
  /** Shares of an order that find a counterparty, in thousandths. */
  liquidity: number[] = []
  placements = 0
  offline = false

  install(t: TestContext) {
    t.mock.method(globalThis, 'fetch', (url: string, options: RequestInit) => this.handle(new URL(url), options))
    return this
  }

  async handle(url: URL, { method = 'GET', headers, body, redirect }: RequestInit) {
    assert.equal(url.origin, 'https://testnet.binance.vision', 'only the testnet host is contacted')
    assert.equal(redirect, 'error')
    if (this.offline) throw new TypeError('fetch failed')
    const refuse = (code: number, msg: string, status = 400) => Response.json({ code, msg }, { status })
    if (url.pathname === '/api/v3/time') return Response.json({ serverTime: Date.now() + this.clockOffset })
    if (url.pathname === '/api/v3/exchangeInfo') return url.searchParams.get('symbol') === 'BTCUSDT' ? Response.json({ symbols: [this.pair()] }) : refuse(-1121, 'Invalid symbol.')

    const raw = method === 'POST' ? String(body) : url.search.slice(1)
    const [query, signature] = raw.split('&signature=')
    if (new Headers(headers).get('X-MBX-APIKEY') !== credentials.apiKey) return refuse(-2015, 'Invalid API-key.', 401)
    if (signature !== createHmac('sha256', credentials.apiSecret).update(query).digest('hex')) return refuse(-1022, 'Signature is not valid.')
    const params = new URLSearchParams(query)
    const now = Date.now() + this.clockOffset
    const sentAt = Number(params.get('timestamp'))
    if (sentAt > now + 1_000 || now - sentAt > Number(params.get('recvWindow'))) return refuse(-1021, 'Timestamp outside of recvWindow.')

    if (url.pathname === '/api/v3/account') return Response.json({ balances: Object.entries(this.balances).map(([asset, free]) => ({ asset, free: fromUnits(free), locked: '0' })) })
    if (url.pathname === '/api/v3/order/test') return Response.json({})
    if (url.pathname === '/api/v3/myTrades') {
      const order = this.orders.find(({ orderId }) => String(orderId) === params.get('orderId'))
      return Response.json(order?.fills.map((fill, id) => ({ id, orderId: order.orderId, ...fill })) ?? [])
    }
    assert.equal(url.pathname, '/api/v3/order')
    if (method === 'GET' || method === 'DELETE') {
      const order = this.orders.findLast(({ clientOrderId }) => clientOrderId === params.get('origClientOrderId'))
      if (!order) return refuse(method === 'GET' ? -2013 : -2011, 'Order does not exist.')
      if (method === 'DELETE') order.status = 'CANCELED'
      return Response.json({ ...order, fills: undefined })
    }

    const fault = this.faults.shift()
    if (fault === 'lost-before') throw new TypeError('fetch failed')
    const answer = this.place(params, refuse)
    if (fault === 'lost-after') throw new DOMException('Timed out', 'TimeoutError')
    if (fault === 'error-after') return new Response('<html>Bad gateway</html>', { status: 502 })
    if (fault === 'unknown-code-after') return refuse(-1007, 'Timeout waiting for response from backend server.')
    return answer
  }

  private place(params: URLSearchParams, refuse: (code: number, msg: string) => Response) {
    const side = params.get('side')!
    const id = params.get('newClientOrderId')!
    assert.match(id, /^[.A-Z:/a-z0-9_-]{1,36}$/)
    assert.equal(params.get('type'), 'MARKET')
    if (this.orders.some(order => order.clientOrderId === id && order.status === 'NEW')) return refuse(-2010, 'Duplicate order sent.')
    const one = toUnits('1')
    const step = toUnits(this.step)
    const quote = params.get('quoteOrderQty')
    let quantity = quote ? floorTo(toUnits(quote) * one / this.price, step) : toUnits(params.get('quantity')!)
    if (quantity < toUnits(this.minQty) || quantity % step !== BigInt(0)) return refuse(-1013, 'Filter failure: LOT_SIZE')
    if (quantity > toUnits(this.maxMarketQty)) return refuse(-1013, 'Filter failure: MARKET_LOT_SIZE')
    if (quantity * this.price / one < toUnits(this.minNotional)) return refuse(-1013, 'Filter failure: NOTIONAL')
    const needed = side === 'BUY' ? quantity * this.price / one : quantity
    if ((this.balances[side === 'BUY' ? 'USDT' : 'BTC'] ?? BigInt(0)) < needed) return refuse(-2010, 'Account has insufficient balance for requested action.')

    const available = this.liquidity.shift() ?? 1_000
    const requested = quantity
    quantity = floorTo(quantity * BigInt(available) / BigInt(1_000), step)
    const value = quantity * this.price / one
    const inBase = side === 'BUY' && this.feeAsset === 'BTC'
    const fee = inBase ? quantity / BigInt(1_000) : BigInt(0)
    this.balances.USDT += side === 'BUY' ? -value : value
    this.balances.BTC += side === 'BUY' ? quantity - fee : -quantity
    this.placements++
    const order: FakeOrder = {
      symbol: 'BTCUSDT', orderId: this.orders.length + 1, clientOrderId: id, side, status: quantity === requested ? 'FILLED' : 'EXPIRED',
      executedQty: fromUnits(quantity), cummulativeQuoteQty: fromUnits(value),
      fills: quantity > BigInt(0) ? [{ qty: fromUnits(quantity), price: fromUnits(this.price), commission: fromUnits(fee), commissionAsset: inBase ? 'BTC' : 'BNB' }] : [],
    }
    this.orders.push(order)
    return Response.json(order)
  }

  private pair() {
    return {
      symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', quoteAssetPrecision: 8, orderTypes: ['MARKET'],
      isSpotTradingAllowed: true, quoteOrderQtyMarketAllowed: true,
      filters: [
        { filterType: 'LOT_SIZE', minQty: this.minQty, maxQty: '9000', stepSize: this.step },
        { filterType: 'MARKET_LOT_SIZE', minQty: '0', maxQty: this.maxMarketQty, stepSize: '0' },
        { filterType: 'NOTIONAL', minNotional: this.minNotional, applyMinToMarket: true, maxNotional: '9000000', applyMaxToMarket: false },
      ],
    }
  }
}
