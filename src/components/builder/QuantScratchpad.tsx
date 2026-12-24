"use client"

import * as React from "react"
import { Terminal, Play, RefreshCw, Copy, Check, Sparkles, Code2, TrendingUp, TrendingDown, Activity, Zap, CheckCircle2, ShieldCheck, Layers, BarChart3, Clock, DollarSign, Sliders, ShieldAlert, FileJson, ArrowUpRight, ArrowDownRight, Award, Flame, Download, Send, AlertTriangle } from "lucide-react"
import { useBuilderStore } from "@/store/useBuilderStore"
import { indicatorSeries, type OHLCV } from "@/lib/backtester/engine"
import { chartPoints, historySummary, loadHistoricalMarket, simulateHistoricalMarket, type HistoricalBacktest } from "@/lib/builder/backtestHistory"
import { bootstrapTrades, minBootstrapTrades, signedPercent } from "@/lib/builder/monteCarlo"
import { TimeframeSchema, type Condition, type Indicator, type StrategyDSL, type Timeframe } from "@/lib/types/strategy"
import { toast } from "sonner"

export interface ComplexStrategyPreset {
  id: string;
  name: string;
  pair: string;
  timeframe: string;
  leverage: number;
  description: string;
  code: string;
  /** The same rules as the script, in the form that the backtester runs. */
  strategy: StrategyDSL;
}

const rule = (id: string, left: Indicator, comparator: Condition['comparator'], right: Condition['right'], logicalOperator: 'AND' | 'OR' = 'AND'): Condition =>
  ({ id, left, comparator, right, logicalOperator })
const line = (type: Indicator['type'], parameters?: Indicator['parameters']): Indicator => ({ type, ...(parameters ? { parameters } : {}) })

function scriptStrategy(name: string, symbol: string, timeframe: Timeframe, rules: Pick<StrategyDSL, 'entryConditions' | 'exitConditions' | 'riskParameters'>): StrategyDSL {
  return {
    name, description: 'Loaded from the Quant Scratchpad.', instruments: [{ symbol, assetClass: 'CRYPTO' }], timeframe, ...rules,
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 50 },
  }
}

