"use client"
import * as React from "react"
import { useBuilderStore } from "@/store/useBuilderStore"
import { X, AlertCircle, Play, Pause, Timer, TrendingUp, TrendingDown, BarChart3, RefreshCw } from "lucide-react"
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Area, AreaChart, BarChart, Bar, Cell } from 'recharts'
import { chartPoints, historySummary, testedPeriod } from '@/lib/builder/backtestHistory'
import { bootstrapTrades, minBootstrapTrades, signedPercent } from '@/lib/builder/monteCarlo'
import { toast } from "sonner"

const formatPrice = (price: number) => `$${price >= 1 ? price.toFixed(2) : price.toPrecision(4)}`

export function BacktestDrawer() {
  const { isBacktestDrawerOpen, setIsBacktestDrawerOpen, strategyName, backtestResult, backtestHistory, backtestError, backtestCapital, isBacktesting, strategyDSL } = useBuilderStore()
  
  // Continuous backtest state
  const [isRunning, setIsRunning] = React.useState(false)
  const [elapsed, setElapsed] = React.useState(0)
  const [totalDuration] = React.useState(600) // 10 minutes in seconds
  const [rerunCount, setRerunCount] = React.useState(0)
  const [activeTab, setActiveTab] = React.useState<'overview' | 'trades' | 'monthly' | 'montecarlo'>('overview')
  const intervalRef = React.useRef<NodeJS.Timeout | null>(null)
  const timerRef = React.useRef<NodeJS.Timeout | null>(null)

  const result = backtestResult
  const curve = React.useMemo(() => backtestResult ? chartPoints(backtestResult.equityCurve) : [], [backtestResult])
  const sample = React.useMemo(
    () => activeTab === 'montecarlo' && backtestResult ? bootstrapTrades(backtestResult, backtestCapital, 500) : undefined,
    [activeTab, backtestResult, backtestCapital],
  )

  // Cleanup on unmount
  React.useEffect(() => {
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [])

  // Start/stop continuous backtest
  const startContinuousBacktest = React.useCallback(() => {
    if (!strategyDSL) {
      toast.error("Build a strategy first!")
      return
    }

    setIsRunning(true)
    setElapsed(0)
    setRerunCount(0)
    toast.success("Checking for newly closed candles for 10 minutes.")

    // The market key changes when a candle closes, and only then are new candles loaded.
    const rerun = () => {
      useBuilderStore.getState().runCustomBacktest()
      setRerunCount(c => c + 1)
    }
    rerun()
    intervalRef.current = setInterval(rerun, 15000)

    // Timer for elapsed display
    timerRef.current = setInterval(() => {
      setElapsed(prev => {
        if (prev >= 599) {
          // Stop after 10 minutes
          if (intervalRef.current) clearInterval(intervalRef.current)
          if (timerRef.current) clearInterval(timerRef.current)
          setIsRunning(false)
          toast.success("✅ 10-minute check completed!")
          return 600
        }
        return prev + 1
      })
    }, 1000)
  }, [strategyDSL])

  const stopContinuousBacktest = React.useCallback(() => {
    if (intervalRef.current) clearInterval(intervalRef.current)
    if (timerRef.current) clearInterval(timerRef.current)
    setIsRunning(false)
    toast.info("⏹ Continuous check stopped.")
  }, [])

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60)
    const s = secs % 60
    return `${m}:${s.toString().padStart(2, '0')}`
  }

  if (!isBacktestDrawerOpen) return null

  return (
    <div className="absolute bottom-0 left-0 right-0 z-50 flex h-[65vh] flex-col rounded-t-2xl border-t border-bg-border bg-bg-surface shadow-[0_-8px_40px_rgba(0,0,0,0.3)] animate-[slideUp_0.3s_ease-out_forwards]">
      {/* ═══ Header ═══ */}
      <div className="flex h-14 items-center justify-between border-b border-bg-border px-6 shrink-0">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4.5 w-4.5 text-accent-blue" />
            <h3 className="font-bold text-text-primary text-[15px]">Backtest: {strategyName}</h3>
          </div>
          <span className="rounded-full bg-bg-elevated px-3 py-1 text-[11px] text-text-secondary font-semibold">{backtestHistory ? `${testedPeriod(backtestHistory)} of real candles` : isBacktesting ? 'Loading candles…' : 'Historical Backtest'}</span>
          {result && (
            <span className={`rounded-full px-3 py-1 text-[11px] font-bold ${
              result.metrics.totalReturn.startsWith('+') ? 'bg-accent-green/15 text-accent-green' : 'bg-accent-red/15 text-accent-red'
            }`}>
              {result.metrics.totalReturn}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3">
          {/* Continuous Backtest Controls */}
          {!isRunning ? (
            <button
              onClick={startContinuousBacktest}
              disabled={!strategyDSL}
              className="flex items-center gap-1.5 rounded-lg bg-accent-blue/10 border border-accent-blue/30 px-3 py-1.5 text-[11.5px] font-bold text-accent-blue hover:bg-accent-blue hover:text-white transition-all disabled:opacity-50"
            >
              <Play className="h-3 w-3 fill-current" />
              Run 10min Continuous
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5 rounded-lg bg-accent-green/10 border border-accent-green/30 px-3 py-1.5 text-[11px] font-bold text-accent-green">
                <div className="h-2 w-2 rounded-full bg-accent-green animate-pulse" />
                <Timer className="h-3 w-3" />
                <span className="font-mono">{formatTime(elapsed)} / 10:00</span>
              </div>
              <span className="text-[10px] text-text-tertiary font-mono">Run #{rerunCount}</span>
              <button
                onClick={stopContinuousBacktest}
                className="flex items-center gap-1 rounded-lg bg-accent-red/10 border border-accent-red/30 px-2 py-1 text-[11px] font-bold text-accent-red hover:bg-accent-red hover:text-white transition-all"
              >
                <Pause className="h-3 w-3" />
                Stop
              </button>
            </div>
          )}

          {/* Progress bar */}
          {isRunning && (
            <div className="w-24 h-1.5 rounded-full bg-bg-elevated overflow-hidden">
              <div 
                className="h-full bg-accent-blue rounded-full transition-all duration-1000"
                style={{ width: `${(elapsed / totalDuration) * 100}%` }}
              />
            </div>
          )}

          <button 
            onClick={() => {
              if (isRunning) stopContinuousBacktest()
              setIsBacktestDrawerOpen(false)
            }}
            className="text-text-secondary hover:text-text-primary p-1 rounded hover:bg-bg-elevated transition-colors"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>
      </div>

      <div className="flex flex-1 flex-col overflow-y-auto">
        {!result ? (
          <div className="flex h-full flex-col items-center justify-center text-text-secondary gap-4 p-8">
            <div className="p-4 rounded-2xl bg-accent-blue/10">
              <AlertCircle className="h-8 w-8 text-accent-blue" />
            </div>
            <p className="text-sm">{isBacktesting ? 'Loading closed Binance Spot candles…' : backtestError ?? <>No backtest results. Click <strong>Backtest</strong> or <strong>Run 10min Continuous</strong> above.</>}</p>
          </div>
        ) : (
          <>
            {/* ═══ Tab Navigation ═══ */}
            <div className="flex items-center gap-1 px-6 pt-4 pb-2">
              {(['overview', 'trades', 'monthly', 'montecarlo'] as const).map(tab => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`px-3 py-1.5 text-[11.5px] font-semibold rounded-lg transition-colors ${
                    activeTab === tab 
                      ? 'bg-accent-blue/10 text-accent-blue border border-accent-blue/30' 
                      : 'text-text-secondary hover:text-text-primary hover:bg-bg-elevated'
                  }`}
                >
                  {tab === 'montecarlo' ? 'Monte Carlo VaR' : tab.charAt(0).toUpperCase() + tab.slice(1)}
                </button>
              ))}
              {isRunning && (
                <div className="ml-auto flex items-center gap-1.5 text-[10.5px] text-accent-green font-semibold">
                  <RefreshCw className="h-3 w-3 animate-spin" />
                  Checking for new candles every 15s…
                </div>
              )}
            </div>

            {/* ═══ Overview Tab ═══ */}
            {activeTab === 'overview' && (
              <div className="px-6 pb-4">
                {/* Key Metrics Row */}
                <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-6">
                  {[
                    { label: "Total Return", value: result.metrics.totalReturn, color: result.metrics.totalReturn.startsWith('-') ? "text-accent-red" : "text-accent-green", icon: result.metrics.totalReturn.startsWith('-') ? TrendingDown : TrendingUp },
                    { label: "Win Rate", value: result.metrics.winRate, color: "text-text-primary" },
                    { label: "Max Drawdown", value: result.metrics.maxDrawdown, color: "text-accent-red" },
                    { label: "Sharpe Ratio", value: result.metrics.sharpeRatio, color: "text-text-primary" },
                    { label: "Sortino", value: result.metrics.sortinoRatio, color: "text-accent-blue" },
                    { label: "Profit Factor", value: result.metrics.profitFactor, color: "text-accent-green" },
                  ].map((metric) => (
                    <div key={metric.label} className="flex flex-col rounded-xl border border-bg-border bg-bg-base p-3 hover:border-accent-blue/30 transition-colors">
                      <span className="mb-1.5 text-[10px] font-bold text-text-tertiary uppercase tracking-wider">{metric.label}</span>
                      <span className={`font-mono text-[15px] font-bold ${metric.color}`}>{metric.value}</span>
                    </div>
                  ))}
                </div>

                {/* Secondary Metrics */}
                <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-6">
                  {[
                    { label: "Benchmark (B&H)", value: result.metrics.benchmarkReturn, color: "text-text-secondary" },
                    { label: "Calmar Ratio", value: result.metrics.calmarRatio, color: "text-text-primary" },
                    { label: "Total Trades", value: result.metrics.totalTrades, color: "text-text-primary" },
                    { label: "Avg Duration", value: result.metrics.avgDuration, color: "text-text-primary" },
                    { label: "Fees Paid", value: result.metrics.feeCostTotal, color: "text-yellow-500" },
                    { label: "Expectancy", value: result.metrics.expectancy, color: "text-accent-blue" },
                  ].map((metric) => (
                    <div key={metric.label} className="flex flex-col rounded-xl border border-bg-border bg-bg-base p-2.5">
                      <span className="mb-1 text-[10px] font-bold text-text-tertiary uppercase tracking-wider">{metric.label}</span>
                      <span className={`font-mono text-[13px] font-semibold ${metric.color}`}>{metric.value}</span>
                    </div>
                  ))}
                </div>

                {backtestHistory && <p className="mb-3 text-[11px] text-text-tertiary">{historySummary(backtestHistory)}. Fees {backtestHistory.feeRate}%, slippage {backtestHistory.slippage}%.</p>}

                {/* Equity Curve */}
                <div className="h-[200px] w-full rounded-xl border border-bg-border bg-bg-base p-4">
                  <div className="flex items-center justify-between mb-2 px-1">
                    <span className="text-[11px] font-bold uppercase text-text-secondary flex items-center gap-1.5">
                      <TrendingUp className="h-3.5 w-3.5 text-accent-blue" />
                      Equity Curve vs Benchmark
                    </span>
                    <div className="flex items-center gap-3">
                      <span className="text-[10px] flex items-center gap-1"><span className="w-2 h-0.5 bg-[#3B82F6] rounded inline-block" /> Strategy</span>
                      <span className="text-[10px] flex items-center gap-1 text-text-tertiary"><span className="w-2 h-0.5 bg-[#475569] rounded inline-block" /> Benchmark</span>
                    </div>
                  </div>
                  <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={140}>
                    <AreaChart data={curve}>
                      <defs>
                        <linearGradient id="equityGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#3B82F6" stopOpacity={0.2} />
                          <stop offset="100%" stopColor="#3B82F6" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--color-bg-border)" vertical={false} />
                      <XAxis dataKey="date" stroke="#475569" fontSize={10} tickLine={false} axisLine={false} />
                      <YAxis stroke="#475569" fontSize={10} tickLine={false} axisLine={false} tickFormatter={(val) => `$${val}`} />
                      <Tooltip 
                        contentStyle={{ backgroundColor: 'var(--color-bg-elevated)', border: '1px solid var(--color-bg-border)', borderRadius: '8px', fontSize: '12px' }}
                        itemStyle={{ color: '#F8FAFC' }}
                      />
                      <Area type="linear" dataKey="value" stroke="#3B82F6" strokeWidth={2} fill="url(#equityGrad)" dot={false} name="Strategy" />
                      <Line type="linear" dataKey="benchmark" stroke="#475569" strokeWidth={1} strokeDasharray="4 2" dot={false} name="Benchmark" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            {/* ═══ Trades Tab ═══ */}
            {activeTab === 'trades' && (
              <div className="px-6 pb-4">
                <div className="rounded-xl border border-bg-border bg-bg-base overflow-hidden">
                  <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                    <table className="w-full text-[11.5px]">
                      <thead className="bg-bg-elevated sticky top-0 z-10">
                        <tr>
                          {['#', 'Entry', 'Exit', 'Pair', 'Side', 'Entry $', 'Exit $', 'PnL', 'PnL %', 'Reason'].map(h => (
                            <th key={h} className="text-left px-3 py-2.5 font-bold text-text-tertiary uppercase tracking-wider text-[10px] border-b border-bg-border">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {result.trades.length === 0 ? (
                          <tr><td colSpan={10} className="text-center py-8 text-text-tertiary">No trades executed</td></tr>
                        ) : (
                          result.trades.map((trade, i) => (
                            <tr key={trade.id} className="border-b border-bg-border/50 hover:bg-bg-elevated/50 transition-colors">
                              <td className="px-3 py-2 font-mono text-text-tertiary">{i + 1}</td>
                              <td className="px-3 py-2 font-mono">{trade.entryDate}</td>
                              <td className="px-3 py-2 font-mono">{trade.exitDate}</td>
                              <td className="px-3 py-2 font-semibold">{trade.pair}</td>
                              <td className="px-3 py-2">
                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  trade.side === 'BUY_LONG' ? 'bg-accent-green/15 text-accent-green' : 'bg-accent-red/15 text-accent-red'
                                }`}>
                                  {trade.side === 'BUY_LONG' ? 'LONG' : 'SHORT'}
                                </span>
                              </td>
                              <td className="px-3 py-2 font-mono">{formatPrice(trade.entryPrice)}</td>
                              <td className="px-3 py-2 font-mono">{formatPrice(trade.exitPrice)}</td>
                              <td className={`px-3 py-2 font-mono font-semibold ${trade.netPnl >= 0 ? 'text-accent-green' : 'text-accent-red'}`}>
                                {trade.netPnl >= 0 ? '+' : ''}${trade.netPnl.toFixed(2)}
                              </td>
                              <td className={`px-3 py-2 font-mono font-semibold ${trade.pnlPercent >= 0 ? 'text-accent-green' : 'text-accent-red'}`}>
                                {trade.pnlPercent >= 0 ? '+' : ''}{trade.pnlPercent.toFixed(1)}%
                              </td>
                              <td className="px-3 py-2">
                                <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                                  trade.reason === 'TAKE_PROFIT' ? 'bg-accent-green/15 text-accent-green' : 
                                  trade.reason === 'STOP_LOSS' ? 'bg-accent-red/15 text-accent-red' :
                                  trade.reason === 'TRAILING_STOP' ? 'bg-yellow-500/15 text-yellow-500' :
                                  'bg-accent-blue/15 text-accent-blue'
                                }`}>
                                  {trade.reason.replaceAll('_', ' ')}
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* ═══ Monthly Returns Tab ═══ */}
            {activeTab === 'monthly' && (
              <div className="px-6 pb-4">
                <div className="h-[200px] w-full rounded-xl border border-bg-border bg-bg-base p-4 mb-4">
                  <span className="text-[11px] font-bold uppercase text-text-secondary mb-2 block">Monthly Returns</span>
                  <ResponsiveContainer width="100%" height="85%">
                    <BarChart data={result.monthlyReturns}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--color-bg-border)" vertical={false} />
                      <XAxis dataKey="month" stroke="#475569" fontSize={10} tickLine={false} axisLine={false} />
                      <YAxis stroke="#475569" fontSize={10} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} />
                      <Tooltip 
                        contentStyle={{ backgroundColor: 'var(--color-bg-elevated)', border: '1px solid var(--color-bg-border)', borderRadius: '8px', fontSize: '12px' }}
                        formatter={(value: any) => [`${Number(value).toFixed(1)}%`, 'Return']}
                      />
                      <Bar dataKey="pnlPct" radius={[4, 4, 0, 0]}>
                        {result.monthlyReturns.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={entry.pnlPct >= 0 ? '#22C55E' : '#EF4444'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                {/* Win/Loss Distribution */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-bg-border bg-bg-base p-4">
                    <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">Win/Loss Distribution</span>
                    <div className="mt-3 flex items-end gap-2 h-12">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-[11px] font-bold text-accent-green">{result.metrics.winningTrades} Wins</span>
                          <span className="text-[10px] text-text-tertiary">({result.metrics.winRate})</span>
                        </div>
                        <div className="h-3 rounded-full bg-bg-elevated overflow-hidden">
                          <div 
                            className="h-full bg-accent-green rounded-full" 
                            style={{ width: result.metrics.winRate }}
                          />
                        </div>
                      </div>
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-[11px] font-bold text-accent-red">{result.metrics.losingTrades} Losses</span>
                        </div>
                        <div className="h-3 rounded-full bg-bg-elevated overflow-hidden">
                          <div 
                            className="h-full bg-accent-red rounded-full" 
                            style={{ width: `${result.metrics.lossRateRaw}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="rounded-xl border border-bg-border bg-bg-base p-4">
                    <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">Cost Analysis</span>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <div>
                        <span className="text-[10px] text-text-tertiary">Total Fees</span>
                        <div className="font-mono text-[13px] font-semibold text-text-primary">{result.metrics.feeCostTotal}</div>
                      </div>
                      <div>
                        <span className="text-[10px] text-text-tertiary">Slippage</span>
                        <div className="font-mono text-[13px] font-semibold text-text-primary">{result.metrics.slippageCostTotal}</div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ═══ Monte Carlo Risk Distribution Tab ═══ */}
            {activeTab === 'montecarlo' && !sample && (
              <p className="px-6 pb-4 text-[12px] text-text-secondary">
                Resampling needs at least {minBootstrapTrades} trades. This backtest has {result.trades.length}.
              </p>
            )}
            {activeTab === 'montecarlo' && sample && (
              <div className="px-6 pb-4 space-y-4">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {[
                    { label: 'Resampled Runs', value: `${sample.runs} of ${sample.trades} trades`, color: 'text-accent-blue' },
                    { label: '5th Percentile Return', value: signedPercent(sample.returns.p5), color: 'text-amber-500' },
                    { label: 'Median Return', value: signedPercent(sample.returns.p50), color: 'text-emerald-500' },
                    { label: '95th Percentile Drawdown', value: `-${sample.drawdown95.toFixed(1)}%`, color: 'text-accent-red' },
                  ].map(({ label, value, color }) => (
                    <div key={label} className="rounded-xl border border-bg-border bg-bg-base p-3.5">
                      <span className="text-[10px] text-text-tertiary uppercase font-bold block">{label}</span>
                      <span className={`text-base font-black font-mono ${color}`}>{value}</span>
                    </div>
                  ))}
                </div>

                <div className="rounded-xl border border-bg-border bg-bg-base p-4">
                  <span className="text-xs font-bold text-text-primary uppercase tracking-wider block mb-2">Distribution of Resampled Returns</span>
                  <div className="h-28 flex items-end gap-1.5 px-2">
                    {sample.histogram.map((bin) => (
                      <div key={bin.from} className="flex-1 h-full flex flex-col justify-end items-center gap-1" title={`${bin.count} runs from ${signedPercent(bin.from)} to ${signedPercent(bin.to)}`}>
                        <div
                          className={`w-full rounded-t transition-all ${bin.to <= 0 ? 'bg-accent-red/60' : bin.from <= sample.returns.p50 && sample.returns.p50 < bin.to ? 'bg-accent-blue' : 'bg-emerald-500/60'}`}
                          style={{ height: `${bin.count / Math.max(...sample.histogram.map(item => item.count)) * 80}%` }}
                        />
                        <span className="text-[9px] text-text-tertiary font-mono">{signedPercent(bin.from)}</span>
                      </div>
                    ))}
                  </div>
                  <p className="text-[11px] text-text-tertiary mt-3 leading-relaxed">
                    Each run draws {sample.trades} trades at random, with repeats, from this backtest. It shows how much the order and mix of these trades matters. It is not a forecast, and it cannot show market conditions that the backtest never met.
                  </p>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
