"use client"

import * as React from "react"
import { useBuilderStore } from "@/store/useBuilderStore"
import { 
  BarChart3, TrendingUp, TrendingDown, RefreshCw, Sliders, Play, 
  Download, Search, Filter, ShieldCheck, Zap, AlertTriangle, 
  Dna, ArrowUpRight, ArrowDownRight, Layers, HelpCircle, Activity,
  ChevronRight, Calendar, DollarSign, Percent, Scale, Gauge, ArrowRight
} from "lucide-react"
import { 
  ResponsiveContainer, AreaChart, Area, LineChart, Line, 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Cell, ReferenceLine
} from "recharts"
import { toast } from "sonner"
import { chartPoints, historySummary, testedPeriod } from "@/lib/builder/backtestHistory"
import { bootstrapTrades, minBootstrapTrades, signedPercent } from "@/lib/builder/monteCarlo"
import { measureSensitivity, type SensitivityGrid } from "@/lib/optimizer/geneticEngine"

export function DeepBacktestStudio() {
  const {
    strategyDSL,
    strategyName,
    tradingPair,
    timeframe,
    backtestResult,
    backtestHistory,
    backtestError,
    isBacktesting,
    runHistoricalBacktest,
    backtestCapital,
    backtestDays,
    backtestSlippage,
    backtestFeeRate,
    backtestBenchmark,
    setBacktestConfig,
    runCustomBacktest,
    setIsDeployModalOpen,
    setIsOptimizerModalOpen,
    setWorkspaceMode
  } = useBuilderStore()

  const [activeTab, setActiveTab] = React.useState<'overview' | 'trades' | 'monthly' | 'montecarlo' | 'sensitivity'>('overview')
  const [simulationLatency, setSimulationLatency] = React.useState<number | null>(null)

  // Filter and search state for trades ledger
  const [tradeSearch, setTradeSearch] = React.useState('')
  const [tradeSideFilter, setTradeSideFilter] = React.useState<'ALL' | 'LONG' | 'SHORT'>('ALL')
  const [tradeOutcomeFilter, setTradeOutcomeFilter] = React.useState<'ALL' | 'WIN' | 'LOSS'>('ALL')
  const [tradeReasonFilter, setTradeReasonFilter] = React.useState<string>('ALL')

  // Run backtest if none exists
  React.useEffect(() => {
    if (!backtestResult && strategyDSL) {
      runCustomBacktest()
    }
  }, [backtestResult, strategyDSL, runCustomBacktest])

  const handleRunSimulation = async () => {
    const t0 = performance.now()
    const completed = await runHistoricalBacktest()
    if (!completed) return // The store has already explained the problem.
    setSimulationLatency(Math.round(performance.now() - t0))
    toast.success(`Backtest completed over ${testedPeriod(completed.history)}`)
  }

  const result = backtestResult
  const curve = React.useMemo(() => backtestResult ? chartPoints(backtestResult.equityCurve) : [], [backtestResult])

  // CSV Export for Trades
  const handleExportCSV = () => {
    if (!result || !result.trades.length) {
      toast.error("No trade data to export")
      return
    }

    const headers = ["Trade #", "Entry Date", "Exit Date", "Instrument", "Side", "Entry Price", "Exit Price", "Gross PnL", "Fee Drag", "Slippage Drag", "Net PnL", "Return %", "Exit Reason"]
    const rows = result.trades.map((t, i) => [
      i + 1,
      t.entryDate,
      t.exitDate,
      t.pair,
      t.side === 'BUY_LONG' ? 'LONG' : 'SHORT',
      t.entryPrice.toFixed(2),
      t.exitPrice.toFixed(2),
      t.grossPnl.toFixed(2),
      t.feeCost.toFixed(2),
      t.slippageCost.toFixed(2),
      t.netPnl.toFixed(2),
      t.pnlPercent.toFixed(2) + '%',
      t.reason
    ])

    const csvContent = "data:text/csv;charset=utf-8," + [headers.join(","), ...rows.map(e => e.join(","))].join("\n")
    const encodedUri = encodeURI(csvContent)
    const link = document.createElement("a")
    link.setAttribute("href", encodedUri)
    link.setAttribute("download", `${strategyName.replace(/\s+/g, '_')}_backtest_trades.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    toast.success("Trade execution log exported to CSV!")
  }

  // Filtered trades
  const filteredTrades = React.useMemo(() => {
    if (!result?.trades) return []
    return result.trades.filter(t => {
      if (tradeSearch) {
        const query = tradeSearch.toLowerCase()
        const matchesId = t.id.toLowerCase().includes(query)
        const matchesPair = t.pair.toLowerCase().includes(query)
        const matchesReason = t.reason.toLowerCase().includes(query)
        if (!matchesId && !matchesPair && !matchesReason) return false
      }
      if (tradeSideFilter === 'LONG' && t.side !== 'BUY_LONG') return false
      if (tradeSideFilter === 'SHORT' && t.side !== 'SELL_SHORT') return false
      if (tradeOutcomeFilter === 'WIN' && t.netPnl <= 0) return false
      if (tradeOutcomeFilter === 'LOSS' && t.netPnl > 0) return false
      if (tradeReasonFilter !== 'ALL' && t.reason !== tradeReasonFilter) return false
      return true
    })
  }, [result?.trades, tradeSearch, tradeSideFilter, tradeOutcomeFilter, tradeReasonFilter])

  // Calculate trade summary stats
  const tradeStats = React.useMemo(() => {
    if (!result?.trades.length) return null
    const wins = result.trades.filter(t => t.netPnl > 0)
    const losses = result.trades.filter(t => t.netPnl <= 0)
    const avgWin = wins.length ? wins.reduce((s, t) => s + t.netPnl, 0) / wins.length : 0
    const avgLoss = losses.length ? Math.abs(losses.reduce((s, t) => s + t.netPnl, 0) / losses.length) : 0
    const maxWin = wins.length ? Math.max(...wins.map(t => t.netPnl)) : 0
    const maxLoss = losses.length ? Math.min(...losses.map(t => t.netPnl)) : 0

    return {
      avgWin,
      avgLoss,
      maxWin,
      maxLoss,
      winCount: wins.length,
      lossCount: losses.length,
      payoff: avgLoss > 0 ? (avgWin / avgLoss).toFixed(2) : 'N/A'
    }
  }, [result?.trades])

  const sample = React.useMemo(
    () => activeTab === 'montecarlo' && result ? bootstrapTrades(result, backtestCapital) : undefined,
    [activeTab, result, backtestCapital],
  )
  const setbacks = React.useMemo(() => {
    let streak = 0
    let longestStreak = 0
    for (const trade of result?.trades ?? []) {
      streak = trade.netPnl < 0 ? streak + 1 : 0
      longestStreak = Math.max(longestStreak, streak)
    }
    const worst = result?.trades.length ? result.trades.reduce((a, b) => b.netPnl < a.netPnl ? b : a) : undefined
    const worstMonth = result?.monthlyReturns.length ? result.monthlyReturns.reduce((a, b) => b.pnlPct < a.pnlPct ? b : a) : undefined
    return { longestStreak, worst, worstMonth }
  }, [result])

  // Neighbouring parameter values are backtested on the same candles when the tab opens.
  const [sensitivity, setSensitivity] = React.useState<{ key: string; grid?: SensitivityGrid; error?: string }>()
  const sensitivityKey = JSON.stringify([strategyDSL, backtestDays, backtestFeeRate, backtestSlippage, backtestCapital])
  React.useEffect(() => {
    if (activeTab !== 'sensitivity') return
    const controller = new AbortController()
    const strategy = useBuilderStore.getState().strategyDSL
    if (!strategy) return
    const config = { capital: backtestCapital, days: backtestDays, feeRate: backtestFeeRate, slippage: backtestSlippage, benchmark: '' }
    measureSensitivity(strategy, config, controller.signal)
      .then(grid => setSensitivity({ key: sensitivityKey, grid }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setSensitivity({ key: sensitivityKey, error: error instanceof Error ? error.message : 'The parameters could not be tested.' })
      })
    return () => controller.abort()
  }, [activeTab, sensitivityKey, backtestCapital, backtestDays, backtestFeeRate, backtestSlippage])
  const currentSensitivity = sensitivity?.key === sensitivityKey ? sensitivity : undefined
  const grid = currentSensitivity?.grid

  return (
    <div className="flex h-full w-full flex-col bg-bg-base overflow-hidden">
      {/* ═══ Header Bar: Simulation Status & Primary Actions ═══ */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-bg-border bg-bg-surface px-5">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent-blue/15 text-accent-blue border border-accent-blue/30 shadow-xs">
            <BarChart3 className="h-4.5 w-4.5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[14px] font-bold text-text-primary tracking-tight">
                Deep Backtest Studio
              </h2>
              <span className="text-[11px] font-bold text-text-secondary bg-bg-elevated px-2 py-0.5 rounded-md border border-bg-border">
                {strategyName}
              </span>
              <span className="text-[10px] font-mono text-accent-blue bg-accent-blue/10 border border-accent-blue/20 px-1.5 py-0.5 rounded">
                {tradingPair} • {timeframe}
              </span>
            </div>
            <p className="text-[10.5px] text-text-tertiary">
              {backtestHistory ? historySummary(backtestHistory) : isBacktesting ? 'Loading closed Binance Spot candles…' : backtestError ?? 'Tests the strategy on closed Binance Spot candles'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {simulationLatency !== null && (
            <span className="text-[10.5px] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-1 rounded-lg">
              ⚡ Last run: {simulationLatency}ms
            </span>
          )}

          {/* Genetic Parameter Optimizer Trigger */}
          <button
            onClick={() => setIsOptimizerModalOpen(true)}
            className="flex items-center gap-1.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-400 px-3 py-1.5 text-[11.5px] font-bold transition-all shadow-xs cursor-pointer"
            title="Run Genetic Multi-Parameter Auto-Optimizer"
          >
            <Dna className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Genetic Optimizer</span>
          </button>

          {/* Re-run Simulation Button */}
          <button
            onClick={handleRunSimulation}
            disabled={isBacktesting}
            className="flex items-center gap-1.5 rounded-xl bg-accent-blue hover:bg-accent-blue/90 text-white px-3.5 py-1.5 text-[11.5px] font-bold shadow-md shadow-accent-blue/25 transition-all cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isBacktesting ? 'animate-spin' : ''}`} />
            <span>{isBacktesting ? 'Simulating...' : 'Re-Run Simulation'}</span>
          </button>

          {/* Deploy Strategy */}
          <button
            onClick={() => setIsDeployModalOpen(true)}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-500 hover:from-emerald-500 hover:to-teal-400 text-white px-3.5 py-1.5 text-[11.5px] font-bold shadow-md shadow-emerald-600/25 transition-all cursor-pointer"
          >
            <Zap className="h-3.5 w-3.5 fill-current" />
            <span>Deploy</span>
          </button>
        </div>
      </div>

      {/* ═══ Simulation Parameter Calibration Toolbar ═══ */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-bg-border bg-bg-surface/60 px-5 py-2.5 backdrop-blur-sm z-10 text-[11px]">
        <div className="flex flex-wrap items-center gap-3">
          {/* Initial Capital */}
          <div className="flex items-center gap-1.5 bg-bg-base px-2.5 py-1 rounded-xl border border-bg-border">
            <DollarSign className="h-3.5 w-3.5 text-text-tertiary" />
            <span className="text-text-tertiary font-medium">Initial Capital:</span>
            <select
              value={backtestCapital}
              onChange={(e) => {
                const val = Number(e.target.value)
                setBacktestConfig({ capital: val })
                runCustomBacktest({ capital: val })
              }}
              className="bg-transparent font-mono font-bold text-accent-blue outline-none cursor-pointer"
            >
              <option value={5000}>$5,000</option>
              <option value={10000}>$10,000</option>
              <option value={25000}>$25,000</option>
              <option value={50000}>$50,000</option>
              <option value={100000}>$100,000</option>
              <option value={500000}>$500,000</option>
            </select>
          </div>

          {/* Simulation Horizon */}
          <div className="flex items-center gap-1.5 bg-bg-base px-2.5 py-1 rounded-xl border border-bg-border">
            <Calendar className="h-3.5 w-3.5 text-text-tertiary" />
            <span className="text-text-tertiary font-medium">Lookback Horizon:</span>
            <select
              value={backtestDays}
              onChange={(e) => {
                const val = Number(e.target.value)
                setBacktestConfig({ days: val })
                runCustomBacktest({ days: val })
              }}
              className="bg-transparent font-mono font-bold text-accent-blue outline-none cursor-pointer"
            >
              <option value={30}>30 Days (1M)</option>
              <option value={60}>60 Days (2M)</option>
              <option value={90}>90 Days (Quarter)</option>
              <option value={180}>180 Days (Half Year)</option>
              <option value={365}>365 Days (1 Year)</option>
              <option value={730}>730 Days (2 Years)</option>
            </select>
          </div>

          {/* Commission Tier */}
          <div className="flex items-center gap-1.5 bg-bg-base px-2.5 py-1 rounded-xl border border-bg-border">
            <Percent className="h-3.5 w-3.5 text-text-tertiary" />
            <span className="text-text-tertiary font-medium">Fee Model:</span>
            <select
              value={backtestFeeRate}
              onChange={(e) => {
                const val = Number(e.target.value)
                setBacktestConfig({ feeRate: val })
                runCustomBacktest({ feeRate: val })
              }}
              className="bg-transparent font-mono font-bold text-text-primary outline-none cursor-pointer"
            >
              <option value={0.1}>Binance Spot (0.1%)</option>
              <option value={0.02}>Maker (0.02%)</option>
              <option value={0.05}>Taker (0.05%)</option>
              <option value={0.015}>VIP Tier (0.015%)</option>
              <option value={0.0}>Zero-Fee Promo (0.0%)</option>
            </select>
          </div>

          {/* Slippage Model */}
          <div className="flex items-center gap-1.5 bg-bg-base px-2.5 py-1 rounded-xl border border-bg-border">
            <Scale className="h-3.5 w-3.5 text-text-tertiary" />
            <span className="text-text-tertiary font-medium">Slippage:</span>
            <select
              value={backtestSlippage}
              onChange={(e) => {
                const val = Number(e.target.value)
                setBacktestConfig({ slippage: val })
                runCustomBacktest({ slippage: val })
              }}
              className="bg-transparent font-mono font-bold text-text-primary outline-none cursor-pointer"
            >
              <option value={0.01}>Tight (0.01%)</option>
              <option value={0.03}>Realistic (0.03%)</option>
              <option value={0.05}>Volatile (0.05%)</option>
              <option value={0.1}>High Friction (0.10%)</option>
            </select>
          </div>

          {/* Benchmark */}
          <div className="flex items-center gap-1.5 bg-bg-base px-2.5 py-1 rounded-xl border border-bg-border">
            <Gauge className="h-3.5 w-3.5 text-text-tertiary" />
            <span className="text-text-tertiary font-medium">Benchmark:</span>
            <select
              value={backtestBenchmark}
              onChange={(e) => {
                const val = e.target.value
                setBacktestConfig({ benchmark: val })
                runCustomBacktest({ benchmark: val })
              }}
              className="bg-transparent font-mono font-bold text-text-primary outline-none cursor-pointer"
            >
              <option value="BTC/USDT">BTC/USDT Buy & Hold</option>
              <option value="ETH/USDT">ETH/USDT Buy & Hold</option>
              <option value="SOL/USDT">SOL/USDT Buy & Hold</option>
            </select>
          </div>
        </div>

        {/* View on Canvas Link */}
        <button
          onClick={() => setWorkspaceMode('canvas')}
          className="flex items-center gap-1 text-text-secondary hover:text-accent-blue font-semibold transition-colors"
        >
          <span>Visual Flow Graph</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* ═══ Subheader Tabs ═══ */}
      <div className="flex items-center justify-between border-b border-bg-border bg-bg-surface px-5 py-2">
        <div className="flex items-center gap-1">
          {[
            { id: 'overview', label: 'Performance Overview', icon: TrendingUp },
            { id: 'trades', label: `Execution Ledger (${result?.trades.length || 0})`, icon: Layers },
            { id: 'monthly', label: 'Monthly Return Matrix', icon: Calendar },
            { id: 'montecarlo', label: 'Monte Carlo VaR (1,000 Paths)', icon: ShieldCheck },
            { id: 'sensitivity', label: 'Parameter Sensitivity', icon: Sliders }
          ].map(tab => {
            const Icon = tab.icon
            const isActive = activeTab === tab.id
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                  isActive
                    ? 'bg-accent-blue text-white shadow-xs'
                    : 'text-text-secondary hover:text-text-primary hover:bg-bg-elevated'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>

        {activeTab === 'trades' && (
          <button
            onClick={handleExportCSV}
            className="flex items-center gap-1 rounded-xl bg-bg-elevated hover:bg-bg-border/60 text-text-primary border border-bg-border px-2.5 py-1 text-[11px] font-bold transition-all cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-accent-blue" />
            <span>Export CSV</span>
          </button>
        )}
      </div>

      {/* ═══ Main Content Viewport ═══ */}
      <div className="flex-1 overflow-y-auto p-5 scrollbar-thin scrollbar-thumb-bg-border">
        {/* KPI Metric Strip (Always visible across all tabs) */}
        {result && (
          <div className="mb-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="flex flex-col rounded-2xl border border-bg-border bg-bg-surface p-3 shadow-xs">
              <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">Total Return</span>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className={`text-[17px] font-bold font-mono ${
                  result.metrics.totalReturn.startsWith('+') ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {result.metrics.totalReturn}
                </span>
                <span className="text-[10px] font-mono text-text-tertiary">
                  vs {result.metrics.benchmarkReturn} B&H
                </span>
              </div>
            </div>

            <div className="flex flex-col rounded-2xl border border-bg-border bg-bg-surface p-3 shadow-xs">
              <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">Sharpe Ratio</span>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[17px] font-bold font-mono text-accent-blue">
                  {result.metrics.sharpeRatio}
                </span>
                <span className="text-[10px] text-text-tertiary">
                  Sortino: {result.metrics.sortinoRatio}
                </span>
              </div>
            </div>

            <div className="flex flex-col rounded-2xl border border-bg-border bg-bg-surface p-3 shadow-xs">
              <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">Win Rate</span>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[17px] font-bold font-mono text-emerald-400">
                  {result.metrics.winRate}
                </span>
                <span className="text-[10px] text-text-tertiary">
                  {result.metrics.winningTrades}W / {result.metrics.losingTrades}L
                </span>
              </div>
            </div>

            <div className="flex flex-col rounded-2xl border border-bg-border bg-bg-surface p-3 shadow-xs">
              <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">Max Drawdown</span>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[17px] font-bold font-mono text-rose-400">
                  {result.metrics.maxDrawdown}
                </span>
                <span className="text-[10px] text-text-tertiary">
                  Calmar: {result.metrics.calmarRatio}
                </span>
              </div>
            </div>

            <div className="flex flex-col rounded-2xl border border-bg-border bg-bg-surface p-3 shadow-xs">
              <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">Profit Factor</span>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[17px] font-bold font-mono text-indigo-400">
                  {result.metrics.profitFactor}
                </span>
                <span className="text-[10px] text-text-tertiary">
                  Payoff: {tradeStats?.payoff ?? '—'}
                </span>
              </div>
            </div>

            <div className="flex flex-col rounded-2xl border border-bg-border bg-bg-surface p-3 shadow-xs">
              <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">Total Trades</span>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-[17px] font-bold font-mono text-text-primary">
                  {result.metrics.totalTrades}
                </span>
                <span className="text-[10px] text-text-tertiary">
                  Duration: {result.metrics.avgDuration}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* ═══ TAB 1: OVERVIEW & EQUITY DYNAMICS ═══ */}
        {activeTab === 'overview' && result && (
          <div className="space-y-5">
            {/* Primary Equity Curve Chart */}
            <div className="rounded-2xl border border-bg-border bg-bg-surface p-4 shadow-sm">
              <div className="flex items-center justify-between mb-3 px-1">
                <div>
                  <h3 className="text-[13px] font-bold text-text-primary flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-accent-blue" />
                    <span>Portfolio Equity Growth vs Benchmark</span>
                  </h3>
                  <p className="text-[11px] text-text-tertiary">
                    Starting with ${backtestCapital.toLocaleString()} across {backtestHistory ? testedPeriod(backtestHistory) : `${backtestDays} days`} ({tradingPair} {timeframe})
                  </p>
                </div>
                <div className="flex items-center gap-4 text-[11px]">
                  <span className="flex items-center gap-1.5 font-bold text-accent-blue">
                    <span className="h-2 w-2 rounded-full bg-accent-blue" />
                    Strategy Equity
                  </span>
                  <span className="flex items-center gap-1.5 text-text-tertiary font-medium">
                    <span className="h-2 w-2 rounded-full bg-text-tertiary" />
                    {backtestBenchmark} Buy & Hold
                  </span>
                </div>
              </div>

              <div className="h-[280px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={curve}>
                    <defs>
                      <linearGradient id="deepEquityGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#3B82F6" stopOpacity={0.25} />
                        <stop offset="100%" stopColor="#3B82F6" stopOpacity={0.0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-bg-border)" opacity={0.6} vertical={false} />
                    <XAxis dataKey="date" stroke="#64748B" fontSize={10.5} tickLine={false} axisLine={false} />
                    <YAxis 
                      stroke="#64748B" 
                      fontSize={10.5} 
                      tickLine={false} 
                      axisLine={false} 
                      domain={['auto', 'auto']}
                      tickFormatter={(v) => `$${Math.round(v).toLocaleString()}`} 
                    />
                    <Tooltip 
                      contentStyle={{ backgroundColor: 'var(--color-bg-elevated)', border: '1px solid var(--color-bg-border)', borderRadius: '12px', fontSize: '12px', boxShadow: '0 8px 30px rgba(0,0,0,0.5)' }}
                      formatter={(value: any, name: any) => [`$${Number(value).toLocaleString()}`, name === 'value' ? 'Strategy' : 'Benchmark']}
                    />
                    <Area type="monotone" dataKey="value" stroke="#3B82F6" strokeWidth={2.5} fill="url(#deepEquityGrad)" dot={false} name="value" />
                    <Line type="monotone" dataKey="benchmark" stroke="#64748B" strokeWidth={1.5} strokeDasharray="4 3" dot={false} name="benchmark" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Underwater Drawdown Chart */}
            <div className="rounded-2xl border border-bg-border bg-bg-surface p-4 shadow-sm">
              <div className="flex items-center justify-between mb-3 px-1">
                <div>
                  <h3 className="text-[13px] font-bold text-text-primary flex items-center gap-2">
                    <TrendingDown className="h-4 w-4 text-rose-400" />
                    <span>Underwater Drawdown Profile</span>
                  </h3>
                  <p className="text-[11px] text-text-tertiary">
                    Percentage drawdown from peak portfolio equity over time
                  </p>
                </div>
                <div className="text-[11px] font-mono text-rose-400 font-bold bg-rose-500/10 border border-rose-500/20 px-2 py-0.5 rounded">
                  Peak Drawdown: {result.metrics.maxDrawdown}
                </div>
              </div>

              <div className="h-[140px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={curve}>
                    <defs>
                      <linearGradient id="drawdownGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#EF4444" stopOpacity={0.0} />
                        <stop offset="100%" stopColor="#EF4444" stopOpacity={0.3} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-bg-border)" opacity={0.6} vertical={false} />
                    <XAxis dataKey="date" stroke="#64748B" fontSize={10} tickLine={false} axisLine={false} />
                    <YAxis 
                      stroke="#64748B" 
                      fontSize={10} 
                      tickLine={false} 
                      axisLine={false} 
                      domain={['auto', 0]}
                      tickFormatter={(v) => `${v}%`} 
                    />
                    <Tooltip 
                      contentStyle={{ backgroundColor: 'var(--color-bg-elevated)', border: '1px solid var(--color-bg-border)', borderRadius: '12px', fontSize: '12px' }}
                      formatter={(val: any) => [`${val}%`, 'Drawdown']}
                    />
                    <ReferenceLine y={-5} stroke="#F59E0B" strokeDasharray="3 3" strokeOpacity={0.5} label={{ value: '-5% Soft SL', fill: '#F59E0B', fontSize: 9 }} />
                    <ReferenceLine y={-10} stroke="#EF4444" strokeDasharray="3 3" strokeOpacity={0.5} label={{ value: '-10% Danger Zone', fill: '#EF4444', fontSize: 9 }} />
                    <Area type="monotone" dataKey="drawdownPct" stroke="#EF4444" strokeWidth={2} fill="url(#drawdownGrad)" dot={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Trade Dispersion & Risk Breakdown Cards */}
            {tradeStats && (
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="rounded-xl border border-bg-border bg-bg-surface p-3">
                  <span className="text-[10px] font-bold text-text-tertiary uppercase">Avg Winning Trade</span>
                  <div className="mt-1 text-[15px] font-mono font-bold text-emerald-400">
                    +${tradeStats.avgWin.toFixed(2)}
                  </div>
                  <span className="text-[10px] text-text-tertiary">Max Win: +${tradeStats.maxWin.toFixed(2)}</span>
                </div>

                <div className="rounded-xl border border-bg-border bg-bg-surface p-3">
                  <span className="text-[10px] font-bold text-text-tertiary uppercase">Avg Losing Trade</span>
                  <div className="mt-1 text-[15px] font-mono font-bold text-rose-400">
                    -${tradeStats.avgLoss.toFixed(2)}
                  </div>
                  <span className="text-[10px] text-text-tertiary">Worst Loss: -${Math.abs(tradeStats.maxLoss).toFixed(2)}</span>
                </div>

                <div className="rounded-xl border border-bg-border bg-bg-surface p-3">
                  <span className="text-[10px] font-bold text-text-tertiary uppercase">Fee & Slippage Drag</span>
                  <div className="mt-1 text-[15px] font-mono font-bold text-amber-500">
                    {result.metrics.feeCostTotal}
                  </div>
                  <span className="text-[10px] text-text-tertiary">
                    Fees ({result.metrics.feeCostTotal}) + Slip ({result.metrics.slippageCostTotal})
                  </span>
                </div>

                <div className="rounded-xl border border-bg-border bg-bg-surface p-3">
                  <span className="text-[10px] font-bold text-text-tertiary uppercase">Expectancy</span>
                  <div className="mt-1 text-[15px] font-mono font-bold text-accent-blue">
                    {result.metrics.expectancy}
                  </div>
                  <span className="text-[10px] text-text-tertiary">Average result per exit</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ═══ TAB 2: TRADE EXECUTION LEDGER ═══ */}
        {activeTab === 'trades' && result && (
          <div className="space-y-3">
            {/* Filter controls */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-bg-border bg-bg-surface p-3 text-xs">
              <div className="flex items-center gap-2 flex-1 max-w-sm">
                <Search className="h-4 w-4 text-text-tertiary" />
                <input
                  type="text"
                  placeholder="Search by trade ID, asset pair, or exit reason..."
                  value={tradeSearch}
                  onChange={(e) => setTradeSearch(e.target.value)}
                  className="w-full bg-transparent text-text-primary placeholder:text-text-tertiary outline-none text-xs"
                />
              </div>

              <div className="flex items-center gap-2">
                {/* Side Filter */}
                <div className="flex items-center rounded-lg bg-bg-base p-0.5 border border-bg-border">
                  {(['ALL', 'LONG', 'SHORT'] as const).map(side => (
                    <button
                      key={side}
                      onClick={() => setTradeSideFilter(side)}
                      className={`px-2 py-0.5 text-[10.5px] font-bold rounded-md transition-all ${
                        tradeSideFilter === side ? 'bg-accent-blue text-white' : 'text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      {side}
                    </button>
                  ))}
                </div>

                {/* Outcome Filter */}
                <div className="flex items-center rounded-lg bg-bg-base p-0.5 border border-bg-border">
                  {(['ALL', 'WIN', 'LOSS'] as const).map(out => (
                    <button
                      key={out}
                      onClick={() => setTradeOutcomeFilter(out)}
                      className={`px-2 py-0.5 text-[10.5px] font-bold rounded-md transition-all ${
                        tradeOutcomeFilter === out ? 'bg-accent-blue text-white' : 'text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      {out}
                    </button>
                  ))}
                </div>

                {/* Exit Reason Filter */}
                <select
                  value={tradeReasonFilter}
                  onChange={(e) => setTradeReasonFilter(e.target.value)}
                  className="bg-bg-base text-text-primary text-[10.5px] font-bold px-2 py-1 rounded-lg border border-bg-border outline-none cursor-pointer"
                >
                  <option value="ALL">All Exits</option>
                  <option value="TAKE_PROFIT">Take Profit</option>
                  <option value="STOP_LOSS">Stop Loss</option>
                  <option value="TRAILING_STOP">Trailing Stop</option>
                  <option value="SIGNAL_EXIT">Signal Exit</option>
                  <option value="LIQUIDATION">Liquidation</option>
                </select>
              </div>
            </div>

            {/* Trades Table */}
            <div className="rounded-2xl border border-bg-border bg-bg-surface overflow-hidden shadow-xs">
              <div className="overflow-x-auto max-h-[480px] overflow-y-auto scrollbar-thin">
                <table className="w-full text-[11.5px] text-left">
                  <thead className="sticky top-0 bg-bg-elevated z-10 border-b border-bg-border text-[10px] font-bold text-text-tertiary uppercase tracking-wider">
                    <tr>
                      <th className="px-3.5 py-3">#</th>
                      <th className="px-3.5 py-3">Entry Time</th>
                      <th className="px-3.5 py-3">Exit Time</th>
                      <th className="px-3.5 py-3">Pair</th>
                      <th className="px-3.5 py-3">Side</th>
                      <th className="px-3.5 py-3 font-mono">Entry $</th>
                      <th className="px-3.5 py-3 font-mono">Exit $</th>
                      <th className="px-3.5 py-3 font-mono">Gross</th>
                      <th className="px-3.5 py-3 font-mono" title="Exchange commissions (maker/taker) + slippage + funding rate charges">Charges / Fees</th>
                      <th className="px-3.5 py-3 font-mono">Net PnL</th>
                      <th className="px-3.5 py-3 font-mono">Return</th>
                      <th className="px-3.5 py-3">Exit Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-bg-border/60">
                    {filteredTrades.length === 0 ? (
                      <tr>
                        <td colSpan={12} className="text-center py-12 text-text-tertiary">
                          No trades match the selected filter criteria.
                        </td>
                      </tr>
                    ) : (
                      filteredTrades.map((t, i) => (
                        <tr key={t.id} className="hover:bg-bg-elevated/50 transition-colors">
                          <td className="px-3.5 py-2.5 font-mono text-text-tertiary">{i + 1}</td>
                          <td className="px-3.5 py-2.5 font-mono text-text-secondary">{t.entryDate}</td>
                          <td className="px-3.5 py-2.5 font-mono text-text-secondary">{t.exitDate}</td>
                          <td className="px-3.5 py-2.5 font-bold text-text-primary">{t.pair}</td>
                          <td className="px-3.5 py-2.5">
                            <span className={`px-2 py-0.5 rounded text-[9.5px] font-bold ${
                              t.side === 'BUY_LONG' 
                                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30' 
                                : 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                            }`}>
                              {t.side === 'BUY_LONG' ? 'LONG' : 'SHORT'}
                            </span>
                          </td>
                          <td className="px-3.5 py-2.5 font-mono text-text-primary">${t.entryPrice.toFixed(2)}</td>
                          <td className="px-3.5 py-2.5 font-mono text-text-primary">${t.exitPrice.toFixed(2)}</td>
                          <td className={`px-3.5 py-2.5 font-mono font-semibold ${t.grossPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {t.grossPnl >= 0 ? '+' : ''}${t.grossPnl.toFixed(2)}
                          </td>
                          <td 
                            className="px-3.5 py-2.5 font-mono text-amber-500 font-semibold cursor-help"
                            title={`Fee: -$${t.feeCost.toFixed(2)} | Slip: -$${t.slippageCost.toFixed(2)}${t.fundingCost ? ` | Funding: -$${t.fundingCost.toFixed(2)}` : ''}`}
                          >
                            -${(t.feeCost + t.slippageCost + (t.fundingCost || 0)).toFixed(2)}
                          </td>
                          <td className={`px-3.5 py-2.5 font-mono font-bold ${t.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {t.netPnl >= 0 ? '+' : ''}${t.netPnl.toFixed(2)}
                          </td>
                          <td className={`px-3.5 py-2.5 font-mono font-bold ${t.pnlPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {t.pnlPercent >= 0 ? '+' : ''}{t.pnlPercent.toFixed(1)}%
                          </td>
                          <td className="px-3.5 py-2.5">
                            <span className={`px-2 py-0.5 rounded text-[9.5px] font-semibold ${
                              t.reason === 'TAKE_PROFIT' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' :
                              t.reason === 'STOP_LOSS' ? 'bg-rose-500/10 text-rose-400 border border-rose-500/20' :
                              t.reason === 'TRAILING_STOP' ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20' :
                              'bg-accent-blue/10 text-accent-blue border border-accent-blue/20'
                            }`}>
                              {t.reason.replace(/_/g, ' ')}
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

        {/* ═══ TAB 3: MONTHLY RETURN MATRIX ═══ */}
        {activeTab === 'monthly' && result && (
          <div className="space-y-5">
            <div className="rounded-2xl border border-bg-border bg-bg-surface p-4 shadow-sm">
              <h3 className="text-[13px] font-bold text-text-primary mb-1">Monthly Portfolio Performance</h3>
              <p className="text-[11px] text-text-tertiary mb-4">Net percentage return calculated per calendar month</p>
              
              <div className="h-[240px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={result.monthlyReturns}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-bg-border)" opacity={0.6} vertical={false} />
                    <XAxis dataKey="month" stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} />
                    <YAxis stroke="#64748B" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} />
                    <Tooltip 
                      contentStyle={{ backgroundColor: 'var(--color-bg-elevated)', border: '1px solid var(--color-bg-border)', borderRadius: '10px', fontSize: '12px' }}
                      formatter={(val: any) => [`${Number(val).toFixed(2)}%`, 'Monthly Return']}
                    />
                    <ReferenceLine y={0} stroke="var(--color-bg-border)" />
                    <Bar dataKey="pnlPct" radius={[6, 6, 0, 0]}>
                      {result.monthlyReturns.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.pnlPct >= 0 ? '#10B981' : '#F43F5E'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="rounded-2xl border border-bg-border bg-bg-surface p-4">
                <span className="text-[11px] font-bold text-text-tertiary uppercase">Positive Months</span>
                <div className="mt-1 text-[20px] font-bold text-emerald-400 font-mono">
                  {result.monthlyReturns.filter(m => m.pnlPct > 0).length} / {result.monthlyReturns.length}
                </div>
                <span className="text-[11px] text-text-tertiary">
                  {((result.monthlyReturns.filter(m => m.pnlPct > 0).length / (result.monthlyReturns.length || 1)) * 100).toFixed(0)}% profitable months
                </span>
              </div>

              <div className="rounded-2xl border border-bg-border bg-bg-surface p-4">
                <span className="text-[11px] font-bold text-text-tertiary uppercase">Best Month</span>
                <div className="mt-1 text-[20px] font-bold text-emerald-400 font-mono">
                  +{Math.max(...result.monthlyReturns.map(m => m.pnlPct), 0).toFixed(1)}%
                </div>
                <span className="text-[11px] text-text-tertiary">Highest single month ROI</span>
              </div>

              <div className="rounded-2xl border border-bg-border bg-bg-surface p-4">
                <span className="text-[11px] font-bold text-text-tertiary uppercase">Worst Month</span>
                <div className="mt-1 text-[20px] font-bold text-rose-400 font-mono">
                  {Math.min(...result.monthlyReturns.map(m => m.pnlPct), 0).toFixed(1)}%
                </div>
                <span className="text-[11px] text-text-tertiary">Maximum single month pullback</span>
              </div>
            </div>
          </div>
        )}

        {/* ═══ TAB 4: MONTE CARLO VaR & STRESS TEST ═══ */}
        {activeTab === 'montecarlo' && result && (
          <div className="space-y-5">
            <div className="rounded-2xl border border-bg-border bg-bg-surface p-5 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-[14px] font-bold text-text-primary flex items-center gap-2">
                    <ShieldCheck className="h-4.5 w-4.5 text-accent-blue" />
                    <span>Resampled Trade Results</span>
                  </h3>
                  <p className="text-[11px] text-text-tertiary">
                    {sample
                      ? `Each run draws ${sample.trades} trades at random, with repeats, from this backtest. It is not a forecast.`
                      : `Resampling needs at least ${minBootstrapTrades} trades. This backtest has ${result.trades.length}.`}
                  </p>
                </div>
                {sample && (
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-lg">
                      {sample.runs.toLocaleString()} Runs
                    </span>
                  </div>
                )}
              </div>

              {sample && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                  {[
                    { label: '5th Percentile Return', value: signedPercent(sample.returns.p5), color: 'text-amber-400', note: `5% of the runs ended below this. The median run returned ${signedPercent(sample.returns.p50)}.` },
                    { label: '1st Percentile Return', value: signedPercent(sample.returns.p1), color: 'text-rose-400', note: `1% of the runs ended below this. The 95th percentile returned ${signedPercent(sample.returns.p95)}.` },
                    { label: 'Runs With a Drawdown Above 15%', value: `${sample.deepDrawdownShare.toFixed(1)}%`, color: 'text-accent-blue', note: `The median drawdown between trades was ${sample.medianDrawdown.toFixed(1)}%, and 5% of the runs passed ${sample.drawdown95.toFixed(1)}%.` },
                  ].map(({ label, value, color, note }) => (
                    <div key={label} className="rounded-xl border border-bg-border bg-bg-base p-4">
                      <span className="text-[10.5px] font-bold text-text-tertiary uppercase">{label}</span>
                      <div className={`mt-1.5 text-[22px] font-bold font-mono ${color}`}>{value}</div>
                      <p className="text-[10.5px] text-text-tertiary mt-1">{note}</p>
                    </div>
                  ))}
                </div>
              )}

              <h4 className="text-[12px] font-bold text-text-primary uppercase tracking-wider mb-2.5">
                Worst Moments in This Backtest
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                {[
                  { label: 'Largest losing trade', value: setbacks.worst && setbacks.worst.netPnl < 0 ? `-$${Math.abs(setbacks.worst.netPnl).toFixed(2)}` : 'None', note: setbacks.worst && setbacks.worst.netPnl < 0 ? `Closed ${setbacks.worst.exitDate} by ${setbacks.worst.reason.replaceAll('_', ' ').toLowerCase()}.` : 'No trade lost money.' },
                  { label: 'Longest losing streak', value: `${setbacks.longestStreak} exits`, note: 'Losing exits in a row, counting each partial exit.' },
                  { label: 'Worst month', value: setbacks.worstMonth ? signedPercent(setbacks.worstMonth.pnlPct) : '—', note: setbacks.worstMonth?.month ?? 'No month was tested.' },
                ].map(({ label, value, note }) => (
                  <div key={label} className="rounded-xl border border-bg-border bg-bg-base p-3.5">
                    <div className="flex items-center justify-between font-bold text-text-primary mb-1">
                      <span>{label}</span>
                      <span className="text-amber-400 font-mono">{value}</span>
                    </div>
                    <p className="text-[10.5px] text-text-tertiary">{note}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ═══ TAB 5: PARAMETER SENSITIVITY GRID ═══ */}
        {activeTab === 'sensitivity' && (
          <div className="space-y-5">
            <div className="rounded-2xl border border-bg-border bg-bg-surface p-5 shadow-sm">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h3 className="text-[14px] font-bold text-text-primary flex items-center gap-2">
                    <Sliders className="h-4.5 w-4.5 text-accent-blue" />
                    <span>Parameter Sensitivity</span>
                  </h3>
                  <p className="text-[11px] text-text-tertiary">
                    {grid
                      ? `Sharpe ratio for each ${grid.columnLabel}${grid.rowLabel ? ` (columns) and ${grid.rowLabel} (rows)` : ''}. Every cell is a backtest on the same real candles. A result that depends on one exact value is fragile.`
                      : currentSensitivity?.error ?? 'Testing nearby values on real candles…'}
                  </p>
                </div>
                <button
                  onClick={() => setIsOptimizerModalOpen(true)}
                  className="flex items-center gap-1.5 rounded-xl bg-accent-blue/10 border border-accent-blue/30 text-accent-blue hover:bg-accent-blue hover:text-white px-3 py-1 text-xs font-bold transition-all"
                >
                  <Dna className="h-3.5 w-3.5" />
                  <span>Launch Genetic Sweeper</span>
                </button>
              </div>

              {grid && (
                <div className="overflow-x-auto">
                  <table className="w-full text-center text-xs border border-bg-border rounded-xl overflow-hidden">
                    <thead>
                      <tr className="bg-bg-elevated border-b border-bg-border text-text-tertiary font-bold text-[10px] uppercase">
                        <th className="p-3 border-r border-bg-border">{grid.rowLabel ? `${grid.rowLabel} / ${grid.columnLabel}` : grid.columnLabel}</th>
                        {grid.rows[0].cells.map(cell => <th key={cell.value} className="p-3">{cell.value}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {grid.rows.map((row, rIdx) => (
                        <tr key={rIdx} className="border-b border-bg-border">
                          <td className="p-3 bg-bg-elevated font-bold text-text-primary font-mono border-r border-bg-border">
                            {row.value ?? 'Sharpe'}
                          </td>
                          {row.cells.map(cell => {
                            const sharpe = cell.metrics?.trades ? cell.metrics.sharpeRatio : undefined
                            return (
                              <td
                                key={cell.value}
                                title={cell.metrics ? `${signedPercent(cell.metrics.totalReturnPct)} return, ${cell.metrics.trades} trades` : 'This combination would change what the rule means.'}
                                className={`p-3 font-mono font-bold transition-colors hover:bg-bg-elevated ${
                                  cell.isCurrent ? 'ring-2 ring-accent-blue ring-inset bg-accent-blue/10' : ''
                                }`}
                              >
                                <span className={sharpe !== undefined && sharpe >= 1 ? 'text-emerald-400' : sharpe !== undefined && sharpe > 0 ? 'text-accent-blue' : 'text-text-tertiary'}>
                                  {sharpe?.toFixed(2) ?? (cell.metrics ? 'No trades' : '—')}
                                </span>
                                {cell.isCurrent && (
                                  <span className="block text-[9px] text-accent-blue uppercase font-sans mt-0.5">
                                    Current
                                  </span>
                                )}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
