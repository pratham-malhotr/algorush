import { runLocalBacktest, strategyLookbackByTimeframe, type BacktestResult, type OHLCV } from '@/lib/backtester/engine'
import { intervalMs, latestCloseTime } from '@/lib/paper/market'
import type { StrategyDSL, Timeframe } from '@/lib/types/strategy'

export type BacktestConfig = {
  capital: number
  days: number
  slippage: number
  feeRate: number
  benchmark: string
}

export type HistoricalBacktest = BacktestResult & {
  history: {
    source: 'Binance Spot'
    from: number
    through: number
    candleCount: number
    timeframe: Timeframe
    feeRate: number
    slippage: number
    benchmark: string
    requestedDays: number
  }
}

export type HistoricalMarket = Awaited<ReturnType<typeof loadHistoricalMarket>>

const pageSize = 1_000
export const maxTradingCandles = 20_000
const maxWarmupCandles = 1_600

const maxCachedPages = 150
const pageCache = new Map<string, OHLCV[]>()

/** Reads up to 1,000 candles that closed by `before`. Finished pages are shared between backtests. */
async function readPage(symbol: string, interval: Timeframe, before: number, signal: AbortSignal): Promise<OHLCV[]> {
  const key = `${symbol}:${interval}:${before}`
  const cached = pageCache.get(key)
  if (cached) return cached
  const query = new URLSearchParams({ symbol, interval, limit: String(pageSize), source: 'binance_spot', before: String(before) })
  const response = await fetch(`/api/klines?${query}`, { cache: 'no-store', signal })
  if (response.status === 429) throw new Error('Too many market data requests. Wait a minute and run the backtest again.')
  if (!response.ok) throw new Error(`${symbol} ${interval} closed candles are unavailable.`)
  const { candles } = await response.json() as { candles: OHLCV[] }
  if (pageCache.size >= maxCachedPages) pageCache.delete(pageCache.keys().next().value!)
  pageCache.set(key, candles)
  return candles
}

async function readBinanceHistory(symbol: string, timeframe: Timeframe, count: number, through: number, signal: AbortSignal) {
  count = Math.min(maxTradingCandles + maxWarmupCandles, Math.max(2, count))
  const duration = intervalMs[timeframe]
  const pages: Promise<OHLCV[]>[] = []
  for (let offset = 0; offset < count; offset += pageSize) {
    pages.push(readPage(symbol, timeframe, through - offset * duration, signal))
  }
  const candles = (await Promise.all(pages)).reverse().flat().slice(-count)
  if (!candles.length || candles.at(-1)!.timestamp !== through - duration ||
      candles.some((bar, index) => index > 0 && bar.timestamp - candles[index - 1].timestamp !== duration)) {
    throw new Error(`${symbol} ${timeframe} candle history has gaps or is unavailable.`)
  }
  return candles
}

function firstEvaluableOpen(
  base: Timeframe,
  lookback: ReturnType<typeof strategyLookbackByTimeframe>,
  entries: readonly (readonly [Timeframe, OHLCV[]])[],
) {
  return Math.max(...entries.map(([frame, candles]) => {
    const warm = candles[(lookback.get(frame) ?? 2) - 1]
    if (!warm) throw new Error(`The ${frame} rules need more closed candle history to warm up.`)
    return warm.timestamp + intervalMs[frame] - intervalMs[base]
  }))
}

export async function loadHistoricalMarket(strategy: StrategyDSL, config: BacktestConfig, signal: AbortSignal) {
  const [instrument] = strategy.instruments
  if (strategy.instruments.length !== 1 || instrument.assetClass !== 'CRYPTO') {
    throw new Error('Historical backtests require one Binance Spot crypto pair.')
  }
  if (!strategy.entryConditions.length) throw new Error('Add an entry condition before running a backtest.')

  const symbol = instrument.symbol
  const timeframe = strategy.timeframe ?? '15m'
  const duration = intervalMs[timeframe]
  const through = latestCloseTime(timeframe, Date.now())
  const lookback = strategyLookbackByTimeframe(strategy)
  const frames = [...lookback.keys()]
  const from = through - Math.min(config.days * intervalMs['1d'], ...frames.map(frame => maxTradingCandles * intervalMs[frame]))
  const jobs = frames.map(async frame => {
    const end = latestCloseTime(frame, through)
    const count = Math.max(2, Math.ceil((end - from) / intervalMs[frame])) + Math.max(60, Math.min(maxWarmupCandles, lookback.get(frame) ?? 2))
    return [frame, await readBinanceHistory(symbol, frame, count, end, signal)] as const
  })
  const benchmarkSymbol = config.benchmark || symbol
  const [entries, comparison] = await Promise.all([
    Promise.all(jobs),
    benchmarkSymbol === symbol ? undefined : readBinanceHistory(
      benchmarkSymbol, timeframe, Math.max(2, Math.ceil((through - from) / duration)), through, signal,
    ),
  ])
  const series = Object.fromEntries(entries) as Partial<Record<Timeframe, OHLCV[]>>
  const bars = series[timeframe]!
  const first = Math.max(from, comparison?.[0].timestamp ?? 0, firstEvaluableOpen(timeframe, lookback, entries))
  const visible = bars.filter(bar => bar.timestamp >= first)
  if (visible.length < 2) throw new Error('Fewer than two closed candles are available for this backtest window.')

  return { bars, series, visible, comparison, first, through, timeframe, benchmarkSymbol }
}

