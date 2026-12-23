import { runLocalBacktest, strategyLookbackByTimeframe, type BacktestResult, type OHLCV } from '@/lib/backtester/engine'
import { intervalMs, latestCloseTime } from '@/lib/paper/market'
import type { SpotVenue } from '@/lib/prices/marketQuote'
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
  }
}

const pageSize = 1_000
const maxTradingCandles = 10_000
const maxWarmupCandles = 1_600

async function fetchClosedCandles(symbol: string, interval: Timeframe, limit: number, signal: AbortSignal, source?: SpotVenue, before?: number) {
  const query = new URLSearchParams({ symbol, interval, limit: String(limit) })
  if (source) query.set('source', source)
  if (before !== undefined) query.set('before', String(before))
  const response = await fetch(`/api/klines?${query}`, { cache: 'no-store', signal })
  if (!response.ok) throw new Error(`${symbol} ${interval} closed candles are unavailable.`)
  const data = await response.json() as { candles: OHLCV[]; source: SpotVenue }
  return data
}

async function readBinanceHistory(symbol: string, timeframe: Timeframe, count: number, through: number, signal: AbortSignal) {
  count = Math.min(maxTradingCandles + maxWarmupCandles, Math.max(2, count))
  const duration = intervalMs[timeframe]
  const pages: Promise<{ candles: OHLCV[] }>[] = []
  for (let offset = 0; offset < count; offset += pageSize) {
    const limit = Math.min(pageSize, count - offset)
    pages.push(fetchClosedCandles(symbol, timeframe, Math.max(2, limit), signal, 'binance_spot', through - offset * duration)
      .then(({ candles }) => ({ candles: candles.slice(-limit) })))
  }
  const candles = (await Promise.all(pages)).reverse().flatMap(page => page.candles)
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
  market: Awaited<ReturnType<typeof loadHistoricalMarket>>,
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
    },
  }
}
