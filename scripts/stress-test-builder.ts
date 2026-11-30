import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { GET as getKlines } from '../src/app/api/klines/route'
import { POST as parseStrategy } from '../src/app/api/parse-strategy/route'
import { loadHistoricalMarket, simulateHistoricalMarket, type BacktestConfig } from '../src/lib/builder/backtestHistory'
import { intervalMs } from '../src/lib/paper/market'
import { StrategyDSLSchema, TimeframeSchema, type StrategyDSL } from '../src/lib/types/strategy'
import { useBuilderStore } from '../src/store/useBuilderStore'
import { cases, type RunContext, type RouteResult } from './stress/builder-cases'

const live = process.argv.includes('--live')
const liveProvider = process.argv.includes('--live-provider')
const reportFlag = process.argv.indexOf('--report')
const reportPath = reportFlag === -1 ? undefined : process.argv[reportFlag + 1]
const nativeFetch = globalThis.fetch
const nativeNow = Date.now
const pinnedNow = live ? nativeNow() : Date.UTC(2026, 5, 17, 13, 17)
const days = 21

function fixtureKlines(url: URL): Response {
  const frame = TimeframeSchema.parse(url.searchParams.get('interval'))
  const width = intervalMs[frame]
  const end = Number(url.searchParams.get('endTime'))
  const limit = Number(url.searchParams.get('limit'))
  const basis = url.searchParams.get('symbol')?.startsWith('ETH') ? 200 : 100
  function price(timestamp: number) {
    const hour = (timestamp - pinnedNow) / intervalMs['1h']
    return basis * (1 + 0.11 * Math.sin(hour / 51) + 0.06 * Math.sin(hour / 6) + 0.035 * Math.sin(hour / 1.7))
  }
  return Response.json(Array.from({ length: limit }, (_, i) => {
    const timestamp = end + 1 - (limit - i) * width
    const open = price(timestamp)
    const close = price(timestamp + width)
    const volume = 45 + 40 * Math.sin(timestamp / intervalMs['1h'] / 2.7) ** 4
    return [timestamp, String(open), String(Math.max(open, close) * 1.006),
      String(Math.min(open, close) * 0.994), String(close), String(volume), timestamp + width - 1]
  }))
}

const casesResult: Array<{
  id: string; name: string; status: 'PASS' | 'FAIL'; detail: string;
  route?: string; candles?: number; fills?: number; model?: string;
}> = []
const requests = new Set<string>()

