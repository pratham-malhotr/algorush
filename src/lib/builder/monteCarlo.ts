import type { BacktestResult } from '@/lib/backtester/engine'

export type BootstrapResult = {
  runs: number
  trades: number
  /** Percent returns at each percentile of the simulated runs. */
  returns: { p1: number; p5: number; p50: number; p95: number }
  medianDrawdown: number
  drawdown95: number
  /** Share of runs with a drawdown above 15%, from 0 to 100. */
  deepDrawdownShare: number
  paths: { p5: number[]; p50: number[]; p95: number[] }
  histogram: { from: number; to: number; count: number }[]
}

export const minBootstrapTrades = 10

function randomSource(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const percentile = (sorted: number[], share: number) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]

/** Redraws the backtest's own trades with replacement. Undefined when there are too few trades to say anything. */
export function bootstrapTrades(result: Pick<BacktestResult, 'trades'>, capital: number, runs = 1_000): BootstrapResult | undefined {
  const { trades } = result
  if (trades.length < minBootstrapTrades || !(capital > 0)) return undefined
  let account = capital
  const returns = trades.map(trade => {
    const share = account > 0 ? trade.netPnl / account : 0
    account += trade.netPnl
    return Math.max(-1, share)
  })

  const random = randomSource(trades.length * 7919)
  const finals: number[] = []
  const drawdowns: number[] = []
  const curves: number[][] = []
  for (let run = 0; run < runs; run++) {
    let equity = 1
    let peak = 1
    let drawdown = 0
    const curve = [0]
    for (let step = 0; step < returns.length; step++) {
      equity *= 1 + returns[Math.floor(random() * returns.length)]
      peak = Math.max(peak, equity)
      drawdown = Math.max(drawdown, 1 - equity / peak)
      curve.push((equity - 1) * 100)
    }
    finals.push((equity - 1) * 100)
    drawdowns.push(drawdown * 100)
    curves.push(curve)
  }

  const steps = Array.from({ length: returns.length + 1 }, (_, step) => curves.map(curve => curve[step]).sort((a, b) => a - b))
  finals.sort((a, b) => a - b)
  drawdowns.sort((a, b) => a - b)
  const bins = 15
  const low = finals[0]
  const width = Math.max(1e-9, (finals[runs - 1] - low) / bins)
  const histogram = Array.from({ length: bins }, (_, index) => ({ from: low + index * width, to: low + (index + 1) * width, count: 0 }))
  for (const value of finals) histogram[Math.min(bins - 1, Math.floor((value - low) / width))].count++
  return {
    runs, trades: trades.length,
    returns: { p1: percentile(finals, 0.01), p5: percentile(finals, 0.05), p50: percentile(finals, 0.5), p95: percentile(finals, 0.95) },
    medianDrawdown: percentile(drawdowns, 0.5),
    drawdown95: percentile(drawdowns, 0.95),
    deepDrawdownShare: drawdowns.filter(value => value > 15).length / runs * 100,
    paths: {
      p5: steps.map(values => percentile(values, 0.05)),
      p50: steps.map(values => percentile(values, 0.5)),
      p95: steps.map(values => percentile(values, 0.95)),
    },
    histogram,
  }
}

export const signedPercent = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(1)}%`