export function simulateHistoricalMarket(
  strategy: StrategyDSL,
  config: BacktestConfig,
  market: HistoricalMarket,
): HistoricalBacktest {
  const { bars, series, visible, comparison, first, through, timeframe, benchmarkSymbol } = market
  const result = runLocalBacktest(strategy, bars, config.capital, strategy.action.leverage ?? strategy.riskParameters.leverage ?? 1,
    config.feeRate, config.slippage, 'Binance Spot history', series, first)
  if (result.executionIssue) throw new Error(result.executionIssue)
  if (comparison) {
    const reference = new Map(comparison.map(bar => [bar.date, bar.close]))
    const baseline = reference.get(visible[0].date)!
    const move = (comparison.at(-1)!.close / baseline - 1) * 100
    result.metrics.benchmarkReturnRaw = move
    result.metrics.benchmarkReturn = `${move >= 0 ? '+' : ''}${move.toFixed(1)}%`
    result.equityCurve = result.equityCurve.map(point => ({
      ...point, benchmark: Math.round(config.capital * (reference.get(point.date) ?? baseline) / baseline),
    }))
  }
  return {
    ...result,
    history: {
      source: 'Binance Spot', from: visible[0].timestamp, through,
      candleCount: visible.length, timeframe, feeRate: config.feeRate, slippage: config.slippage, benchmark: benchmarkSymbol,
      requestedDays: config.days,
    },
  }
}

/** Divides a loaded market in time. The later part keeps earlier candles for warmup only. */
export function splitHistoricalMarket(market: HistoricalMarket, inSampleShare: number): [HistoricalMarket, HistoricalMarket] {
  const splitAt = market.visible[Math.floor(market.visible.length * inSampleShare)].timestamp
  const before = (bars: OHLCV[]) => bars.filter(bar => bar.timestamp < splitAt)
  const after = (bars: OHLCV[]) => bars.filter(bar => bar.timestamp >= splitAt)
  return [
    { ...market, bars: before(market.bars), visible: before(market.visible), comparison: market.comparison && before(market.comparison), through: splitAt },
    { ...market, visible: after(market.visible), comparison: market.comparison && after(market.comparison), first: splitAt },
  ]
}

/** The period that was tested, with the requested one when fewer candles were available. */
export function testedPeriod({ from, through, requestedDays }: HistoricalBacktest['history']): string {
  const days = (through - from) / intervalMs['1d']
  const tested = days >= 10 ? Math.round(days) : Number(days.toFixed(1))
  return days < requestedDays * 0.98 ? `${tested} of ${requestedDays} days` : `${requestedDays} days`
}

export function historySummary(history: HistoricalBacktest['history']): string {
  const day = (at: number) => new Date(at).toISOString().slice(0, 10)
  return `${testedPeriod(history)}, ${day(history.from)} to ${day(history.through)}, ${history.candleCount.toLocaleString('en-US')} closed ${history.timeframe} Binance Spot candles`
}

/** At most `limit` points for drawing. Each group keeps its deepest drawdown, so the worst moments stay visible. */
export function chartPoints(curve: BacktestResult['equityCurve'], limit = 1_000): BacktestResult['equityCurve'] {
  if (curve.length <= limit) return curve
  const size = Math.ceil(curve.length / (limit - 1))
  const points: BacktestResult['equityCurve'] = []
  for (let start = 0; start < curve.length; start += size) {
    points.push(curve.slice(start, start + size).reduce((deepest, point) => point.drawdownPct > deepest.drawdownPct ? point : deepest))
  }
  if (points.at(-1) !== curve.at(-1)) points.push(curve.at(-1)!)
  return points
}
