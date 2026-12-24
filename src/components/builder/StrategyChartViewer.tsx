"use client"

import * as React from "react"
import { useBuilderStore } from "@/store/useBuilderStore"
import { 
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, 
  Area, AreaChart, BarChart, Bar, Cell, ComposedChart, ReferenceLine 
} from 'recharts'
import { 
  type OHLCV,
  calculateEMA, calculateRSI, calculateBollingerBands, calculateMACD
} from '@/lib/backtester/engine'
import { historySummary, loadHistoricalMarket, simulateHistoricalMarket, testedPeriod, type HistoricalBacktest } from '@/lib/builder/backtestHistory'
import { strategyLines, type StrategyLine } from '@/lib/builder/chartIndicators'
import { formatMarketPrice, spotVenues } from '@/lib/prices/marketQuote'
import { ALL_ASSETS } from '@/lib/constants/assets'
import { useSpotQuotes } from '@/lib/prices/useSpotQuotes'
import { intervalMs, latestCloseTime } from '@/lib/paper/market'
import { TimeframeSchema } from '@/lib/types/strategy'
import { 
  TrendingUp, TrendingDown, ArrowUpRight, ArrowDownRight, Layers, Sliders, 
  Play, Pause, RefreshCw, Zap, ShieldCheck, BarChart3, LayoutGrid, CheckCircle2, 
  AlertTriangle, ChevronDown, ChevronUp, Eye, EyeOff, Activity, Crosshair, ArrowRight,
  Sun, Moon, CandlestickChart, Sparkles
} from "lucide-react"
import { toast } from "sonner"

function formatCryptoPrice(price: number | undefined | null): string {
  if (price === undefined || price === null || isNaN(price)) return '0.00'
  if (price >= 1000) return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (price >= 1) return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
  if (price >= 0.01) return price.toFixed(4)
  return price.toFixed(7)
}