export const COMPLEX_STRATEGY_PRESETS: ComplexStrategyPreset[] = [
  {
    id: "triple_ema",
    name: "Triple EMA + RSI Filter + Volatility Guard",
    pair: "BTC/USDT",
    timeframe: "1h",
    leverage: 1,
    description: "Multi-trend confirmation combining 20, 50 & 200 EMAs with RSI 14 oversold filtering and ATR volatility stops.",
    code: `// Triple EMA + RSI Filter + Volatility Guard
// Runs in this browser on closed Binance Spot candles

function evaluateStrategy(candles) {
  const latest = candles[candles.length - 1];
  const ema20 = calculateEMA(candles, 20);
  const ema50 = calculateEMA(candles, 50);
  const ema200 = calculateEMA(candles, 200);
  const rsi = calculateRSI(candles, 14);
  const atr = calculateATR(candles, 14);

  const isTrendBullish = ema20 > ema50 && ema50 > ema200;
  const isRsiValid = rsi > 45 && rsi < 68; // Avoid buying peak overbought
  const isLowVolatility = atr < (latest.close * 0.02);

  let action = "HOLD";
  if (isTrendBullish && isRsiValid && isLowVolatility) {
    action = "BUY_LONG";
  } else if (rsi > 78 || ema20 < ema50) {
    action = "CLOSE_POSITION";
  }

  return {
    timestamp: new Date().toISOString(),
    signal: action,
    indicators: { ema20, ema50, ema200, rsi: rsi.toFixed(1), atr: atr.toFixed(2) },
    riskBracket: { stopLoss: (latest.close - 2.5 * atr).toFixed(2), takeProfit: (latest.close + 5.0 * atr).toFixed(2) }
  };
}`,
    strategy: scriptStrategy('Triple EMA + RSI Filter', 'BTC/USDT', '1h', {
      entryConditions: [
        rule('fast', line('EMA', { period: 20 }), 'GREATER_THAN', line('EMA', { period: 50 })),
        rule('slow', line('EMA', { period: 50 }), 'GREATER_THAN', line('EMA', { period: 200 })),
        rule('rsi-low', line('RSI', { period: 14 }), 'GREATER_THAN', 45),
        rule('rsi-high', line('RSI', { period: 14 }), 'LESS_THAN', 68),
        rule('calm', line('ATR_PERCENT', { period: 14 }), 'LESS_THAN', 2),
      ],
      exitConditions: [
        rule('overbought', line('RSI', { period: 14 }), 'GREATER_THAN', 78, 'OR'),
        rule('trend-lost', line('EMA', { period: 20 }), 'LESS_THAN', line('EMA', { period: 50 })),
      ],
      riskParameters: { stopLossAtrMultiple: 2.5, takeProfitAtrMultiple: 5 },
    }),
  },
  {
    id: "bollinger_squeeze",
    name: "Bollinger Squeeze Breakout + Trailing Stop",
    pair: "SOL/USDT",
    timeframe: "15m",
    leverage: 1,
    description: "Detects tight Bollinger Band squeezing prior to explosive breakout surges, secured with a 1.8% trailing stop.",
    code: `// Bollinger Squeeze Breakout + Trailing Stop
// Runs in this browser on closed Binance Spot candles

function evaluateStrategy(candles) {
  const latest = candles[candles.length - 1];
  const bb = calculateBollingerBands(candles, 20, 2.0);
  const atr = calculateATR(candles, 14);
  const bandwidth = (bb.upper - bb.lower) / bb.middle;

  const isSqueezing = bandwidth < 0.035; // Tight squeeze
  const isUpperBreakout = latest.close > bb.upper;

  let action = "HOLD";
  if (isUpperBreakout) {
    action = "BUY_LONG";
  } else if (latest.close < bb.middle) {
    action = "CLOSE_POSITION";
  }

  return {
    timestamp: new Date().toISOString(),
    signal: action,
    metrics: { bandwidth: (bandwidth * 100).toFixed(2) + "%", upper: bb.upper.toFixed(2), lower: bb.lower.toFixed(2) },
    trailingStopPct: "1.8%"
  };
}`,
    strategy: scriptStrategy('Bollinger Squeeze Breakout', 'SOL/USDT', '15m', {
      entryConditions: [
        rule('tight', line('BOLLINGER_WIDTH', { period: 20, multiplier: 2 }), 'LESS_THAN', 3.5),
        rule('breakout', line('PRICE'), 'GREATER_THAN', line('BOLLINGER_UPPER', { period: 20, multiplier: 2 })),
      ],
      exitConditions: [rule('middle', line('PRICE'), 'LESS_THAN', line('BOLLINGER_MIDDLE', { period: 20 }))],
      riskParameters: { trailingStopPercentage: 1.8 },
    }),
  },
  {
    id: "macd_divergence",
    name: "MACD Histogram Cross + Volume Spike",
    pair: "ETH/USDT",
    timeframe: "4h",
    leverage: 1,
    description: "Identifies institutional momentum accumulation via MACD histogram zero-line crossover backed by 2.2x volume expansion.",
    code: `// MACD Histogram Cross + Volume Spike
// Runs in this browser on closed Binance Spot candles

function evaluateStrategy(candles) {
  const latest = candles[candles.length - 1];
  const macd = calculateMACD(candles, 12, 26, 9);
  const volSma = calculateVolumeSMA(candles, 20);

  const isMacdCrossover = macd.histogram > 0 && macd.prevHistogram <= 0;
  const isVolumeSpike = latest.volume > (volSma * 2.2);

  let action = "HOLD";
  if (isMacdCrossover && isVolumeSpike) {
    action = "BUY_LONG";
  } else if (macd.histogram < 0) {
    action = "CLOSE_POSITION";
  }

  return {
    timestamp: new Date().toISOString(),
    signal: action,
    macdData: { line: macd.line.toFixed(2), signal: macd.signal.toFixed(2), histogram: macd.histogram.toFixed(2) },
    volumeSurgeRatio: (latest.volume / volSma).toFixed(2) + "x"
  };
}`,
    strategy: scriptStrategy('MACD Crossover + Volume Spike', 'ETH/USDT', '4h', {
      entryConditions: [
        rule('macd', line('MACD_HISTOGRAM', { fast: 12, slow: 26, signal: 9 }), 'CROSSES_ABOVE', 0),
        rule('volume', line('VOLUME'), 'GREATER_THAN', line('VOLUME_SMA', { period: 20, factor: 2.2 })),
      ],
      exitConditions: [rule('macd-down', line('MACD_HISTOGRAM', { fast: 12, slow: 26, signal: 9 }), 'LESS_THAN', 0)],
      riskParameters: { stopLossPercentage: 4 },
    }),
  },
  {
    id: "mean_reversion",
    name: "VWAP Mean Reversion",
    pair: "AVAX/USDT",
    timeframe: "5m",
    leverage: 1,
    description: "Buys a close more than 3% below the session VWAP and sells the return to it.",
    code: `// VWAP Mean Reversion
// Runs in this browser on closed Binance Spot candles

function evaluateStrategy(candles) {
  const latest = candles[candles.length - 1];
  const vwap = calculateVWAP(candles);
  const rsi = calculateRSI(candles, 7);

  const isExtremeOversold = latest.close < (vwap * 0.97) && rsi < 22;

  let action = "HOLD";
  if (isExtremeOversold) {
    action = "BUY_LONG";
  } else if (latest.close >= vwap || rsi > 65) {
    action = "CLOSE_POSITION";
  }

  return {
    timestamp: new Date().toISOString(),
    signal: action,
    vwapDeviationPct: (((latest.close - vwap) / vwap) * 100).toFixed(2) + "%"
  };
}`,
    strategy: scriptStrategy('VWAP Mean Reversion', 'AVAX/USDT', '5m', {
      entryConditions: [
        rule('stretched', line('PRICE'), 'LESS_THAN', line('SESSION_VWAP', { factor: 0.97 })),
        rule('oversold', line('RSI', { period: 7 }), 'LESS_THAN', 22),
      ],
      exitConditions: [
        rule('at-vwap', line('PRICE'), 'GREATER_THAN_OR_EQUAL', line('SESSION_VWAP'), 'OR'),
        rule('recovered', line('RSI', { period: 7 }), 'GREATER_THAN', 65),
      ],
      riskParameters: { stopLossPercentage: 3 },
    }),
  }
];

type ScratchpadTab = "metrics" | "chart" | "trades" | "montecarlo" | "api" | "code" | "console"