async function main() {
  assert.equal(cases.length, 30)
  assert.equal(new Set(cases.map(scenario => scenario.id)).size, 30)
  if (reportFlag !== -1) assert.ok(reportPath && !reportPath.startsWith('--'), 'Pass a destination after --report.')
  if (liveProvider) assert.ok(process.env.GROQ_API_KEY, 'Configure GROQ_API_KEY for --live-provider.')
  const marketCache = new Map<string, Promise<Response>>()
  let mockProvider: unknown
  let useLiveProvider = false
  let lastRequest: RouteResult | undefined
  let lastBacktest: { candles: number; fills: number } | undefined

  Date.now = () => pinnedNow
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, 'http://localhost')
    if (url.hostname === 'localhost' && url.pathname === '/api/klines') return getKlines(new Request(url, init))
    if (url.hostname === 'data-api.binance.vision' && url.pathname === '/api/v3/klines') {
      if (!live) return fixtureKlines(url)
      const key = url.toString()
      requests.add(key)
      const pending = marketCache.get(key) ?? nativeFetch(url, init)
      marketCache.set(key, pending)
      try {
        const response = await pending
        if (!response.ok) marketCache.delete(key)
        return response.clone()
      } catch (error) {
        marketCache.delete(key)
        throw error
      }
    }
    if (url.hostname === 'api.groq.com') {
      if (useLiveProvider) return nativeFetch(input, init)
      if (mockProvider) return Response.json({ choices: [{ message: { content: JSON.stringify(mockProvider) } }] })
    }
    return new Response(null, { status: 403 })
  }

  const context: RunContext = {
    liveProvider,
    async request(text, options = {}) {
      mockProvider = options.provider
      useLiveProvider = liveProvider && options.liveProvider === true
      try {
        const response = await parseStrategy(new Request('http://localhost/api/parse-strategy', {
          method: 'POST',
          headers: { authorization: 'Bearer internal-stress-test', 'x-groq-api-key': useLiveProvider ? process.env.GROQ_API_KEY! : 'fixture-provider' },
          body: JSON.stringify({ text, model: 'groq-gpt-120b', currentStrategy: options.current, pendingStrategy: options.pending, builderLearning: options.builderLearning }),
        }))
        assert.equal(response.status, 200)
        lastRequest = await response.json() as RouteResult
        if (lastRequest.status === 'SUCCESS') StrategyDSLSchema.parse(lastRequest.strategy)
        return lastRequest
      } finally {
        mockProvider = undefined
        useLiveProvider = false
      }
    },
    async backtest(strategy: StrategyDSL, benchmark?: string) {
      useBuilderStore.setState(useBuilderStore.getInitialState())
      const store = useBuilderStore.getState()
      store.loadStrategyIntoCanvas(strategy)
      store.compileGraphToDSL()
      const rebuilt = StrategyDSLSchema.parse(useBuilderStore.getState().strategyDSL)
      const normalized = {
        ...rebuilt,
        filters: rebuilt.filters?.map((filter, index) => ({ ...filter, id: strategy.filters?.[index]?.id === undefined ? undefined : filter.id })),
      }
      assert.deepEqual(JSON.parse(JSON.stringify(normalized)), JSON.parse(JSON.stringify(strategy)),
        'The builder changed the executable definition during the graph round trip.')
      const config: BacktestConfig = { days, capital: 10_000, feeRate: 0.05, slippage: 0.03,
        benchmark: benchmark ?? strategy.instruments[0].symbol }
      const market = await loadHistoricalMarket(rebuilt, config, AbortSignal.timeout(25_000))
      const result = simulateHistoricalMarket(rebuilt, config, market)
      lastBacktest = { candles: result.history.candleCount, fills: result.trades.length }
      assert.ok(result.history.candleCount >= 2)
      assert.equal(result.equityCurve.length, result.history.candleCount)
      assert.ok(Number.isFinite(result.metrics.totalReturnRaw))
      assert.ok(result.equityCurve.every(point => Number.isFinite(point.value) && Number.isFinite(point.benchmark)))
      assert.ok(result.trades.every(fill => fill.qty > 0 && fill.entryPrice > 0 && fill.exitPrice > 0 && fill.feeCost >= 0))
      return result
    },
  }

  try {
    for (const scenario of cases) {
      lastRequest = undefined
      lastBacktest = undefined
      let detail: string
      let status: 'PASS' | 'FAIL'
      try {
        detail = await scenario.run(context)
        status = 'PASS'
      } catch (error) {
        detail = error instanceof Error ? error.message.split('\n')[0] : String(error)
        status = 'FAIL'
      }
      const route = lastRequest as RouteResult | undefined
      const backtest = lastBacktest as { candles: number; fills: number } | undefined
      casesResult.push({ id: scenario.id, name: scenario.name, status, detail, route: route?.status,
        model: route?.modelUsed, ...backtest })
      console.log(`${scenario.id} ${status} ${scenario.name} | ${detail}${backtest ? ` | ${backtest.candles} candles, ${backtest.fills} fills` : ''}`)
    }
  } finally {
    globalThis.fetch = nativeFetch
    Date.now = nativeNow
  }

  const passed = casesResult.filter(result => result.status === 'PASS').length
  console.log(`${passed}/${cases.length} passed. Candle source ${live ? 'live Binance Spot' : 'deterministic fixture'}. ${requests.size} distinct public candle requests.`)
  if (reportPath) await writeFile(reportPath, JSON.stringify({ passed, live, liveProvider, days, asOf: new Date(pinnedNow).toISOString(), requests: requests.size, cases: casesResult }, null, 2))
  if (passed !== cases.length) process.exitCode = 1
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