function formatCryptoAmount(num: number | undefined | null): string {
  if (num === undefined || num === null || isNaN(num)) return '0'
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`
  return num.toFixed(2)
}

interface ChartDataPoint {
  index: number
  date: string
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  volume: number
  zigzag?: number | null
  ema20?: number
  ema50?: number
  ema200?: number
  bbUpper?: number
  bbLower?: number
  bbMiddle?: number
  rsi?: number
  macd?: number
  macdSignal?: number
  macdHist?: number
  tradeEvents?: TradeEvent[]
  /** Values of the strategy's own indicators, by line key. */
  lines?: Record<string, number | null>
}

interface TradeEvent {
  side: 'BUY_LONG' | 'SELL_SHORT' | 'EXIT'
  price: number
  label: string
  netPnl?: number
  pnlPct?: number
  reason: string
}

const lineColors = ['#e11d48', '#0891b2', '#7c3aed', '#ca8a04', '#16a34a', '#db2777', '#475569']
const maxChartBacktestCandles = 5_000
const exitLabels: Partial<Record<string, string>> = { TAKE_PROFIT: 'TP', STOP_LOSS: 'SL', TRAILING_STOP: 'TRAIL', END_OF_DATA: 'END' }

/**
 * Institutional ZigZag indicator: connects swing highs and swing lows
 * filtering out fluctuations smaller than deviationPct (default 1.8%).
 */
function calculateZigZag(
  candles: { high: number; low: number; close: number }[],
  deviationPct = 1.8
): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null)
  if (candles.length < 3) return result

  let lastSwingIdx = 0
  let lastSwingPrice = candles[0].close
  let swingType: 'high' | 'low' | null = null
  result[0] = lastSwingPrice

  for (let i = 1; i < candles.length; i++) {
    const high = candles[i].high
    const low = candles[i].low

    if (swingType === null) {
      if (high >= lastSwingPrice * (1 + deviationPct / 100)) {
        swingType = 'high'
        lastSwingIdx = i
        lastSwingPrice = high
        result[i] = high
      } else if (low <= lastSwingPrice * (1 - deviationPct / 100)) {
        swingType = 'low'
        lastSwingIdx = i
        lastSwingPrice = low
        result[i] = low
      }
    } else if (swingType === 'high') {
      if (high > lastSwingPrice) {
        result[lastSwingIdx] = null
        lastSwingIdx = i
        lastSwingPrice = high
        result[i] = high
      } else if (low <= lastSwingPrice * (1 - deviationPct / 100)) {
        swingType = 'low'
        lastSwingIdx = i
        lastSwingPrice = low
        result[i] = low
      }
    } else if (swingType === 'low') {
      if (low < lastSwingPrice) {
        result[lastSwingIdx] = null
        lastSwingIdx = i
        lastSwingPrice = low
        result[i] = low
      } else if (high >= lastSwingPrice * (1 + deviationPct / 100)) {
        swingType = 'high'
        lastSwingIdx = i
        lastSwingPrice = high
        result[i] = high
      }
    }
  }

  if (lastSwingIdx < candles.length - 1) {
    result[candles.length - 1] = candles[candles.length - 1].close
  }

  return result
}

export function StrategyChartViewer() {
  const { 
    strategyDSL, 
    strategyName, 
    tradingPair, 
    setTradingPair, 
    timeframe, 
    setTimeframe, 
    setWorkspaceMode,
    setIsDeployModalOpen,
    runBacktest,
    isBacktesting
  } = useBuilderStore()

  // Theme configuration: White Theme by default
  const [chartTheme, setChartTheme] = React.useState<'white' | 'dark'>('white')
  const isWhite = chartTheme === 'white'

  // Chart configuration state
  const [lookbackDays, setLookbackDays] = React.useState<number>(30)
  const [showZigzag, setShowZigzag] = React.useState<boolean>(true)
  const [showEma20, setShowEma20] = React.useState<boolean>(true)
  const [showEma50, setShowEma50] = React.useState<boolean>(true)
  const [showEma200, setShowEma200] = React.useState<boolean>(false)
  const [showBollinger, setShowBollinger] = React.useState<boolean>(true)
  const [showTrades, setShowTrades] = React.useState<boolean>(true)
  const [showStrategyLines, setShowStrategyLines] = React.useState<boolean>(true)
  const [subChartType, setSubChartType] = React.useState<string>('rsi')
  const [isBlotterOpen, setIsBlotterOpen] = React.useState<boolean>(true)
  const [isSimulating, setIsSimulating] = React.useState<boolean>(false)
  const [isLiveActive, setIsLiveActive] = React.useState<boolean>(true)
  const [chartMode, setChartMode] = React.useState<'area' | 'bar'>('area')

  // Chart dataset and backtest state
  const [chartSnapshot, setChartSnapshot] = React.useState<{ key: string; data: ChartDataPoint[]; lines: StrategyLine[]; backtest: HistoricalBacktest | null; issue?: string }>()
  const chartKey = `${tradingPair}:${timeframe}`
  const chartData = chartSnapshot?.key === chartKey ? chartSnapshot.data : []
  const backtestStats = chartSnapshot?.key === chartKey ? chartSnapshot.backtest : null
  const backtestIssue = chartSnapshot?.key === chartKey ? chartSnapshot.issue : undefined
  const lines = chartSnapshot?.key === chartKey ? chartSnapshot.lines : []
  const priceLines = showStrategyLines ? lines.filter(line => line.pane === 'price') : []
  const ownLines = lines.filter(line => line.pane === 'own')
  const ownLine = ownLines.find(line => line.key === subChartType)
  const pane = ownLine || ['volume', 'macd'].includes(subChartType) ? subChartType : 'rsi'
  const { ticker } = useSpotQuotes(tradingPair, isLiveActive)
  const priceChange = ticker?.change24h
  const venue = ticker?.source
  const requestVersion = React.useRef(0)

  const computeChartSeries = React.useCallback(async () => {
    const requestId = ++requestVersion.current
    setIsSimulating(true)
    try {
      const parsed = TimeframeSchema.safeParse(timeframe)
      if (!parsed.success) throw new Error('Invalid chart interval')
      const duration = intervalMs[parsed.data]

      // The strategy's trades and indicators come from the same history as every other backtest.
      let backtest: HistoricalBacktest | null = null
      let issue: string | undefined
      let ohlcv: OHLCV[] | undefined
      let strategySeries: StrategyLine[] = []
      if (strategyDSL?.instruments[0]?.symbol === tradingPair && strategyDSL.entryConditions.length) {
        try {
          const days = Math.min(lookbackDays, maxChartBacktestCandles * duration / intervalMs['1d'])
          const config = { capital: 10_000, days, slippage: 0.03, feeRate: 0.1, benchmark: '' }
          const market = await loadHistoricalMarket(strategyDSL, config, AbortSignal.timeout(30_000))
          if (requestId !== requestVersion.current) return
          ohlcv = market.bars
          strategySeries = strategyLines(strategyDSL, market.bars, market.series)
          backtest = simulateHistoricalMarket(strategyDSL, config, market)
          backtest.history.requestedDays = lookbackDays
        } catch (error: unknown) {
          issue = error instanceof Error ? error.message : 'The strategy could not be backtested.'
        }
      }
      if (!ohlcv) {
        const limit = Math.min(1000, Math.max(80, Math.ceil(lookbackDays * intervalMs['1d'] / duration)))
        const query = new URLSearchParams({ symbol: tradingPair, interval: timeframe, limit: String(limit) })
        if (venue) query.set('source', venue)
        const response = await fetch('/api/klines?' + query, { signal: AbortSignal.timeout(12_000), cache: 'no-store' })
        if (!response.ok) throw new Error('Live chart data unavailable')
        ohlcv = (await response.json() as { candles: OHLCV[] }).candles
      }
      if (requestId !== requestVersion.current) return

      const closes = ohlcv.map(d => d.close)
      const zigzagSeries = calculateZigZag(ohlcv, 1.8)
      const ema20 = calculateEMA(closes, 20)
      const ema50 = calculateEMA(closes, 50)
      const ema200 = calculateEMA(closes, 200)
      const bb = calculateBollingerBands(closes, 20, 2.0)
      const rsi = calculateRSI(closes, 14)
      const macd = calculateMACD(closes, 12, 26, 9)

      // A reversal closes one trade and opens another on the same candle, so each candle keeps a list.
      const events = new Map<string, TradeEvent[]>()
      const addEvent = (date: string, event: TradeEvent) => events.set(date, [...(events.get(date) ?? []), event])
      const opened = new Set<string>()
      for (const trade of backtest?.trades ?? []) {
        const entry = `${trade.entryDate}:${trade.side}:${trade.entryPrice}`
        if (!opened.has(entry)) {
          opened.add(entry) // Partial exits of one position share a single entry.
          addEvent(trade.entryDate, { side: trade.side === 'BUY_LONG' ? 'BUY_LONG' : 'SELL_SHORT', price: trade.entryPrice, label: trade.side === 'BUY_LONG' ? 'LONG ▲' : 'SHORT ▼', reason: 'ENTRY SIGNAL' })
        }
        addEvent(trade.exitDate, {
          side: 'EXIT', price: trade.exitPrice, label: `EXIT ${exitLabels[trade.reason] ?? 'CLOSE'}`,
          netPnl: trade.netPnl, pnlPct: trade.pnlPercent, reason: trade.reason.replaceAll('_', ' '),
        })
      }

      const compiled: ChartDataPoint[] = ohlcv.map((d, i) => ({
        index: i,
        date: d.date,
        timestamp: d.timestamp,
        open: d.open,
        high: d.high,
        low: d.low,
        close: d.close,
        volume: d.volume,
        zigzag: zigzagSeries[i] !== null ? +zigzagSeries[i]!.toFixed(4) : null,
        ema20: +ema20[i].toFixed(4),
        ema50: +ema50[i].toFixed(4),
        ema200: +ema200[i].toFixed(4),
        bbUpper: +bb.upper[i].toFixed(4),
        bbLower: +bb.lower[i].toFixed(4),
        bbMiddle: +bb.middle[i].toFixed(4),
        rsi: +rsi[i].toFixed(1),
        macd: +macd.macdLine[i].toFixed(4),
        macdSignal: +macd.signalLine[i].toFixed(4),
        macdHist: +macd.histogram[i].toFixed(4),
        tradeEvents: events.get(d.date),
        lines: Object.fromEntries(strategySeries.map(line => [line.key, line.values[i]])),
      }))

      setChartSnapshot({ key: chartKey, data: compiled.slice(-140), lines: strategySeries, backtest, issue })
      
    } catch {
      if (requestId === requestVersion.current) {
        setChartSnapshot(undefined)
      }
    } finally {
      if (requestId === requestVersion.current) setIsSimulating(false)
    }
  }, [chartKey, tradingPair, timeframe, venue, lookbackDays, strategyDSL])

  React.useEffect(() => {
    void computeChartSeries()
    const frame = TimeframeSchema.safeParse(timeframe)
    let previousClose = frame.success ? latestCloseTime(frame.data, Date.now()) : 0
    const timer = isLiveActive && frame.success ? setInterval(() => {
      const close = latestCloseTime(frame.data, Date.now())
      if (close !== previousClose) {
        previousClose = close
        void computeChartSeries()
      }
    }, 5_000) : undefined
    return () => {
      requestVersion.current++
      clearInterval(timer)
    }
  }, [computeChartSeries, isLiveActive, timeframe])

  // Custom Dot for Trade Executions
  const renderTradeMarkerDot = (props: any) => {
    if (!showTrades) return null
    const { cx, cy, payload } = props
    const event: TradeEvent | undefined = payload?.tradeEvents?.at(-1)
    if (!event) return null
    const isBuy = event.side === 'BUY_LONG'
    const isExit = event.side === 'EXIT'
    const isWin = (event.netPnl || 0) >= 0

    return (
      <g key={`trade-${payload.index}`}>
        <circle 
          cx={cx} 
          cy={cy} 
          r={5.5} 
          fill={isBuy ? "#10b981" : isExit ? (isWin ? "#0284c7" : "#ef4444") : "#f59e0b"} 
          stroke={isWhite ? "#ffffff" : "#090d16"} 
          strokeWidth={2}
          className="filter drop-shadow-sm cursor-pointer"
        />
      </g>
    )
  }

  // Custom High-Density Tooltip (Theme Responsive)
  const CustomChartTooltip = ({ active, payload }: any) => {
    if (!active || !payload || !payload.length) return null
    const pt: ChartDataPoint = payload[0]?.payload
    if (!pt) return null

    return (
      <div className={`rounded-xl border p-3 shadow-2xl backdrop-blur-md text-xs font-mono min-w-[220px] select-none z-50 ${
        isWhite 
          ? 'bg-white/95 border-slate-200 text-slate-900 shadow-slate-300/50' 
          : 'bg-slate-950/95 border-slate-700/80 text-slate-100 shadow-black/80'
      }`}>
        <div className={`flex items-center justify-between border-b pb-1.5 mb-2 ${isWhite ? 'border-slate-100' : 'border-slate-800'}`}>
          <span className={`font-bold ${isWhite ? 'text-slate-900' : 'text-slate-100'}`}>{pt.date}</span>
          <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
            isWhite ? 'bg-blue-50 text-blue-700 border border-blue-200' : 'bg-blue-500/15 text-blue-300'
          }`}>
            {timeframe}
          </span>
        </div>

        {/* OHLCV */}
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] mb-2">
          <div className="flex justify-between">
            <span className={isWhite ? 'text-slate-500' : 'text-slate-400'}>Open:</span>
            <span className="font-semibold">${formatCryptoPrice(pt.open)}</span>
          </div>
          <div className="flex justify-between">
            <span className={isWhite ? 'text-slate-500' : 'text-slate-400'}>Close:</span>
            <span className={`font-bold ${pt.close >= pt.open ? 'text-emerald-600' : 'text-rose-600'}`}>
              ${formatCryptoPrice(pt.close)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className={isWhite ? 'text-slate-500' : 'text-slate-400'}>High:</span>
            <span className="font-semibold">${formatCryptoPrice(pt.high)}</span>
          </div>
          <div className="flex justify-between">
            <span className={isWhite ? 'text-slate-500' : 'text-slate-400'}>Low:</span>
            <span className="font-semibold">${formatCryptoPrice(pt.low)}</span>
          </div>
        </div>

        {/* Technical Overlays */}
        <div className={`border-t pt-1.5 flex flex-col gap-1 text-[10.5px] ${isWhite ? 'border-slate-100' : 'border-slate-800'}`}>
          {showEma20 && pt.ema20 && (
            <div className="flex justify-between text-amber-600">
              <span>EMA (20):</span>
              <span className="font-semibold">${formatCryptoPrice(pt.ema20)}</span>
            </div>
          )}
          {showEma50 && pt.ema50 && (
            <div className="flex justify-between text-sky-600">
              <span>EMA (50):</span>
              <span className="font-semibold">${formatCryptoPrice(pt.ema50)}</span>
            </div>
          )}
          {showEma200 && pt.ema200 && (
            <div className="flex justify-between text-purple-600">
              <span>EMA (200):</span>
              <span className="font-semibold">${formatCryptoPrice(pt.ema200)}</span>
            </div>
          )}
          {showBollinger && pt.bbUpper && pt.bbLower && (
            <div className="flex justify-between text-teal-600 text-[10px]">
              <span>Bollinger (20,2):</span>
              <span>${formatCryptoPrice(pt.bbLower)} - ${formatCryptoPrice(pt.bbUpper)}</span>
            </div>
          )}
          {pt.rsi !== undefined && (
            <div className="flex justify-between text-violet-600">
              <span>RSI (14):</span>
              <span className="font-bold">{pt.rsi}</span>
            </div>
          )}
          {lines.map((line, index) => pt.lines?.[line.key] != null && (
            <div key={line.key} className="flex justify-between gap-3" style={{ color: lineColors[index % lineColors.length] }}>
              <span>{line.label}:</span>
              <span className="font-semibold">{line.pane === 'price' ? `$${formatCryptoPrice(pt.lines[line.key])}` : Number(pt.lines[line.key]!.toPrecision(5))}</span>
            </div>
          ))}
        </div>

        {/* Trade Execution Flag If Present */}
        {pt.tradeEvents?.map((event, eventIndex) => (
          <div key={eventIndex} className={`mt-2.5 p-2 rounded-lg border ${
            event.side === 'BUY_LONG' 
              ? (isWhite ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300')
              : event.side === 'EXIT'
              ? (event.netPnl || 0) >= 0 
                ? (isWhite ? 'bg-sky-50 border-sky-300 text-sky-800' : 'bg-sky-950/60 border-sky-500/40 text-sky-300')
                : (isWhite ? 'bg-rose-50 border-rose-300 text-rose-800' : 'bg-rose-950/60 border-rose-500/40 text-rose-300')
              : (isWhite ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-amber-950/60 border-amber-500/40 text-amber-300')
          }`}>
            <div className="flex items-center justify-between font-bold text-[11px]">
              <span>⚡ {event.label}</span>
              <span>${formatCryptoPrice(event.price)}</span>
            </div>
            {event.pnlPct !== undefined && (
              <div className="text-[10px] mt-1 flex justify-between font-mono">
                <span>Realized PnL:</span>
                <span className={`font-bold ${event.pnlPct >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {event.pnlPct >= 0 ? '+' : ''}{event.pnlPct}% (${event.netPnl?.toFixed(2)})
                </span>
              </div>
            )}
            <div className={`text-[9px] mt-0.5 ${isWhite ? 'text-slate-500' : 'text-slate-400'}`}>
              Trigger: {event.reason}
            </div>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className={`flex h-full w-full flex-col overflow-hidden select-none transition-colors duration-200 ${
      isWhite ? 'bg-white text-slate-800' : 'bg-[#070b12] text-slate-100'
    }`}>
      
      {/* ═══ Header 1: Asset Ticker & Timeframe Navigation ═══ */}
      <div className={`flex h-[52px] shrink-0 items-center justify-between border-b px-4 transition-colors ${
        isWhite ? 'bg-slate-50/90 border-slate-200 shadow-xs' : 'bg-[#090e17] border-slate-800/80'
      }`}>
        
        {/* Left: Asset Picker & Live Price Ticker */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <select
              value={tradingPair}
              onChange={(e) => setTradingPair(e.target.value)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-bold font-mono outline-none cursor-pointer transition-colors ${
                isWhite 
                  ? 'bg-white border-slate-300 text-slate-900 hover:border-blue-500 shadow-xs' 
                  : 'bg-slate-900 border-slate-700 text-white hover:border-accent-blue'
              }`}
            >
              {!ALL_ASSETS.some(asset => asset.symbol === tradingPair) && <option value={tradingPair}>{tradingPair}</option>}
              {ALL_ASSETS.map(asset => <option key={asset.symbol} value={asset.symbol}>{asset.symbol} • {asset.name}</option>)}
            </select>
            
            <div className="flex items-baseline gap-2 font-mono">
              <span className={`text-base font-extrabold flex items-center gap-1 ${isWhite ? 'text-slate-900' : 'text-white'}`}>
                {formatMarketPrice(ticker?.price, tradingPair)}
              </span>
              <span className={`flex items-center text-xs font-bold ${
                (priceChange ?? 0) >= 0 ? 'text-emerald-600' : 'text-rose-600'
              }`}>
                {priceChange === undefined ? '—' : <>
                  {priceChange >= 0 ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
                  {priceChange >= 0 ? '+' : ''}{priceChange.toFixed(2)}%
                </>}
              </span>
            </div>

            {ticker && (
              <div className={`hidden 2xl:flex items-center gap-2.5 text-[10.5px] font-mono border-l pl-2.5 ${
                isWhite ? 'border-slate-200 text-slate-500' : 'border-slate-800 text-slate-400'
              }`}>
                <span>24h H: <strong className={isWhite ? 'text-slate-800' : 'text-slate-200'}>{formatMarketPrice(ticker.high24h, tradingPair)}</strong></span>
                <span>24h L: <strong className={isWhite ? 'text-slate-800' : 'text-slate-200'}>{formatMarketPrice(ticker.low24h, tradingPair)}</strong></span>
                <span>24h Vol: <strong className={isWhite ? 'text-slate-800' : 'text-slate-200'}>{formatCryptoAmount(ticker.volume24h)}</strong></span>
              </div>
            )}
          </div>

          <div className={`h-4 w-px ${isWhite ? 'bg-slate-200' : 'bg-slate-800'}`} />

          {/* Timeframe Selectors */}
          <div className={`flex items-center rounded-lg p-0.5 border text-[11px] font-mono ${
            isWhite ? 'bg-slate-200/70 border-slate-300 text-slate-700' : 'bg-slate-900 border-slate-800 text-slate-400'
          }`}>
            {(['1m', '5m', '15m', '1h', '4h', '1d'] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => setTimeframe(tf)}
                className={`px-2 py-0.5 rounded font-bold transition-all ${
                  timeframe === tf 
                    ? 'bg-blue-600 text-white shadow-xs' 
                    : isWhite ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400 hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          {/* Lookback Horizon */}
          <div className={`hidden xl:flex items-center rounded-lg p-0.5 border text-[11px] font-mono ${
            isWhite ? 'bg-slate-200/70 border-slate-300' : 'bg-slate-900 border-slate-800'
          }`}>
            {[7, 30, 90, 180].map((days) => (
              <button
                key={days}
                onClick={() => setLookbackDays(days)}
                className={`px-2 py-0.5 rounded font-bold transition-all ${
                  lookbackDays === days 
                    ? isWhite ? 'bg-slate-800 text-white' : 'bg-slate-700 text-white' 
                    : isWhite ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400 hover:text-white'
                }`}
              >
                {days}D
              </button>
            ))}
          </div>
        </div>

        {/* Center: Technical Overlay Toggles */}
        <div className="hidden lg:flex items-center gap-1.5">
          <button
            onClick={() => setShowZigzag(!showZigzag)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-mono font-bold border transition-all ${
              showZigzag 
                ? (isWhite ? 'bg-amber-100/90 border-amber-400 text-amber-900 shadow-xs' : 'bg-amber-500/20 border-amber-500/60 text-amber-300') 
                : (isWhite ? 'border-slate-200 bg-white text-slate-500 hover:text-slate-800' : 'border-slate-800 bg-slate-900/60 text-slate-500 hover:text-slate-300')
            }`}
            title="Toggle Institutional ZigZag Swing Highs & Lows Pattern"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            <span>ZigZag Swings</span>
          </button>

          <button
            onClick={() => setShowEma20(!showEma20)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-mono font-bold border transition-all ${
              showEma20 
                ? (isWhite ? 'bg-amber-100/70 border-amber-300 text-amber-800 shadow-xs' : 'bg-amber-500/15 border-amber-500/50 text-amber-300') 
                : (isWhite ? 'border-slate-200 bg-white text-slate-500 hover:text-slate-800' : 'border-slate-800 bg-slate-900/60 text-slate-500 hover:text-slate-300')
            }`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            <span>EMA 20</span>
          </button>

          <button
            onClick={() => setShowEma50(!showEma50)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-mono font-bold border transition-all ${
              showEma50 
                ? (isWhite ? 'bg-sky-100/70 border-sky-300 text-sky-800 shadow-xs' : 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300') 
                : (isWhite ? 'border-slate-200 bg-white text-slate-500 hover:text-slate-800' : 'border-slate-800 bg-slate-900/60 text-slate-500 hover:text-slate-300')
            }`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
            <span>EMA 50</span>
          </button>

          <button
            onClick={() => setShowEma200(!showEma200)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-mono font-bold border transition-all ${
              showEma200 
                ? (isWhite ? 'bg-purple-100/70 border-purple-300 text-purple-800 shadow-xs' : 'bg-purple-500/15 border-purple-500/50 text-purple-300') 
                : (isWhite ? 'border-slate-200 bg-white text-slate-500 hover:text-slate-800' : 'border-slate-800 bg-slate-900/60 text-slate-500 hover:text-slate-300')
            }`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-purple-500" />
            <span>EMA 200</span>
          </button>

          <button
            onClick={() => setShowBollinger(!showBollinger)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-mono font-bold border transition-all ${
              showBollinger 
                ? (isWhite ? 'bg-teal-100/70 border-teal-300 text-teal-800 shadow-xs' : 'bg-teal-500/15 border-teal-500/50 text-teal-300') 
                : (isWhite ? 'border-slate-200 bg-white text-slate-500 hover:text-slate-800' : 'border-slate-800 bg-slate-900/60 text-slate-500 hover:text-slate-300')
            }`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-teal-500" />
            <span>Bollinger (20,2)</span>
          </button>

          <button
            onClick={() => setShowTrades(!showTrades)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-mono font-bold border transition-all ${
              showTrades 
                ? (isWhite ? 'bg-emerald-100/80 border-emerald-400 text-emerald-800 shadow-xs' : 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300') 
                : (isWhite ? 'border-slate-200 bg-white text-slate-500 hover:text-slate-800' : 'border-slate-800 bg-slate-900/60 text-slate-500 hover:text-slate-300')
            }`}
          >
            <Zap className="h-3 w-3 text-emerald-600" />
            <span>Trades Overlay</span>
          </button>

          {lines.length > 0 && (
            <button
              onClick={() => setShowStrategyLines(!showStrategyLines)}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-mono font-bold border transition-all ${
                showStrategyLines
                  ? (isWhite ? 'bg-sky-100/70 border-sky-300 text-sky-800 shadow-xs' : 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300')
                  : (isWhite ? 'border-slate-200 bg-white text-slate-500 hover:text-slate-800' : 'border-slate-800 bg-slate-900/60 text-slate-500 hover:text-slate-300')
              }`}
              title={lines.map(line => line.label).join('\n')}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
              <span>Strategy Rules</span>
            </button>
          )}
        </div>

        {/* Right: Actions, Live Stream & Theme Switcher */}
        <div className="flex items-center gap-2">
          {/* Live Market Data Feed Indicator */}
          <button
            onClick={() => setIsLiveActive(!isLiveActive)}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-all cursor-pointer ${
              isLiveActive
                ? (ticker
                    ? (isWhite ? 'bg-emerald-50 border-emerald-300 text-emerald-800 shadow-xs' : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300')
                    : (isWhite ? 'bg-blue-50 border-blue-200 text-blue-800 shadow-xs' : 'bg-blue-500/15 border-blue-500/40 text-blue-300'))
                : (isWhite ? 'bg-white border-slate-300 text-slate-500' : 'bg-slate-800 border-slate-700 text-slate-400')
            }`}
            title={isLiveActive ? (ticker ? spotVenues[ticker.source] + " Spot price feed" : "Spot feed unavailable") : "Quote updates paused"}
          >
            {isLiveActive ? (
              <>
                <span className="relative flex h-2 w-2">
                  <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${ticker ? 'bg-emerald-400' : 'bg-blue-400'}`} />
                  <span className={`relative inline-flex rounded-full h-2 w-2 ${ticker ? 'bg-emerald-500' : 'bg-blue-500'}`} />
                </span>
                <span className="hidden sm:inline font-mono">
                  {ticker ? spotVenues[ticker.source] + ' Spot' : 'Feed unavailable'}
                </span>
              </>
            ) : (
              <>
                <Pause className="h-3 w-3" />
                <span className="hidden sm:inline">Paused</span>
              </>
            )}
          </button>

          {/* Theme Selector Button: White Theme Default */}
          <button
            onClick={() => setChartTheme(isWhite ? 'dark' : 'white')}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-all cursor-pointer ${
              isWhite 
                ? 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100 shadow-xs' 
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
            title={`Switch to ${isWhite ? 'Dark' : 'White'} Theme`}
          >
            {isWhite ? (
              <>
                <Sun className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />
                <span className="hidden sm:inline">White Theme</span>
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5 text-blue-400" />
                <span className="hidden sm:inline">Dark Theme</span>
              </>
            )}
          </button>

          <button
            onClick={() => computeChartSeries()}
            disabled={isSimulating}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-all cursor-pointer ${
              isWhite
                ? 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700 shadow-xs'
                : 'border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200'
            }`}
            title="Re-run chart calculations with latest data"
          >
            <RefreshCw className={`h-3 w-3 ${isSimulating ? 'animate-spin text-blue-600' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            onClick={() => setWorkspaceMode('canvas')}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-all cursor-pointer ${
              isWhite
                ? 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700 shadow-xs'
                : 'border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200'
            }`}
            title="Switch back to Visual Flowchart Canvas"
          >
            <LayoutGrid className="h-3 w-3 text-blue-600" />
            <span className="hidden sm:inline">Flow Graph</span>
          </button>

          <button
            onClick={() => setIsDeployModalOpen(true)}
            className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 px-3 py-1 text-[11px] font-bold text-white shadow-md shadow-blue-500/20 transition-all cursor-pointer"
            title="Deploy this strategy to Paper or Live exchange"
          >
            <Zap className="h-3 w-3 fill-current" />
            <span>Deploy</span>
          </button>
        </div>
      </div>

      {/* ═══ Header 2: Strategy Executive Performance Ribbon ═══ */}
      {backtestStats && (
        <div className={`flex h-11 shrink-0 items-center justify-between border-b px-4 text-xs font-mono transition-colors ${
          isWhite ? 'bg-slate-100/70 border-slate-200 text-slate-700' : 'bg-[#080d15] border-slate-800/60 text-slate-400'
        }`}>
          <div className="flex items-center gap-3">
            <span className={`font-bold flex items-center gap-1.5 ${isWhite ? 'text-slate-900' : 'text-slate-200'}`}>
              <Activity className="h-3.5 w-3.5 text-blue-600" />
              <span>{strategyName || "Strategy"}</span>
            </span>
            <span className={isWhite ? 'text-slate-300' : 'text-slate-600'}>•</span>
            <span>
              Win Rate: <span className="font-bold text-emerald-600">{backtestStats.metrics.winRate}</span>
            </span>
            <span className={`hidden sm:inline ${isWhite ? 'text-slate-300' : 'text-slate-600'}`}>•</span>
            <span className="hidden sm:inline">
              Net Return: <span className={`font-bold ${backtestStats.metrics.totalReturnRaw >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                {backtestStats.metrics.totalReturn}
              </span>
            </span>
            <span className={`hidden md:inline ${isWhite ? 'text-slate-300' : 'text-slate-600'}`}>•</span>
            <span className="hidden md:inline">
              Sharpe: <span className="font-bold text-blue-600">{backtestStats.metrics.sharpeRatio}</span>
            </span>
            <span className={`hidden md:inline ${isWhite ? 'text-slate-300' : 'text-slate-600'}`}>•</span>
            <span className="hidden md:inline">
              Max DD: <span className="font-bold text-rose-600">{backtestStats.metrics.maxDrawdown}</span>
            </span>
            <span className={`hidden lg:inline ${isWhite ? 'text-slate-300' : 'text-slate-600'}`}>•</span>
            <span className="hidden lg:inline">
              Profit Factor: <span className="font-bold text-amber-600">{backtestStats.metrics.profitFactor}</span>
            </span>
            <span className={`hidden lg:inline ${isWhite ? 'text-slate-300' : 'text-slate-600'}`}>•</span>
            <span className="hidden lg:inline">
              Trades: <span className={`font-bold ${isWhite ? 'text-slate-900' : 'text-slate-200'}`}>{backtestStats.metrics.totalTrades}</span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span title={historySummary(backtestStats.history)} className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
              isWhite ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'text-emerald-400 bg-emerald-500/10 border border-emerald-500/30'
            }`}>
              {testedPeriod(backtestStats.history)} of Binance Spot candles
            </span>
          </div>
        </div>
      )}

      {/* ═══ Main Split View: Technical Candlestick Area Chart & Sub-Pane ═══ */}
      <div className="flex flex-1 flex-col overflow-hidden relative">
        
        {/* Top: Main Price Action Chart */}
        <div className={`flex-1 w-full relative min-h-[300px] transition-colors ${
          isWhite ? 'bg-white' : 'bg-[#070b12]'
        }`}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ top: 12, right: 24, left: 10, bottom: 0 }}>
              <defs>
                <linearGradient id="priceGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={isWhite ? "#2563eb" : "#06b6d4"} stopOpacity={isWhite ? 0.22 : 0.25} />
                  <stop offset="95%" stopColor={isWhite ? "#2563eb" : "#06b6d4"} stopOpacity={0.0} />
                </linearGradient>
                <linearGradient id="bbBandGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0d9488" stopOpacity={0.12} />
                  <stop offset="100%" stopColor="#0d9488" stopOpacity={0.03} />
                </linearGradient>
              </defs>

              <CartesianGrid 
                strokeDasharray="3 3" 
                stroke={isWhite ? "#f1f5f9" : "#1e293b"} 
                vertical={true} 
                opacity={isWhite ? 0.9 : 0.6} 
              />
              
              <XAxis 
                dataKey="date" 
                stroke={isWhite ? "#94a3b8" : "#64748b"} 
                fontSize={10} 
                tickLine={false}
                minTickGap={45}
                fontFamily="monospace"
              />
              
              <YAxis 
                domain={['auto', 'auto']} 
                stroke={isWhite ? "#94a3b8" : "#64748b"} 
                fontSize={10} 
                orientation="right"
                tickLine={false}
                fontFamily="monospace"
                tickFormatter={(val) => {
                  if (val >= 1000000) return `$${(val / 1000000).toFixed(2)}M`
                  if (val >= 1000) return `$${(val / 1000).toFixed(1)}k`
                  if (val >= 10) return `$${val.toFixed(1)}`
                  if (val >= 1) return `$${val.toFixed(2)}`
                  if (val >= 0.01) return `$${val.toFixed(4)}`
                  return `$${val.toFixed(6)}`
                }}
              />

              <Tooltip content={<CustomChartTooltip />} />

              {/* Bollinger Bands Envelopes */}
              {showBollinger && (
                <>
                  <Line 
                    type="linear" 
                    dataKey="bbUpper" 
                    stroke="#0d9488" 
                    strokeWidth={1} 
                    strokeDasharray="4 2" 
                    dot={false} 
                    isAnimationActive={false} 
                  />
                  <Line 
                    type="linear" 
                    dataKey="bbLower" 
                    stroke="#0d9488" 
                    strokeWidth={1} 
                    strokeDasharray="4 2" 
                    dot={false} 
                    isAnimationActive={false} 
                  />
                </>
              )}

              {/* ZigZag Swing Highs & Lows Pattern */}
              {showZigzag && (
                <Line 
                  type="linear" 
                  dataKey="zigzag" 
                  stroke="#f59e0b" 
                  strokeWidth={2.5} 
                  dot={{ r: 3.5, fill: '#f59e0b', stroke: isWhite ? '#ffffff' : '#0f172a', strokeWidth: 1.5 }} 
                  connectNulls={true} 
                  isAnimationActive={false} 
                />
              )}

              {/* Overlaid EMA Curves (Discrete Linear Steps) */}
              {showEma20 && (
                <Line 
                  type="linear" 
                  dataKey="ema20" 
                  stroke="#d97706" 
                  strokeWidth={1.75} 
                  dot={false} 
                  isAnimationActive={false} 
                />
              )}
              {showEma50 && (
                <Line 
                  type="linear" 
                  dataKey="ema50" 
                  stroke="#0284c7" 
                  strokeWidth={1.75} 
                  dot={false} 
                  isAnimationActive={false} 
                />
              )}
              {showEma200 && (
                <Line 
                  type="linear" 
                  dataKey="ema200" 
                  stroke="#7c3aed" 
                  strokeWidth={1.75} 
                  dot={false} 
                  isAnimationActive={false} 
                />
              )}

              {/* Price-scale indicators that the strategy's rules read */}
              {priceLines.map(line => (
                <Line
                  key={line.key}
                  type="linear"
                  dataKey={(point: ChartDataPoint) => point.lines?.[line.key]}
                  stroke={lineColors[lines.indexOf(line) % lineColors.length]}
                  strokeWidth={1.75}
                  dot={false}
                  isAnimationActive={false}
                />
              ))}

              {/* Main Price Area with Trade Markers - Zig-Zag Market Construction */}
              <Area 
                type="linear" 
                dataKey="close" 
                stroke={isWhite ? "#2563eb" : "#38bdf8"} 
                strokeWidth={2} 
                fill="url(#priceGradient)"
                dot={renderTradeMarkerDot}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>

        {/* Bottom: Sub-Chart Pane (RSI / Volume / MACD) */}
        <div className={`h-[140px] shrink-0 border-t px-2 pt-1 relative transition-colors ${
          isWhite ? 'bg-white border-slate-200' : 'bg-[#080c14] border-slate-800/80'
        }`}>
          <div className="flex items-center justify-between px-3 mb-1">
            <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold">
              <button
                onClick={() => setSubChartType('rsi')}
                className={`px-2 py-0.5 rounded transition-all ${
                  pane === 'rsi' 
                    ? (isWhite ? 'bg-purple-600 text-white shadow-xs' : 'bg-violet-500/20 text-violet-300 border border-violet-500/40') 
                    : (isWhite ? 'text-slate-600 hover:text-slate-900' : 'text-slate-500 hover:text-slate-300')
                }`}
              >
                RSI (14)
              </button>
              <button
                onClick={() => setSubChartType('volume')}
                className={`px-2 py-0.5 rounded transition-all ${
                  pane === 'volume' 
                    ? (isWhite ? 'bg-sky-600 text-white shadow-xs' : 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40') 
                    : (isWhite ? 'text-slate-600 hover:text-slate-900' : 'text-slate-500 hover:text-slate-300')
                }`}
              >
                Volume Flow
              </button>
              <button
                onClick={() => setSubChartType('macd')}
                className={`px-2 py-0.5 rounded transition-all ${
                  pane === 'macd' 
                    ? (isWhite ? 'bg-emerald-600 text-white shadow-xs' : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40') 
                    : (isWhite ? 'text-slate-600 hover:text-slate-900' : 'text-slate-500 hover:text-slate-300')
                }`}
              >
                MACD (12,26,9)
              </button>
              {ownLines.map(line => (
                <button
                  key={line.key}
                  onClick={() => setSubChartType(line.key)}
                  title={line.label}
                  className={`max-w-[190px] truncate px-2 py-0.5 rounded transition-all ${
                    pane === line.key
                      ? (isWhite ? 'bg-sky-600 text-white shadow-xs' : 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40')
                      : (isWhite ? 'text-slate-600 hover:text-slate-900' : 'text-slate-500 hover:text-slate-300')
                  }`}
                >
                  {line.label}
                </button>
              ))}
            </div>

            {pane === 'rsi' && (
              <span className={`text-[9.5px] font-mono ${isWhite ? 'text-slate-500' : 'text-slate-400'}`}>
                Oversold &lt; 30 • Overbought &gt; 70
              </span>
            )}
          </div>

          <div className="h-[105px] w-full">
            {pane === 'rsi' && (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 5, right: 24, left: 10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isWhite ? "#f1f5f9" : "#1e293b"} vertical={false} opacity={0.6} />
                  <YAxis 
                    domain={[0, 100]} 
                    ticks={[30, 50, 70]} 
                    orientation="right" 
                    stroke={isWhite ? "#94a3b8" : "#64748b"} 
                    fontSize={9} 
                    fontFamily="monospace"
                  />
                  <ReferenceLine y={70} stroke="#ef4444" strokeDasharray="3 3" opacity={0.7} />
                  <ReferenceLine y={50} stroke={isWhite ? "#cbd5e1" : "#475569"} strokeDasharray="2 2" opacity={0.5} />
                  <ReferenceLine y={30} stroke="#10b981" strokeDasharray="3 3" opacity={0.7} />
                  <Line 
                    type="linear" 
                    dataKey="rsi" 
                    stroke="#7c3aed" 
                    strokeWidth={1.75} 
                    dot={false} 
                    isAnimationActive={false} 
                  />
                </LineChart>
              </ResponsiveContainer>
            )}

            {ownLine && (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 5, right: 24, left: 10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isWhite ? "#f1f5f9" : "#1e293b"} vertical={false} opacity={0.6} />
                  <YAxis domain={['auto', 'auto']} orientation="right" stroke={isWhite ? "#94a3b8" : "#64748b"} fontSize={9} fontFamily="monospace" tickFormatter={value => String(Number(value.toPrecision(3)))} />
                  <Line type="linear" dataKey={(point: ChartDataPoint) => point.lines?.[ownLine.key]} stroke={lineColors[lines.indexOf(ownLine) % lineColors.length]} strokeWidth={1.75} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            )}

            {pane === 'volume' && (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 5, right: 24, left: 10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isWhite ? "#f1f5f9" : "#1e293b"} vertical={false} opacity={0.6} />
                  <YAxis 
                    orientation="right" 
                    stroke={isWhite ? "#94a3b8" : "#64748b"} 
                    fontSize={9} 
                    fontFamily="monospace"
                    tickFormatter={(val) => `${(val / 1000000).toFixed(1)}M`}
                  />
                  <Bar dataKey="volume" isAnimationActive={false}>
                    {chartData.map((entry, index) => (
                      <Cell 
                        key={`cell-${index}`} 
                        fill={entry.close >= entry.open ? '#10b981' : '#ef4444'} 
                        opacity={0.75} 
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}

            {pane === 'macd' && (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 5, right: 24, left: 10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isWhite ? "#f1f5f9" : "#1e293b"} vertical={false} opacity={0.6} />
                  <YAxis orientation="right" stroke={isWhite ? "#94a3b8" : "#64748b"} fontSize={9} fontFamily="monospace" />
                  <ReferenceLine y={0} stroke={isWhite ? "#cbd5e1" : "#475569"} strokeDasharray="2 2" />
                  <Bar dataKey="macdHist" isAnimationActive={false}>
                    {chartData.map((entry, index) => (
                      <Cell 
                        key={`macd-cell-${index}`} 
                        fill={(entry.macdHist || 0) >= 0 ? '#10b981' : '#ef4444'} 
                        opacity={0.8} 
                      />
                    ))}
                  </Bar>
                  <Line type="linear" dataKey="macd" stroke="#0284c7" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                  <Line type="linear" dataKey="macdSignal" stroke="#d97706" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* ═══ Bottom Expandable Execution Blotter ═══ */}
      <div className={`border-t shrink-0 transition-colors ${
        isWhite ? 'bg-white border-slate-200' : 'bg-[#070b12] border-slate-800'
      }`}>
        <div 
          onClick={() => setIsBlotterOpen(!isBlotterOpen)}
          className={`flex h-8 items-center justify-between px-4 cursor-pointer transition-colors ${
            isWhite ? 'hover:bg-slate-100' : 'hover:bg-slate-900/60'
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-mono font-bold">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            <span className={isWhite ? 'text-slate-800' : 'text-slate-300'}>Backtest Trades</span>
            {backtestStats && (
              <span className={`font-normal ${isWhite ? 'text-slate-500' : 'text-slate-500'}`}>
                ({backtestStats.trades.length} closed trades)
              </span>
            )}
          </div>

          <button className={`p-1 ${isWhite ? 'text-slate-500 hover:text-slate-900' : 'text-slate-400 hover:text-white'}`}>
            {isBlotterOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
        </div>

        {isBlotterOpen && (
          <div className={`max-h-[140px] overflow-y-auto border-t p-2 font-mono text-[11px] ${
            isWhite ? 'border-slate-200 bg-white' : 'border-slate-800/80 bg-[#070b12]'
          }`}>
            {backtestStats && backtestStats.trades.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                {backtestStats.trades.slice(-9).reverse().map((trade) => (
                  <div 
                    key={trade.id}
                    className={`rounded-lg border p-2 flex flex-col justify-between transition-all ${
                      trade.pnlPercent >= 0 
                        ? (isWhite ? 'bg-emerald-50/70 border-emerald-200 shadow-xs' : 'bg-emerald-950/20 border-emerald-500/30') 
                        : (isWhite ? 'bg-rose-50/70 border-rose-200 shadow-xs' : 'bg-rose-950/20 border-rose-500/30')
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`font-bold px-1.5 py-0.5 rounded text-[10px] ${
                        trade.side === 'BUY_LONG' 
                          ? (isWhite ? 'bg-emerald-200/70 text-emerald-900' : 'bg-emerald-500/20 text-emerald-300') 
                          : (isWhite ? 'bg-amber-200/70 text-amber-900' : 'bg-amber-500/20 text-amber-300')
                      }`}>
                        {trade.side}
                      </span>
                      <span className={`font-bold ${trade.pnlPercent >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {trade.pnlPercent >= 0 ? '+' : ''}{trade.pnlPercent}% (${trade.netPnl.toFixed(2)})
                      </span>
                    </div>

                    <div className={`flex items-center justify-between text-[10px] mt-1.5 ${
                      isWhite ? 'text-slate-600' : 'text-slate-400'
                    }`}>
                      <span>${formatCryptoPrice(trade.entryPrice)} → ${formatCryptoPrice(trade.exitPrice)}</span>
                      <span className={isWhite ? 'text-slate-500' : 'text-slate-500'}>{trade.reason}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className={`py-4 text-center ${isWhite ? 'text-slate-400' : 'text-slate-500'}`}>
                {backtestIssue ?? (backtestStats ? `The rules made no trades in ${testedPeriod(backtestStats.history)}.` : isSimulating ? 'Loading candles…' : 'Build a strategy for this pair to see its trades here.')}
              </div>
            )}
          </div>
        )}
      </div>

    </div>
  )
}