/** The helpers a script can call. Each one reads the same indicator code as the backtester. */
function scriptHelpers() {
  const last = (indicator: Indicator, candles: OHLCV[], back = 1) => indicatorSeries(indicator, candles).at(-back) ?? NaN
  const bollinger = (type: Indicator['type'], candles: OHLCV[], period: number, multiplier: number) => last(line(type, { period, multiplier }), candles)
  return {
    calculateEMA: (candles: OHLCV[], period: number) => last(line('EMA', { period }), candles),
    calculateRSI: (candles: OHLCV[], period: number) => last(line('RSI', { period }), candles),
    calculateATR: (candles: OHLCV[], period: number) => last(line('ATR', { period }), candles),
    calculateBollingerBands: (candles: OHLCV[], period: number, multiplier: number) => ({
      upper: bollinger('BOLLINGER_UPPER', candles, period, multiplier),
      middle: bollinger('BOLLINGER_MIDDLE', candles, period, multiplier),
      lower: bollinger('BOLLINGER_LOWER', candles, period, multiplier),
    }),
    calculateMACD: (candles: OHLCV[], fast: number, slow: number, signal: number) => ({
      line: last(line('MACD', { fast, slow, signal }), candles),
      signal: last(line('MACD_SIGNAL', { fast, slow, signal }), candles),
      histogram: last(line('MACD_HISTOGRAM', { fast, slow, signal }), candles),
      prevHistogram: last(line('MACD_HISTOGRAM', { fast, slow, signal }), candles, 2),
    }),
    calculateVolumeSMA: (candles: OHLCV[], period: number) => last(line('VOLUME_SMA', { period }), candles),
    calculateVWAP: (candles: OHLCV[]) => last(line('SESSION_VWAP'), candles),
  }
}

const canvasOption = 'canvas'

export function QuantScratchpad() {
  const { strategyDSL, updateStrategy, setWorkspaceMode } = useBuilderStore()

  const [selectedPresetId, setSelectedPresetId] = React.useState<string>(canvasOption)
  const preset = COMPLEX_STRATEGY_PRESETS.find(p => p.id === selectedPresetId)
  const source = preset?.strategy ?? strategyDSL

  const [timeframeOverride, setTimeframeOverride] = React.useState<Timeframe>()
  const [leverageOverride, setLeverageOverride] = React.useState<number>()
  const timeframe = timeframeOverride ?? source?.timeframe ?? '15m'
  const leverage = leverageOverride ?? source?.action.leverage ?? source?.riskParameters.leverage ?? 1
  const tradingPair = source?.instruments[0]?.symbol ?? 'BTC/USDT'
  const [lookbackDays, setLookbackDays] = React.useState<number>(90)
  const [initialCapital] = React.useState<number>(10000)
  const [feePct] = React.useState<number>(0.1) // Binance Spot standard rate
  const [slippagePct] = React.useState<number>(0.03) // 0.03%

  const [code, setCode] = React.useState<string>(COMPLEX_STRATEGY_PRESETS[0].code)
  const [output, setOutput] = React.useState<string>("")
  const [isExecuting, setIsExecuting] = React.useState(false)
  const [activeTab, setActiveTab] = React.useState<ScratchpadTab>("metrics")

  // API Tester state
  const [apiEndpoint, setApiEndpoint] = React.useState<"/api/v1/orders" | "/api/parse-strategy" | "/api/quant-engine">("/api/v1/orders")
  const [apiResponse, setApiResponse] = React.useState<string>("")

  const [backtestResult, setBacktestResult] = React.useState<HistoricalBacktest | null>(null)
  const [backtestError, setBacktestError] = React.useState<string | null>(null)
  const requestRef = React.useRef<AbortController | null>(null)
  const sample = React.useMemo(
    () => activeTab === 'montecarlo' || activeTab === 'metrics' ? backtestResult && bootstrapTrades(backtestResult, initialCapital) : undefined,
    [activeTab, backtestResult, initialCapital],
  )

  const strategy = React.useMemo<StrategyDSL | null>(() => source && {
    ...source, timeframe,
    action: { ...source.action, leverage }, riskParameters: { ...source.riskParameters, ...(source.riskParameters.leverage ? { leverage } : {}) },
  }, [source, timeframe, leverage])

  // Backtest the selected strategy on real closed candles
  const handleRunFullBacktest = React.useCallback(async () => {
    requestRef.current?.abort()
    if (!strategy) return
    const controller = new AbortController()
    requestRef.current = controller
    setIsExecuting(true)
    setBacktestResult(null)
    setBacktestError(null)
    try {
      const config = { capital: initialCapital, days: lookbackDays, slippage: slippagePct, feeRate: feePct, benchmark: '' }
      const market = await loadHistoricalMarket(strategy, config, AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]))
      if (controller.signal.aborted) return
      const result = simulateHistoricalMarket(strategy, config, market)
      setBacktestResult(result)
      setOutput(JSON.stringify({
        strategy: strategy.name, pair: strategy.instruments[0].symbol, dataset: historySummary(result.history), leverage: `${leverage}x`,
        feePct, slippagePct, metrics: result.metrics, trades: result.trades.length,
      }, null, 2))
    } catch (error: unknown) {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : 'The backtest could not run.'
      setBacktestError(message)
      setOutput(`[ERROR] ${message}`)
    } finally {
      if (requestRef.current === controller) setIsExecuting(false)
    }
  }, [strategy, initialCapital, lookbackDays, slippagePct, feePct, leverage])

  React.useEffect(() => {
    void handleRunFullBacktest()
    return () => requestRef.current?.abort()
  }, [handleRunFullBacktest])

  const handleSelectPreset = (presetId: string) => {
    setSelectedPresetId(presetId)
    setTimeframeOverride(undefined)
    setLeverageOverride(undefined)
    const selected = COMPLEX_STRATEGY_PRESETS.find(p => p.id === presetId)
    if (selected) setCode(selected.code)
  }

  const handleEvalScript = async () => {
    setIsExecuting(true)
    try {
      const query = new URLSearchParams({ symbol: tradingPair, interval: timeframe, limit: '1000', source: 'binance_spot' })
      const response = await fetch(`/api/klines?${query}`, { cache: 'no-store', signal: AbortSignal.timeout(12_000) })
      if (!response.ok) throw new Error(`${tradingPair} ${timeframe} candles are unavailable.`)
      const { candles } = await response.json() as { candles: OHLCV[] }
      const helpers = scriptHelpers()
      const evaluate = new Function('candles', ...Object.keys(helpers), `${code}\nreturn evaluateStrategy(candles)`)
      const evalResult: unknown = evaluate(candles, ...Object.values(helpers))
      const closedAt = candles.at(-1)?.date
      setOutput(JSON.stringify({ pair: tradingPair, timeframe, source: 'Binance Spot', lastClosedCandle: closedAt, evalResult }, null, 2))
      setActiveTab("console")
      toast.success("The script ran on the latest closed candles.")
    } catch (error: unknown) {
      setOutput(`[ERROR] ${error instanceof Error ? error.message : 'The script could not run.'}`)
      setActiveTab("console")
      toast.error("The script could not run")
    } finally {
      setIsExecuting(false)
    }
  }

  const handleTestApi = async () => {
    setIsExecuting(true)
    setApiResponse("Sending a request to " + apiEndpoint + "...")

    try {
      let reqBody = {}
      if (apiEndpoint === "/api/v1/orders") {
        reqBody = { mode: "paper", symbol: tradingPair, side: "buy", type: "market", quantity: 0.5, leverage }
      } else if (apiEndpoint === "/api/parse-strategy") {
        reqBody = { text: "Buy BTC when 50 EMA crosses above 200 EMA with 2% stop loss" }
      } else {
        reqBody = { pair: tradingPair, initialCapital, leverage }
      }

      const res = await fetch(apiEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiEndpoint === "/api/v1/orders" ? { "Authorization": "Bearer at_live_paper_preview_key" } : {})
        },
        body: JSON.stringify(reqBody)
      })

      const json = await res.json()
      setApiResponse(JSON.stringify(json, null, 2))
      if (res.ok) toast.success(`${apiEndpoint} answered with ${res.status}`)
      else toast.error(`${apiEndpoint} answered with ${res.status}`)
    } catch (e: any) {
      setApiResponse(`[ERROR] ${e.message}`)
      toast.error("API Call Error")
    } finally {
      setIsExecuting(false)
    }
  }

  const handleExportEnterpriseAuditReport = () => {
    if (!backtestResult) return
    const auditData = {
      title: "AlgoText backtest report",
      generatedAt: new Date().toISOString(),
      strategy: strategy?.name,
      dataset: historySummary(backtestResult.history),
      tradingPair,
      timeframe,
      initialCapital: `$${initialCapital.toLocaleString()}`,
      leverage: `${leverage}x`,
      metrics: backtestResult.metrics,
      tradeLogsCount: backtestResult.trades.length,
      trades: backtestResult.trades
    }

    const blob = new Blob([JSON.stringify(auditData, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `algotext-quant-audit-${tradingPair.replace('/', '_')}-${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
    toast.success("Downloaded the backtest report")
  }

  const filteredTrades = backtestResult?.trades ?? []

  return (
    <div className="flex h-full w-full flex-col border-t border-bg-border bg-bg-surface overflow-hidden">
      {/* Top Header Bar */}
      <div className="flex h-[48px] shrink-0 items-center justify-between border-b border-bg-border bg-bg-base px-4 gap-3 overflow-x-auto">
        <div className="flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-text-primary">
            <Terminal className="h-4 w-4 text-accent-blue" />
            <span>Quant Engine</span>
            <span className="rounded bg-accent-blue/10 px-1.5 py-0.5 text-[10px] font-bold text-accent-blue border border-accent-blue/20">
              Binance Spot
            </span>
          </div>

          <div className="h-4 w-px bg-bg-border" />

          {/* Strategy Preset Selector */}
          <div className="flex items-center gap-1.5 rounded-lg bg-bg-surface border border-bg-border px-2.5 py-1">
            <Flame className="h-3.5 w-3.5 text-amber-500" />
            <span className="text-[11px] text-text-tertiary font-semibold">Strategy:</span>
            <select
              value={selectedPresetId}
              onChange={(e) => handleSelectPreset(e.target.value)}
              className="bg-transparent text-[11.5px] font-bold text-text-primary focus:outline-none cursor-pointer max-w-[240px] truncate"
            >
              <option value={canvasOption} className="bg-bg-surface text-text-primary">
                Canvas: {strategyDSL?.name ?? 'no strategy yet'}
              </option>
              {COMPLEX_STRATEGY_PRESETS.map((p) => (
                <option key={p.id} value={p.id} className="bg-bg-surface text-text-primary">
                  {p.name} ({p.pair})
                </option>
              ))}
            </select>
          </div>

          {/* Exchange Picker */}
          <div className="flex items-center gap-1.5 rounded-lg bg-bg-surface border border-bg-border px-2.5 py-1">
            <Layers className="h-3.5 w-3.5 text-accent-blue" />
            <span className="text-[11px] text-text-tertiary font-semibold">Venue:</span>
            <select
              value="binance_spot"
              disabled
              className="bg-transparent text-[11.5px] font-bold text-text-primary focus:outline-none cursor-pointer"
            >
              <option value="binance_spot" className="bg-bg-surface text-text-primary">Binance Spot candles</option>
            </select>
          </div>
        </div>

        {/* Controls Toolbar */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 bg-bg-surface border border-bg-border rounded-lg px-2 py-1 text-[11px]">
            <span className="text-text-tertiary">TF:</span>
            <select value={timeframe} onChange={(e) => setTimeframeOverride(TimeframeSchema.safeParse(e.target.value).data)} className="bg-transparent font-semibold text-text-primary focus:outline-none">
              {TimeframeSchema.options.map(frame => <option key={frame} value={frame}>{frame}</option>)}
            </select>
          </div>

          <div className="flex items-center gap-1 bg-bg-surface border border-bg-border rounded-lg px-2 py-1 text-[11px]">
            <span className="text-text-tertiary">Lookback:</span>
            <select value={lookbackDays} onChange={(e) => setLookbackDays(Number(e.target.value))} className="bg-transparent font-semibold text-text-primary focus:outline-none">
              <option value={7}>7D</option>
              <option value={30}>30D</option>
              <option value={90}>90D</option>
              <option value={180}>180D</option>
              <option value={365}>1Y</option>
            </select>
          </div>

          <div className="flex items-center gap-1 bg-bg-surface border border-bg-border rounded-lg px-2 py-1 text-[11px]">
            <span className="text-text-tertiary">Lev:</span>
            <select value={leverage} onChange={(e) => setLeverageOverride(Number(e.target.value))} className="bg-transparent font-bold text-accent-blue focus:outline-none">
              {![1, 5, 10, 20, 50, 100].includes(leverage) && <option value={leverage}>{leverage}x</option>}
              <option value={1}>1x</option>
              <option value={5}>5x</option>
              <option value={10}>10x</option>
              <option value={20}>20x</option>
              <option value={50}>50x</option>
              <option value={100}>100x</option>
            </select>
          </div>

          <button
            onClick={() => {
              if (preset && strategy) updateStrategy(structuredClone(strategy))
              setWorkspaceMode('canvas')
            }}
            className="flex items-center gap-1.5 rounded-lg bg-accent-blue/10 border border-accent-blue/30 px-3 py-1 text-[11px] font-bold text-accent-blue hover:bg-accent-blue hover:text-white transition-all shrink-0"
            title="Convert and load this strategy directly into the interactive Visual Node Canvas"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Open in Canvas</span>
          </button>

          <button
            onClick={handleRunFullBacktest}
            disabled={isExecuting}
            className="flex items-center gap-1.5 rounded-lg bg-accent-green px-3.5 py-1 text-[12px] font-bold text-white hover:bg-green-600 shadow-md disabled:opacity-50 transition-all shrink-0"
          >
            {isExecuting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            <span>Run Backtest</span>
          </button>
        </div>
      </div>

      {/* Sub-Navigation Tabs */}
      <div className="flex h-[36px] shrink-0 items-center justify-between border-b border-bg-border bg-bg-base px-4">
        <div className="flex items-center gap-2 overflow-x-auto scrollbar-none">
          <div className="flex rounded-md bg-bg-elevated p-0.5 border border-bg-border shrink-0">
            <button
              onClick={() => setActiveTab("metrics")}
              className={`px-3 py-1 text-[11px] font-semibold rounded transition-colors ${activeTab === "metrics" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              Metrics Overview
            </button>
            <button
              onClick={() => setActiveTab("chart")}
              className={`px-3 py-1 text-[11px] font-semibold rounded transition-colors ${activeTab === "chart" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              Equity Growth
            </button>
            <button
              onClick={() => setActiveTab("trades")}
              className={`px-3 py-1 text-[11px] font-semibold rounded transition-colors ${activeTab === "trades" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              Trade Log ({backtestResult?.trades.length || 0})
            </button>
            <button
              onClick={() => setActiveTab("montecarlo")}
              className={`px-3 py-1 text-[11px] font-semibold rounded transition-colors ${activeTab === "montecarlo" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              Monte Carlo
            </button>
            <button
              onClick={() => setActiveTab("api")}
              className={`px-3 py-1 text-[11px] font-semibold rounded transition-colors ${activeTab === "api" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              REST API Console
            </button>
            <button
              onClick={() => setActiveTab("code")}
              className={`px-3 py-1 text-[11px] font-semibold rounded transition-colors ${activeTab === "code" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              Script Editor
            </button>
            <button
              onClick={() => setActiveTab("console")}
              className={`px-3 py-1 text-[11px] font-semibold rounded transition-colors ${activeTab === "console" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              Logs
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3 text-[11px] shrink-0">
          <button onClick={handleExportEnterpriseAuditReport} className="text-accent-green font-bold hover:underline flex items-center gap-1">
            <Download className="h-3.5 w-3.5" /> Export Audit JSON
          </button>
          <span className="text-text-tertiary">•</span>
          <button onClick={handleEvalScript} className="text-accent-blue font-semibold hover:underline flex items-center gap-1">
            <Code2 className="h-3.5 w-3.5" /> Eval Script
          </button>
        </div>
      </div>

      {/* Main Display Body */}
      <div className="flex-1 overflow-y-auto p-4 scrollbar-thin scrollbar-thumb-bg-border bg-bg-surface">
        {!backtestResult && !["api", "code", "console"].includes(activeTab) && (
          <p className="text-[12px] text-text-secondary">
            {isExecuting ? 'Loading closed Binance Spot candles…' : backtestError ?? 'Build a strategy first, or select one above.'}
          </p>
        )}
        {backtestResult && !["api", "code", "console"].includes(activeTab) && (
          <p className="mb-3 text-[11px] text-text-tertiary">{strategy?.name}. {historySummary(backtestResult.history)}. Fees {feePct}%, slippage {slippagePct}%.</p>
        )}

        {/* Metrics Overview */}
        {activeTab === "metrics" && backtestResult && (
          <div className="space-y-4 max-w-7xl mx-auto">
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
              <div className="rounded-xl border border-bg-border bg-bg-base p-3.5 shadow-xs">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-text-tertiary block mb-1">Total Return</span>
                <span className={`font-mono text-[20px] font-bold ${backtestResult.metrics.totalReturnRaw >= 0 ? "text-accent-green" : "text-accent-red"}`}>
                  {backtestResult.metrics.totalReturn}
                </span>
                <span className="text-[10px] text-text-tertiary block mt-1">vs Benchmark {backtestResult.metrics.benchmarkReturn}</span>
              </div>

              <div className="rounded-xl border border-bg-border bg-bg-base p-3.5 shadow-xs">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-text-tertiary block mb-1">Win Rate</span>
                <span className="font-mono text-[20px] font-bold text-accent-green">
                  {backtestResult.metrics.winRate}
                </span>
                <span className="text-[10px] text-text-tertiary block mt-1">
                  {backtestResult.metrics.winningTrades} W / {backtestResult.metrics.losingTrades} L
                </span>
              </div>

              <div className="rounded-xl border border-bg-border bg-bg-base p-3.5 shadow-xs">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-text-tertiary block mb-1">Sharpe Ratio</span>
                <span className="font-mono text-[20px] font-bold text-accent-blue">
                  {backtestResult.metrics.sharpeRatio}
                </span>
                <span className="text-[10px] text-text-tertiary block mt-1">Sortino: {backtestResult.metrics.sortinoRatio}</span>
              </div>

              <div className="rounded-xl border border-bg-border bg-bg-base p-3.5 shadow-xs">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-text-tertiary block mb-1">Max Drawdown</span>
                <span className="font-mono text-[20px] font-bold text-amber-500">
                  {backtestResult.metrics.maxDrawdown}
                </span>
                <span className="text-[10px] text-text-tertiary block mt-1">Calmar: {backtestResult.metrics.calmarRatio}</span>
              </div>

              <div className="rounded-xl border border-bg-border bg-bg-base p-3.5 shadow-xs">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-text-tertiary block mb-1">Profit Factor</span>
                <span className="font-mono text-[20px] font-bold text-text-primary">
                  {backtestResult.metrics.profitFactor}
                </span>
                <span className="text-[10px] text-text-tertiary block mt-1">Expectancy: {backtestResult.metrics.expectancy}</span>
              </div>

              <div className="rounded-xl border border-bg-border bg-bg-base p-3.5 shadow-xs">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-text-tertiary block mb-1">Fee & Slippage</span>
                <span className="font-mono text-[16px] font-bold text-accent-red">
                  {backtestResult.metrics.feeCostTotal}
                </span>
                <span className="text-[10px] text-text-tertiary block mt-0.5">Slippage: {backtestResult.metrics.slippageCostTotal}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="rounded-xl border border-bg-border bg-bg-base p-4">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-[13px] font-bold text-text-primary flex items-center gap-1.5">
                    <ShieldAlert className="h-4 w-4 text-amber-500" />
                    Resampled Trades{sample ? ` (${sample.runs.toLocaleString()} Runs)` : ''}
                  </h4>
                </div>
                <div className="space-y-2.5 text-[12px]">
                  <div className="flex justify-between border-b border-bg-border/60 pb-1.5">
                    <span className="text-text-secondary">5th percentile return:</span>
                    <strong className="font-mono text-amber-500">{sample ? signedPercent(sample.returns.p5) : '—'}</strong>
                  </div>
                  <div className="flex justify-between border-b border-bg-border/60 pb-1.5">
                    <span className="text-text-secondary">1st percentile return:</span>
                    <strong className="font-mono text-accent-red">{sample ? signedPercent(sample.returns.p1) : '—'}</strong>
                  </div>
                  <div className="flex justify-between border-b border-bg-border/60 pb-1.5">
                    <span className="text-text-secondary">95th percentile drawdown:</span>
                    <strong className="font-mono text-accent-blue">{sample ? `-${sample.drawdown95.toFixed(1)}%` : '—'}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-text-secondary">Payoff Ratio (Avg Win / Loss):</span>
                    <strong className="font-mono text-accent-green">{backtestResult.metrics.payoffRatio}</strong>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-2 rounded-xl border border-bg-border bg-bg-base p-4">
                <h4 className="text-[13px] font-bold text-text-primary mb-3 flex items-center gap-1.5">
                  <BarChart3 className="h-4 w-4 text-accent-blue" />
                  Monthly Performance Returns Matrix ({tradingPair})
                </h4>
                <div className="grid grid-cols-6 gap-2">
                  {backtestResult.monthlyReturns.map((m, idx) => (
                    <div
                      key={idx}
                      className={`flex flex-col items-center justify-center rounded-xl p-2.5 border text-center ${
                        m.pnlPct >= 0 
                          ? "bg-accent-green/10 border-accent-green/30 text-accent-green" 
                          : "bg-accent-red/10 border-accent-red/30 text-accent-red"
                      }`}
                    >
                      <span className="text-[10px] font-bold uppercase">{m.month}</span>
                      <span className="font-mono text-[13px] font-bold mt-0.5">
                        {m.pnlPct >= 0 ? "+" : ""}{m.pnlPct}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Equity Growth Tab */}
        {activeTab === "chart" && backtestResult && (
          <div className="rounded-xl border border-bg-border bg-bg-base p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-[15px] font-bold text-text-primary">Strategy Equity Growth vs Benchmark (Buy & Hold)</h3>
                <p className="text-[11px] text-text-tertiary">Tested on {backtestResult.equityCurve.length.toLocaleString()} closed candles.</p>
              </div>
            </div>

            <div className="h-[320px] w-full bg-bg-surface rounded-xl border border-bg-border p-4 relative flex items-end">
              <svg className="h-full w-full overflow-visible" viewBox="0 0 800 300" preserveAspectRatio="none">
                <line x1="0" y1="75" x2="800" y2="75" stroke="var(--color-bg-border)" strokeDasharray="4 4" />
                <line x1="0" y1="150" x2="800" y2="150" stroke="var(--color-bg-border)" strokeDasharray="4 4" />
                <line x1="0" y1="225" x2="800" y2="225" stroke="var(--color-bg-border)" strokeDasharray="4 4" />

                {(() => {
                  const curve = chartPoints(backtestResult.equityCurve)
                  const values = curve.flatMap(point => [point.value, point.benchmark])
                  const min = Math.min(...values)
                  const span = Math.max(...values) - min || 1
                  const path = (key: 'value' | 'benchmark') => curve.map((point, i) =>
                    `${i ? 'L' : 'M'} ${i / (curve.length - 1) * 800} ${280 - (point[key] - min) / span * 260}`).join(' ')
                  return (
                    <>
                      <path d={path('benchmark')} fill="none" stroke="#64748B" strokeWidth="1.5" strokeDasharray="4 4" />
                      <path d={path('value')} fill="none" stroke="#3B82F6" strokeWidth="3" />
                    </>
                  )
                })()}
              </svg>
            </div>
          </div>
        )}

        {/* Monte Carlo Tab */}
        {activeTab === "montecarlo" && backtestResult && (
          <div className="rounded-xl border border-bg-border bg-bg-base p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-text-primary flex items-center gap-2">
                  <ShieldAlert className="h-5 w-5 text-amber-500" />
                  Resampled Trade Results
                </h3>
                <p className="text-xs text-text-tertiary">
                  {sample
                    ? `${sample.runs.toLocaleString()} runs, each drawing ${sample.trades} trades at random, with repeats, from this backtest. It is not a forecast.`
                    : `Resampling needs at least ${minBootstrapTrades} trades. This backtest has ${backtestResult.trades.length}.`}
                </p>
              </div>
            </div>

            {sample && (
              <>
                <div className="grid grid-cols-3 gap-4">
                  <div className="rounded-xl border border-accent-green/30 bg-accent-green/10 p-4">
                    <span className="text-[11px] font-bold uppercase text-accent-green block">95th Percentile</span>
                    <span className="font-mono text-2xl font-bold text-accent-green">{signedPercent(sample.returns.p95)}</span>
                  </div>
                  <div className="rounded-xl border border-accent-blue/30 bg-accent-blue/10 p-4">
                    <span className="text-[11px] font-bold uppercase text-accent-blue block">50th Percentile (Median)</span>
                    <span className="font-mono text-2xl font-bold text-accent-blue">{signedPercent(sample.returns.p50)}</span>
                  </div>
                  <div className="rounded-xl border border-accent-red/30 bg-accent-red/10 p-4">
                    <span className="text-[11px] font-bold uppercase text-accent-red block">5th Percentile</span>
                    <span className="font-mono text-2xl font-bold text-accent-red">{signedPercent(sample.returns.p5)}</span>
                  </div>
                </div>

                <div className="h-[240px] w-full bg-bg-surface rounded-xl border border-bg-border p-4 relative flex items-end">
                  <svg className="h-full w-full overflow-visible" viewBox="0 0 800 200" preserveAspectRatio="none">
                    {(() => {
                      const values = [...sample.paths.p5, ...sample.paths.p95]
                      const low = Math.min(...values)
                      const span = Math.max(...values) - low || 1
                      const path = (points: number[]) => points.map((value, i) =>
                        `${i ? 'L' : 'M'} ${i / (points.length - 1) * 800} ${190 - (value - low) / span * 180}`).join(' ')
                      return (
                        <>
                          <path d={path(sample.paths.p95)} fill="none" stroke="#22C55E" strokeWidth="2.5" />
                          <path d={path(sample.paths.p50)} fill="none" stroke="#3B82F6" strokeWidth="2.5" />
                          <path d={path(sample.paths.p5)} fill="none" stroke="#EF4444" strokeWidth="2.5" strokeDasharray="4 4" />
                        </>
                      )
                    })()}
                  </svg>
                </div>
              </>
            )}
          </div>
        )}

        {/* REST API Tester Console Tab */}
        {activeTab === "api" && (
          <div className="rounded-xl border border-bg-border bg-bg-base p-6 space-y-4 font-mono text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm text-text-primary flex items-center gap-2">
                <Terminal className="h-4 w-4 text-accent-blue" />
                Live REST API Endpoint Console
              </h3>
              <div className="flex items-center gap-2">
                <select
                  value={apiEndpoint}
                  onChange={(e) => setApiEndpoint(e.target.value as any)}
                  className="bg-bg-surface border border-bg-border rounded-lg px-3 py-1.5 font-bold text-accent-blue focus:outline-none cursor-pointer"
                >
                  <option value="/api/v1/orders">POST /api/v1/orders (Paper Request)</option>
                  <option value="/api/parse-strategy">POST /api/parse-strategy (NLP Parser)</option>
                  <option value="/api/quant-engine">POST /api/quant-engine (Run Backtest)</option>
                </select>
                <button
                  onClick={handleTestApi}
                  disabled={isExecuting}
                  className="flex items-center gap-1.5 rounded-lg bg-accent-blue px-4 py-1.5 font-bold text-white hover:bg-blue-600 shadow-md transition-all"
                >
                  <Send className="h-3.5 w-3.5" /> Execute Call
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-bg-border bg-bg-surface p-4 text-text-primary overflow-auto max-h-[360px]">
              <pre className="whitespace-pre-wrap">{apiResponse || "// Select API endpoint above and click Execute Call to view live JSON response."}</pre>
            </div>
          </div>
        )}

        {/* Trade Log Tab */}
        {activeTab === "trades" && backtestResult && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-bold text-text-primary">Executed Trades Log ({filteredTrades.length})</span>
            </div>

            <div className="overflow-hidden rounded-xl border border-bg-border bg-bg-base">
              <table className="w-full text-left font-mono text-[11.5px]">
                <thead className="bg-bg-elevated text-text-tertiary border-b border-bg-border uppercase text-[10px] font-bold">
                  <tr>
                    <th className="p-2.5">Trade ID</th>
                    <th className="p-2.5">Entry Date</th>
                    <th className="p-2.5">Exit Date</th>
                    <th className="p-2.5">Side</th>
                    <th className="p-2.5">Entry / Exit Price</th>
                    <th className="p-2.5">Fee & Slippage</th>
                    <th className="p-2.5 text-right">Net PnL ($)</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTrades.map((t) => (
                    <tr key={t.id} className="border-b border-bg-border/40 hover:bg-bg-elevated/40">
                      <td className="p-2.5 font-bold text-text-primary">{t.id}</td>
                      <td className="p-2.5 text-text-secondary">{t.entryDate}</td>
                      <td className="p-2.5 text-text-secondary">{t.exitDate}</td>
                      <td className="p-2.5">
                        <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${t.side === 'BUY_LONG' ? 'bg-accent-green/10 text-accent-green' : 'bg-accent-red/10 text-accent-red'}`}>
                          {t.side} ({t.leverage}x)
                        </span>
                      </td>
                      <td className="p-2.5 text-text-primary">${Number(t.entryPrice.toPrecision(7))} → ${Number(t.exitPrice.toPrecision(7))}</td>
                      <td className="p-2.5 text-accent-red">${(t.feeCost + t.slippageCost).toFixed(2)}</td>
                      <td className={`p-2.5 text-right font-bold ${t.netPnl >= 0 ? 'text-accent-green' : 'text-accent-red'}`}>
                        {t.netPnl >= 0 ? '+' : ''}${t.netPnl} ({t.pnlPercent}%)
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Quant Code Editor Tab */}
        {activeTab === "code" && (
          <div className="flex flex-col h-[480px] rounded-xl border border-bg-border bg-bg-base p-3 font-mono text-[12px]">
            <span className="text-[10.5px] text-text-tertiary mb-2 block">// Custom Quantitative Strategy Script</span>
            <textarea
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="flex-1 w-full bg-transparent text-text-primary outline-none resize-none leading-relaxed"
              spellCheck={false}
            />
          </div>
        )}

        {/* Console Tab */}
        {activeTab === "console" && (
          <div className="rounded-xl border border-bg-border bg-bg-base p-4 font-mono text-[12px] leading-relaxed text-text-primary overflow-auto max-h-[480px]">
            <pre className="whitespace-pre-wrap">{output || "// Console output idle. Run backtest or eval script above."}</pre>
          </div>
        )}
      </div>
    </div>
  )
}
