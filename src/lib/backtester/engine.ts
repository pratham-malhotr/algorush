import type { StrategyDSL, Condition, Indicator, RiskParameters, Timeframe } from '../types/strategy';
import { intervalMs, latestCloseTime } from '../paper/market';
import { advanceProtection, adverseExit, calculatePositionSize, markAccountRisk, priceAtGain, profitTargets, riskAllowsEntry, simulationRiskError, type PositionProtection } from './execution';

export interface OHLCV {
  date: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface BacktestMetrics {
  totalReturn: string;
  totalReturnRaw: number;
  benchmarkReturn: string;
  benchmarkReturnRaw: number;
  winRate: string;
  winRateRaw: number;
  lossRateRaw: number;
  maxDrawdown: string;
  maxDrawdownRaw: number;
  sharpeRatio: string;
  sortinoRatio: string;
  calmarRatio: string;
  profitFactor: string;
  expectancy: string;
  payoffRatio: string;
  totalTrades: string;
  winningTrades: number;
  losingTrades: number;
  avgDuration: string;
  feeCostTotal: string;
  slippageCostTotal: string;
  fundingCostTotal?: string;
  monteCarloVar95: string;
  monteCarloVar99: string;
  walkForwardRobustness: string;
}

export interface EquityPoint {
  date: string;
  value: number;
  benchmark: number;
  drawdownPct: number;
}

export interface ExecutedTrade {
  id: string;
  entryDate: string;
  exitDate: string;
  venue: string;
  pair: string;
  side: "BUY_LONG" | "SELL_SHORT" | "CLOSE_POSITION";
  orderType: string;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  leverage: number;
  grossPnl: number;
  feeCost: number;
  slippageCost: number;
  fundingCost?: number;
  netPnl: number;
  pnlPercent: number;
  reason: "TAKE_PROFIT" | "STOP_LOSS" | "SIGNAL_EXIT" | "TRAILING_STOP" | "LIQUIDATION" | "RISK_LIMIT" | "END_OF_DATA";
}

export interface BacktestResult {
  metrics: BacktestMetrics;
  equityCurve: EquityPoint[];
  trades: ExecutedTrade[];
  monthlyReturns: { month: string; pnlPct: number }[];
  executionIssue?: string;
}

/**
/**
 * High-precision seeded pseudo-random number generator (SplitMix32 derivative).
 * Ensures 100% deterministic, non-random, reproducible historical market simulation.
 */
function createSeededPRNG(seedStr: string): () => number {
  let h = 2166136261 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) {
    h = Math.imul(h ^ seedStr.charCodeAt(i), 16777619);
  }
  return function() {
    h += 0x6D2B79F5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Returns realistic current institutional spot baseline price and volatility for crypto assets.
 */
export function getRealisticAssetPrice(symbol?: string): { price: number; volatility: number } {
  if (!symbol) return { price: 83850, volatility: 0.020 };
  const s = symbol.toUpperCase().replace(/\s+/g, '');
  if (s.includes('BTC') || s.includes('BITCOIN')) return { price: 83850, volatility: 0.020 };
  if (s.includes('ETH') || s.includes('ETHEREUM')) return { price: 2680, volatility: 0.026 };
  if (s.includes('SOL') || s.includes('SOLANA')) return { price: 118.5, volatility: 0.036 };
  if (s.includes('BNB')) return { price: 595, volatility: 0.022 };
  if (s.includes('DOGE')) return { price: 0.145, volatility: 0.044 };
  if (s.includes('XRP')) return { price: 0.62, volatility: 0.032 };
  if (s.includes('ADA')) return { price: 0.48, volatility: 0.034 };
  if (s.includes('AVAX')) return { price: 29.5, volatility: 0.036 };
  if (s.includes('LINK')) return { price: 14.2, volatility: 0.032 };
  if (s.includes('SUI')) return { price: 1.85, volatility: 0.042 };
  if (s.includes('NEAR')) return { price: 4.72, volatility: 0.036 };
  if (s.includes('PAXG') || s.includes('GOLD')) return { price: 2680, volatility: 0.012 };
  if (s.includes('PEPE') || s.includes('SHIB')) return { price: 0.0000185, volatility: 0.055 };
  if (s.includes('AAPL')) return { price: 232, volatility: 0.012 };
  if (s.includes('NVDA')) return { price: 128, volatility: 0.026 };
  if (s.includes('TSLA')) return { price: 248, volatility: 0.034 };
  return { price: 100, volatility: 0.025 };
}

/**
 * Generates deterministic, realistic market candle data for any asset, timeframe, and lookback period.
 * Uses a seeded PRNG so that the SAME strategy and parameters produce consistent, mathematically
 * reproducible backtest results without random jitter.
 */
export function generateMockData(
  days: number = 90, 
  startPrice: number = 100, 
  timeframe: string = "1h",
  volatility: number = 0.02,
  seedKey?: string
): OHLCV[] {
  const data: OHLCV[] = [];
  let currentPrice = Math.max(0.0001, startPrice);
  const frame = Object.hasOwn(intervalMs, timeframe) ? timeframe as Timeframe : '1h';
  const timeStep = intervalMs[frame];
  const end = latestCloseTime(frame, Date.now());

  const seed = seedKey || `${startPrice}_${timeframe}_${days}`;
  const rng = createSeededPRNG(seed);

  // Determine bar count based on lookback days and timeframe
  const barsPerDay = intervalMs['1d'] / timeStep;

  // Cap max bars for browser performance while ensuring enough density
  const calculatedBars = Math.floor(days * barsPerDay);
  const totalBars = Math.max(2, Math.min(1800, calculatedBars));

  // Scale per-bar volatility and cycles by bar frequency
  const timeScale = Math.sqrt(Math.max(1, barsPerDay / 24));
  const stepVol = volatility / timeScale;
  let trendAngle = rng() * Math.PI * 2;
  const cycleFreq1 = (0.035 + rng() * 0.03) / timeScale;
  const cycleFreq2 = (0.012 + rng() * 0.015) / timeScale;

  for (let i = totalBars; i >= 1; i--) {
    const timestamp = end - i * timeStep;
    const date = new Date(timestamp).toISOString().slice(0, 16).replace('T', ' ');
    
    // Multi-frequency wave cycle with structural mean-reverting pull to prevent unbounded exponential drift
    trendAngle += cycleFreq1;
    const meanReversion = ((startPrice - currentPrice) / startPrice) * 0.006;
    const cycle = Math.sin(trendAngle) * (stepVol * 0.45) + Math.cos(trendAngle * cycleFreq2) * (stepVol * 0.25);
    const shock = (rng() - 0.498) * stepVol;
    const change = meanReversion + shock + cycle;
    
    const open = currentPrice;
    const close = Math.max(0.0001, currentPrice * (1 + change));
    const wickHigh = Math.abs(change) * 0.45 + rng() * (stepVol * 0.28);
    const wickLow = Math.abs(change) * 0.45 + rng() * (stepVol * 0.28);
    const high = Math.max(open, close) * (1 + wickHigh);
    const low = Math.max(0.0001, Math.min(open, close) * (1 - wickLow));
    
    data.push({
      date,
      timestamp,
      open: +open.toFixed(startPrice < 1 ? 6 : 2),
      high: +high.toFixed(startPrice < 1 ? 6 : 2),
      low: +low.toFixed(startPrice < 1 ? 6 : 2),
      close: +close.toFixed(startPrice < 1 ? 6 : 2),
      volume: Math.floor(450000 + rng() * 1800000 + Math.abs(change) * 18000000)
    });
    
    currentPrice = close;
  }
  return data;
}

/**
 * Fetches real live historical Binance OHLCV candles with automatic fallback
 * to high-fidelity deterministic market replay data.
 */
export async function getMarketBacktestData(
  symbol: string = 'BTC/USDT',
  timeframe: string = '15m',
  days: number = 90
): Promise<OHLCV[]> {
  if (typeof window !== 'undefined') {
    try {
      const barsPerDay = timeframe === '1m' ? 1440 : timeframe === '5m' ? 288 : timeframe === '15m' ? 96 : timeframe === '1h' ? 24 : timeframe === '4h' ? 6 : 1;
      const barsNeeded = Math.min(1000, Math.max(100, Math.floor(days * barsPerDay)));
      const res = await fetch(`/api/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(timeframe)}&limit=${barsNeeded}`, {
        signal: AbortSignal.timeout(3000)
      });
      if (res.ok) {
        const json = await res.json();
        if (json.candles && json.candles.length >= 50) {
          return json.candles;
        }
      }
    } catch {
      // Graceful fallback to deterministic market data
    }
  }
  const { price, volatility } = getRealisticAssetPrice(symbol);
  return generateMockData(days, price, timeframe, volatility, `${symbol}_${timeframe}_${days}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// TECHNICAL INDICATOR CALCULATORS (ROBUST WITH ZERO NaN OUT OF BOUNDS)
// ═══════════════════════════════════════════════════════════════════════════

export function calculateSMA(series: number[], period: number): number[] {
  const sma: number[] = new Array(series.length).fill(series[0]);
  const p = Math.max(1, Math.min(period, series.length));
  
  let runningSum = 0;
  for (let i = 0; i < series.length; i++) {
    runningSum += series[i];
    if (i >= p) runningSum -= series[i - p];
    const count = Math.min(i + 1, p);
    sma[i] = runningSum / count;
  }
  return sma;
}

export function calculateEMA(series: number[], period: number): number[] {
  const ema: number[] = new Array(series.length).fill(series[0]);
  if (series.length === 0) return ema;
  
  const p = Math.max(1, Math.min(period, series.length));
  const k = 2 / (p + 1);
  ema[0] = series[0];
  for (let i = 1; i < series.length; i++) {
    ema[i] = series[i] * k + ema[i - 1] * (1 - k);
  }
  return ema;
}

export function calculateWMA(series: number[], period: number): number[] {
  const wma: number[] = new Array(series.length).fill(series[0]);
  const p = Math.max(1, Math.min(period, series.length));

  for (let i = 0; i < series.length; i++) {
    const curP = Math.min(p, i + 1);
    const denominator = (curP * (curP + 1)) / 2;
    let sum = 0;
    for (let j = 0; j < curP; j++) {
      sum += series[i - curP + 1 + j] * (j + 1);
    }
    wma[i] = sum / denominator;
  }
  return wma;
}

export function calculateHMA(series: number[], period: number): number[] {
  const p = Math.max(2, period);
  const halfPeriod = Math.max(1, Math.floor(p / 2));
  const sqrtPeriod = Math.max(1, Math.floor(Math.sqrt(p)));
  
  const wmaHalf = calculateWMA(series, halfPeriod);
  const wmaFull = calculateWMA(series, p);
  const rawHma: number[] = new Array(series.length).fill(series[0]);

  for (let i = 0; i < series.length; i++) {
    rawHma[i] = 2 * wmaHalf[i] - wmaFull[i];
  }
  return calculateWMA(rawHma, sqrtPeriod);
}

export function calculateRSI(series: number[], period: number = 14): number[] {
  const rsi: number[] = new Array(series.length).fill(50);
  const p = Math.max(1, period);
  if (series.length <= 1) return rsi;

  let gains = 0, losses = 0;
  const warmup = Math.min(p, series.length - 1);
  for (let i = 1; i <= warmup; i++) {
    const diff = series[i] - series[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }

  let avgGain = gains / (warmup || 1);
  let avgLoss = losses / (warmup || 1);
  rsi[warmup] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - (100 / (1 + avgGain / avgLoss));

  for (let i = warmup + 1; i < series.length; i++) {
    const diff = series[i] - series[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;

    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;

    rsi[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - (100 / (1 + avgGain / (avgLoss || 0.0001)));
  }
  return rsi;
}

function calculateATR(highs: number[], lows: number[], closes: number[], period: number = 14): number[] {
  const p = Math.max(1, period);
  const atr: number[] = new Array(closes.length).fill(highs[0] - lows[0]);
  if (closes.length <= 1) return atr;

  const trs: number[] = [highs[0] - lows[0]];
  for (let i = 1; i < closes.length; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    trs.push(tr);
  }

  let sum = 0;
  const warmup = Math.min(p, trs.length);
  for (let i = 0; i < warmup; i++) sum += trs[i];
  atr[warmup - 1] = sum / warmup;

  for (let i = warmup; i < closes.length; i++) {
    atr[i] = (atr[i - 1] * (p - 1) + trs[i]) / p;
  }
  return atr;
}

export function calculateBollingerBands(closes: number[], period: number = 20, stdDevMultiplier: number = 2.0) {
  const p = Math.max(2, period);
  const sma = calculateSMA(closes, p);
  const upper: number[] = new Array(closes.length).fill(closes[0]);
  const lower: number[] = new Array(closes.length).fill(closes[0]);
  const width: number[] = new Array(closes.length).fill(0);

  for (let i = 0; i < closes.length; i++) {
    const windowStart = Math.max(0, i - p + 1);
    const windowCount = i - windowStart + 1;
    let variance = 0;
    for (let j = windowStart; j <= i; j++) {
      variance += Math.pow(closes[j] - sma[i], 2);
    }
    const stdDev = Math.sqrt(variance / windowCount);
    upper[i] = sma[i] + stdDevMultiplier * stdDev;
    lower[i] = sma[i] - stdDevMultiplier * stdDev;
    width[i] = sma[i] > 0 ? (upper[i] - lower[i]) / sma[i] : 0;
  }
  return { middle: sma, upper, lower, width };
}

export function calculateMACD(closes: number[], fastPeriod: number = 12, slowPeriod: number = 26, signalPeriod: number = 9) {
  const fastEma = calculateEMA(closes, fastPeriod);
  const slowEma = calculateEMA(closes, slowPeriod);
  const macdLine: number[] = new Array(closes.length).fill(0);

  for (let i = 0; i < closes.length; i++) {
    macdLine[i] = fastEma[i] - slowEma[i];
  }

  const signalLine = calculateEMA(macdLine, signalPeriod);
  const histogram: number[] = new Array(closes.length).fill(0);

  for (let i = 0; i < closes.length; i++) {
    histogram[i] = macdLine[i] - signalLine[i];
  }

  return { macdLine, signalLine, histogram };
}

function calculateVWAP(data: OHLCV[]): number[] {
  const vwap: number[] = new Array(data.length).fill(data[0].close);
  let cumVol = 0;
  let cumVolPrice = 0;

  for (let i = 0; i < data.length; i++) {
    const typicalPrice = (data[i].high + data[i].low + data[i].close) / 3;
    cumVolPrice += typicalPrice * data[i].volume;
    cumVol += data[i].volume;
    vwap[i] = cumVol > 0 ? cumVolPrice / cumVol : typicalPrice;
  }
  return vwap;
}

function calculateSupertrend(highs: number[], lows: number[], closes: number[], period: number = 10, multiplier: number = 3.0): number[] {
  const atr = calculateATR(highs, lows, closes, period);
  const st: number[] = new Array(closes.length).fill(NaN);
  let upper = Infinity;
  let lower = -Infinity;
  let isTrendUp = false;
  for (let i = period - 1; i < closes.length; i++) {
    const hl2 = (highs[i] + lows[i]) / 2;
    const upperBand = hl2 + multiplier * atr[i];
    const lowerBand = hl2 - multiplier * atr[i];
    if (upperBand < upper || closes[i - 1] > upper) upper = upperBand;
    if (lowerBand > lower || closes[i - 1] < lower) lower = lowerBand;
    isTrendUp = isTrendUp ? closes[i] >= lower : closes[i] > upper;
    st[i] = isTrendUp ? lower : upper;
  }
  return st;
}

export function calculateStochastic(highs: number[], lows: number[], closes: number[], period: number = 14, smoothK: number = 3, smoothD: number = 3) {
  const p = Math.max(2, period);
  const kRaw: number[] = new Array(closes.length).fill(50);

  for (let i = 0; i < closes.length; i++) {
    const windowStart = Math.max(0, i - p + 1);
    let highestHigh = -Infinity;
    let lowestLow = Infinity;
    for (let j = windowStart; j <= i; j++) {
      if (highs[j] > highestHigh) highestHigh = highs[j];
      if (lows[j] < lowestLow) lowestLow = lows[j];
    }
    const range = highestHigh - lowestLow;
    kRaw[i] = range === 0 ? 50 : ((closes[i] - lowestLow) / range) * 100;
  }

  const k = calculateSMA(kRaw, smoothK);
  const d = calculateSMA(k, smoothD);
  return { k, d };
}

function calculateADX(highs: number[], lows: number[], closes: number[], period: number = 14): number[] {
  const p = Math.max(2, period);
  const adx: number[] = new Array(closes.length).fill(NaN);
  let smoothedRange = 0;
  let positiveMovement = 0;
  let negativeMovement = 0;
  let initialDx = 0;
  for (let i = 1; i < closes.length; i++) {
    const trueRange = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    const upMove = highs[i] - highs[i - 1];
    const downMove = lows[i - 1] - lows[i];

    const decay = i > p ? (p - 1) / p : 1;
    smoothedRange = smoothedRange * decay + trueRange;
    positiveMovement = positiveMovement * decay + (upMove > Math.max(0, downMove) ? upMove : 0);
    negativeMovement = negativeMovement * decay + (downMove > Math.max(0, upMove) ? downMove : 0);
    if (i < p) continue;

    const plusDI = smoothedRange > 0 ? positiveMovement / smoothedRange : 0;
    const minusDI = smoothedRange > 0 ? negativeMovement / smoothedRange : 0;
    const direction = plusDI + minusDI;
    const dx = direction > 0 ? 100 * Math.abs(plusDI - minusDI) / direction : 0;
    if (i < 2 * p) initialDx += dx;
    if (i === 2 * p - 1) adx[i] = initialDx / p;
    if (i >= 2 * p) adx[i] = (adx[i - 1] * (p - 1) + dx) / p;
  }
  return adx;
}

export function calculateCCI(highs: number[], lows: number[], closes: number[], period: number = 20): number[] {
  const p = Math.max(2, period);
  const cci: number[] = new Array(closes.length).fill(0);
  const tp: number[] = closes.map((c, i) => (highs[i] + lows[i] + c) / 3);
  const smaTP = calculateSMA(tp, p);

  for (let i = 0; i < closes.length; i++) {
    const windowStart = Math.max(0, i - p + 1);
    const count = i - windowStart + 1;
    let meanDev = 0;
    for (let j = windowStart; j <= i; j++) {
      meanDev += Math.abs(tp[j] - smaTP[i]);
    }
    meanDev /= count;
    cci[i] = meanDev === 0 ? 0 : (tp[i] - smaTP[i]) / (0.015 * meanDev);
  }
  return cci;
}

function calculateOBV(closes: number[], volumes: number[]): number[] {
  const obv: number[] = new Array(closes.length).fill(0);
  for (let i = 1; i < closes.length; i++) {
    if (closes[i] > closes[i - 1]) obv[i] = obv[i - 1] + volumes[i];
    else if (closes[i] < closes[i - 1]) obv[i] = obv[i - 1] - volumes[i];
    else obv[i] = obv[i - 1];
  }
  return obv;
}

export function calculateWilliamsR(highs: number[], lows: number[], closes: number[], period: number = 14): number[] {
  const p = Math.max(2, period);
  const r: number[] = new Array(closes.length).fill(-50);

  for (let i = 0; i < closes.length; i++) {
    const windowStart = Math.max(0, i - p + 1);
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = windowStart; j <= i; j++) {
      if (highs[j] > hh) hh = highs[j];
      if (lows[j] < ll) ll = lows[j];
    }
    const range = hh - ll;
    r[i] = range === 0 ? -50 : -100 * ((hh - closes[i]) / range);
  }
  return r;
}

function calculateIchimoku(highs: number[], lows: number[], conversion: number = 9, base: number = 26) {
  const tenkan: number[] = new Array(highs.length).fill(highs[0]);
  const kijun: number[] = new Array(highs.length).fill(highs[0]);

  const getMid = (arrH: number[], arrL: number[], start: number, end: number) => {
    let maxH = -Infinity, minL = Infinity;
    for (let k = start; k <= end; k++) {
      if (arrH[k] > maxH) maxH = arrH[k];
      if (arrL[k] < minL) minL = arrL[k];
    }
    return (maxH + minL) / 2;
  };

  for (let i = 0; i < highs.length; i++) {
    const tStart = Math.max(0, i - conversion + 1);
    const kStart = Math.max(0, i - base + 1);
    tenkan[i] = getMid(highs, lows, tStart, i);
    kijun[i] = getMid(highs, lows, kStart, i);
  }
  return { tenkan, kijun };
}

// ═══════════════════════════════════════════════════════════════════════════
// MULTI-TIMEFRAME RESAMPLING
// ═══════════════════════════════════════════════════════════════════════════

export type CandleSeries = Partial<Record<Timeframe, OHLCV[]>>;

function resampleOHLCV(data: OHLCV[], base: Timeframe, target: Timeframe): OHLCV[] {
  const duration = intervalMs[base];
  const count = intervalMs[target] / duration;
  if (!Number.isInteger(count) || count < 2) return [];

  const merged: OHLCV[] = [];
  for (let i = 0; i + count <= data.length; i++) {
    const start = data[i].timestamp;
    if (start !== latestCloseTime(target, start)) continue;
    const bars = data.slice(i, i + count);
    if (bars.some((bar, j) => bar.timestamp !== start + j * duration)) continue;
    merged.push({
      ...bars[0],
      close: bars[count - 1].close,
      high: Math.max(...bars.map(bar => bar.high)),
      low: Math.min(...bars.map(bar => bar.low)),
      volume: bars.reduce((total, bar) => total + bar.volume, 0),
    });
    i += count - 1;
  }
  return merged;
}

// ═══════════════════════════════════════════════════════════════════════════
// DYNAMIC INDICATOR VALUE RESOLVER
// ═══════════════════════════════════════════════════════════════════════════

interface SignalState {
  enteredAt?: number;
  lastTradeAt?: number;
}

interface TradeSignalClock {
  timestamp: number;
  previousTimestamp?: number;
  includeCandleOnly: boolean;
}

function isElapsedTime(operand: Condition['right']): boolean {
  return typeof operand === 'object' && (operand.type === 'TIME_SINCE_ENTRY' || operand.type === 'TIME_SINCE_LAST_TRADE');
}

export function conditionUsesElapsedTime(condition: Condition): boolean {
  return isElapsedTime(condition.left) || isElapsedTime(condition.right);
}

export const candleIndicators = new Set([
  'PRICE', 'VOLUME', 'TIME_SINCE_ENTRY', 'TIME_SINCE_LAST_TRADE',
  'SMA', 'EMA', 'WMA', 'HMA', 'RSI', 'ATR', 'VOLUME_SMA',
  'BOLLINGER_UPPER', 'BOLLINGER_LOWER', 'BOLLINGER_MIDDLE', 'MACD',
  'MACD_SIGNAL', 'MACD_HISTOGRAM', 'VWAP', 'SUPERTREND', 'STOCHASTIC_K',
  'STOCHASTIC_D', 'ADX', 'CCI', 'OBV', 'WILLIAMS_R', 'ICHIMOKU_TENKAN',
  'ICHIMOKU_KIJUN', 'CHANGE_PCT', 'DONCHIAN_HIGH', 'DONCHIAN_LOW', 'KELTNER_UPPER', 'KELTNER_LOWER',
]);

function sourcePrice(bar: OHLCV, source: Indicator['source']): number {
  if (source === 'hl2') return (bar.high + bar.low) / 2;
  if (source === 'hlc3') return (bar.high + bar.low + bar.close) / 3;
  if (source === 'ohlc4') return (bar.open + bar.high + bar.low + bar.close) / 4;
  return bar[source ?? 'close'];
}

function indicatorSettings(indicator: Indicator) {
  const p = indicator.parameters;
  return {
    period: p?.period ?? (indicator.type === 'SUPERTREND' ? 10 : 14),
    multiplier: p?.multiplier ?? (indicator.type === 'SUPERTREND' ? 3 : 2),
    fast: p?.fast ?? 12,
    slow: p?.slow ?? 26,
    signal: p?.signal ?? 9,
    conversion: p?.conversion ?? 9,
    kijun: p?.base ?? 26,
    smoothK: p?.smoothK ?? 3,
    smoothD: p?.smoothD ?? 3,
  };
}

function indicatorWarmup(type: Indicator['type'], settings: ReturnType<typeof indicatorSettings>): number {
  const { period, fast, slow, signal, conversion, kijun, smoothK, smoothD } = settings;
  switch (type) {
    case 'PRICE': case 'VOLUME': case 'OBV': case 'VWAP': case 'TIME_SINCE_ENTRY': case 'TIME_SINCE_LAST_TRADE': return 1;
    case 'MACD': return Math.max(fast, slow);
    case 'MACD_SIGNAL': case 'MACD_HISTOGRAM': return Math.max(fast, slow) + signal - 1;
    case 'ICHIMOKU_TENKAN': return conversion;
    case 'ICHIMOKU_KIJUN': return kijun;
    case 'ADX': return 2 * Math.max(2, period);
    case 'RSI': case 'CHANGE_PCT': case 'DONCHIAN_HIGH': case 'DONCHIAN_LOW': return period + 1;
    case 'HMA': return Math.max(2, period) + Math.floor(Math.sqrt(Math.max(2, period))) - 1;
    case 'STOCHASTIC_K': return Math.max(2, period) + smoothK - 1;
    case 'STOCHASTIC_D': return Math.max(2, period) + smoothK + smoothD - 2;
    case 'BOLLINGER_UPPER': case 'BOLLINGER_LOWER': case 'BOLLINGER_MIDDLE': case 'CCI': case 'WILLIAMS_R': return Math.max(2, period);
    default: return period;
  }
}

/** Closed candles required for this indicator, including its configured offset. */
export function indicatorRequiredCandles(indicator: Indicator): number {
  return indicatorWarmup(indicator.type, indicatorSettings(indicator)) + (indicator.offset ?? 0);
}

export function strategyLookbackByTimeframe(strategy: StrategyDSL): Map<Timeframe, number> {
  const base = strategy.timeframe ?? '15m';
  const filterBars = strategy.filters?.some(filter => filter.volumeFilterMinSMA !== undefined) ? 21
    : strategy.filters?.some(filter => filter.minVolatilityATR !== undefined || filter.maxVolatilityATR !== undefined) ? 14 : 2;
  const frames = new Map<Timeframe, number>([[base, filterBars]]);
  for (const condition of [...strategy.entryConditions, ...(strategy.exitConditions ?? [])]) {
    const indicators = typeof condition.right === 'object' ? [condition.left, condition.right] : [condition.left];
    for (const indicator of indicators) {
      const timeframe = indicator.timeframe ?? base;
      const needed = indicatorRequiredCandles(indicator) + Number(condition.comparator.startsWith('CROSSES_'));
      frames.set(timeframe, Math.max(frames.get(timeframe) ?? 2, needed));
    }
  }
  return frames;
}

function evaluateIndicatorValue(
  ind: Indicator,
  targetIdx: number,
  data: OHLCV[],
  calcCache: Map<string, number[]>,
): number {
  const offset = ind.offset ?? 0;
  targetIdx -= offset;
  if (!Number.isInteger(offset) || offset < 0 || targetIdx < 0 || !data[targetIdx]) return NaN;

  const factor = ind.parameters?.factor ?? 1;
  if (ind.type === 'PRICE') return sourcePrice(data[targetIdx], ind.source) * factor;
  if (ind.type === 'VOLUME') return data[targetIdx].volume * factor;
  if (!candleIndicators.has(ind.type)) return NaN;

  const settings = indicatorSettings(ind);
  const { period, multiplier, fast, slow, signal, conversion, kijun, smoothK, smoothD } = settings;
  const lengths = [period, fast, slow, signal, conversion, kijun, smoothK, smoothD];
  if (lengths.some(length => !Number.isInteger(length) || length < 1 || length > 500)) return NaN;
  if (targetIdx + 1 < indicatorWarmup(ind.type, settings)) return NaN;

  const cacheKey = JSON.stringify([ind.type, ind.source, Object.entries(ind.parameters ?? {}).sort()]);
  if (!calcCache.has(cacheKey)) {
    const evalData = data;
    const closes = data.map(bar => sourcePrice(bar, ind.source));
    const highs = data.map(bar => bar.high);
    const lows = data.map(bar => bar.low);
    const volumes = data.map(bar => bar.volume);

    let rawIndicatorSeries: number[] = [];

    if (ind.type === 'SMA') rawIndicatorSeries = calculateSMA(closes, period);
    else if (ind.type === 'EMA') rawIndicatorSeries = calculateEMA(closes, period);
    else if (ind.type === 'WMA') rawIndicatorSeries = calculateWMA(closes, period);
    else if (ind.type === 'HMA') rawIndicatorSeries = calculateHMA(closes, period);
    else if (ind.type === 'RSI') rawIndicatorSeries = calculateRSI(closes, period);
    else if (ind.type === 'ATR') rawIndicatorSeries = calculateATR(highs, lows, closes, period);
    else if (ind.type === 'VOLUME_SMA') rawIndicatorSeries = calculateSMA(volumes, period);
    else if (ind.type === 'BOLLINGER_UPPER') rawIndicatorSeries = calculateBollingerBands(closes, period, multiplier).upper;
    else if (ind.type === 'BOLLINGER_LOWER') rawIndicatorSeries = calculateBollingerBands(closes, period, multiplier).lower;
    else if (ind.type === 'BOLLINGER_MIDDLE') rawIndicatorSeries = calculateBollingerBands(closes, period, multiplier).middle;
    else if (ind.type === 'MACD') rawIndicatorSeries = calculateMACD(closes, fast, slow, signal).macdLine;
    else if (ind.type === 'MACD_SIGNAL') rawIndicatorSeries = calculateMACD(closes, fast, slow, signal).signalLine;
    else if (ind.type === 'MACD_HISTOGRAM') rawIndicatorSeries = calculateMACD(closes, fast, slow, signal).histogram;
    else if (ind.type === 'VWAP') rawIndicatorSeries = calculateVWAP(evalData);
    else if (ind.type === 'SUPERTREND') rawIndicatorSeries = calculateSupertrend(highs, lows, closes, period, multiplier);
    else if (ind.type === 'STOCHASTIC_K') rawIndicatorSeries = calculateStochastic(highs, lows, closes, period, smoothK, smoothD).k;
    else if (ind.type === 'STOCHASTIC_D') rawIndicatorSeries = calculateStochastic(highs, lows, closes, period, smoothK, smoothD).d;
    else if (ind.type === 'ADX') rawIndicatorSeries = calculateADX(highs, lows, closes, period);
    else if (ind.type === 'CCI') rawIndicatorSeries = calculateCCI(highs, lows, closes, period);
    else if (ind.type === 'OBV') rawIndicatorSeries = calculateOBV(closes, volumes);
    else if (ind.type === 'WILLIAMS_R') rawIndicatorSeries = calculateWilliamsR(highs, lows, closes, period);
    else if (ind.type === 'ICHIMOKU_TENKAN') rawIndicatorSeries = calculateIchimoku(highs, lows, conversion, kijun).tenkan;
    else if (ind.type === 'ICHIMOKU_KIJUN') rawIndicatorSeries = calculateIchimoku(highs, lows, conversion, kijun).kijun;
    else if (ind.type === 'CHANGE_PCT') rawIndicatorSeries = closes.map((close, i) => (close / closes[i - period] - 1) * 100);
    else if (ind.type === 'DONCHIAN_HIGH') rawIndicatorSeries = highs.map((_, i) => Math.max(...highs.slice(Math.max(0, i - period), i)));
    else if (ind.type === 'DONCHIAN_LOW') rawIndicatorSeries = lows.map((_, i) => Math.min(...lows.slice(Math.max(0, i - period), i)));
    else if (ind.type === 'KELTNER_UPPER' || ind.type === 'KELTNER_LOWER') {
      const atr = calculateATR(highs, lows, closes, period);
      const direction = ind.type === 'KELTNER_UPPER' ? 1 : -1;
      rawIndicatorSeries = calculateEMA(closes, period).map((ema, i) => ema + direction * multiplier * atr[i]);
    }

    calcCache.set(cacheKey, rawIndicatorSeries);
  }

  return (calcCache.get(cacheKey)?.[targetIdx] ?? NaN) * factor;
}

export function compareConditionValues(
  left: number, right: number, comparator: Condition['comparator'], previous?: () => [number, number],
): boolean {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  switch (comparator) {
    case 'GREATER_THAN': return left > right;
    case 'LESS_THAN': return left < right;
    case 'EQUAL': return Math.abs(left - right) < 1e-8;
    case 'GREATER_THAN_OR_EQUAL': return left >= right;
    case 'LESS_THAN_OR_EQUAL': return left <= right;
    case 'CROSSES_ABOVE':
    case 'CROSSES_BELOW': {
      if (!previous) return false;
      const [previousLeft, previousRight] = previous();
      if (!Number.isFinite(previousLeft) || !Number.isFinite(previousRight)) return false;
      return comparator === 'CROSSES_ABOVE'
        ? previousLeft <= previousRight && left > right
        : previousLeft >= previousRight && left < right;
    }
    default: return false;
  }
}

export function createCandleEvaluator(base: Timeframe, data: OHLCV[], externalSeries: CandleSeries = {}) {
  const series: CandleSeries = { ...externalSeries, [base]: data };
  const caches = new Map<Timeframe, Map<string, number[]>>();

  function resolve(operand: Condition['right'], candleAt: number | undefined, timerAt: number | undefined, state: SignalState): number {
    if (typeof operand === 'number') return operand;
    if (typeof operand === 'string') return operand.trim() ? Number(operand) : NaN;
    if (operand.type === 'TIME_SINCE_ENTRY' || operand.type === 'TIME_SINCE_LAST_TRADE') {
      const start = operand.type === 'TIME_SINCE_ENTRY' ? state.enteredAt : state.lastTradeAt;
      return start === undefined || timerAt === undefined || timerAt < start ? NaN : (timerAt - start) / 1000 * (operand.parameters?.factor ?? 1);
    }
    if (candleAt === undefined) return NaN;

    const timeframe = operand.timeframe ?? base;
    const bars = series[timeframe] ??= resampleOHLCV(data, base, timeframe);
    let cache = caches.get(timeframe);
    if (!cache) {
      cache = new Map();
      caches.set(timeframe, cache);
    }

    // Select the last candle that had fully closed as of this signal.
    let start = 0;
    let end = bars.length;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (bars[mid].timestamp + intervalMs[timeframe] <= candleAt) start = mid + 1;
      else end = mid;
    }
    const last = bars[start - 1];
    if (!last || candleAt - last.timestamp >= 2 * intervalMs[timeframe]) return NaN;
    return evaluateIndicatorValue(operand, start - 1, bars, cache);
  }

  return (conditions: Condition[], index: number, state: SignalState = {}, gate: boolean | number = false,
    options: { allowInitialCooldown?: boolean; tradeClock?: TradeSignalClock } = {}): boolean => {
    const candle = data[index];
    const { allowInitialCooldown, tradeClock } = options;
    if (conditions.length === 0 || (!candle && !tradeClock)) return false;
    const closeAt = candle ? candle.timestamp + intervalMs[base] : undefined;
    const candleAt = tradeClock && closeAt !== undefined && closeAt > tradeClock.timestamp ? undefined : closeAt;
    const timerAt = tradeClock?.timestamp ?? candleAt;
    function matches({ left, right, comparator }: Condition, timed: boolean): boolean {
      const leftValue = resolve(left, candleAt, timerAt, state);
      const rightValue = resolve(right, candleAt, timerAt, state);
      if (allowInitialCooldown && state.lastTradeAt === undefined) {
        // A minimum time between fills imposes no delay before the first fill.
        if (left.type === 'TIME_SINCE_LAST_TRADE' && Number.isFinite(rightValue) &&
            (comparator === 'GREATER_THAN' || comparator === 'GREATER_THAN_OR_EQUAL')) return true;
        if (typeof right === 'object' && right.type === 'TIME_SINCE_LAST_TRADE' && Number.isFinite(leftValue) &&
            (comparator === 'LESS_THAN' || comparator === 'LESS_THAN_OR_EQUAL')) return true;
      }
      return compareConditionValues(leftValue, rightValue, comparator, () => {
        if (tradeClock && timed) {
          const previous = tradeClock.previousTimestamp;
          const previousCandle = candleAt === undefined || previous === undefined ? undefined : Math.min(candleAt, previous);
          return [resolve(left, previousCandle, previous, state), resolve(right, previousCandle, previous, state)];
        }
        const leftDuration = intervalMs[left.timeframe ?? base];
        const rightDuration = typeof right === 'object' ? intervalMs[right.timeframe ?? base] : leftDuration;
        const previous = candleAt === undefined ? undefined : candleAt - Math.min(intervalMs[base], leftDuration, rightDuration);
        return [resolve(left, previous, previous, state), resolve(right, previous, previous, state)];
      });
    }

    // The existing score gate assigns one point to each true condition.
    if (typeof gate === 'number') return gate > 0 && conditions.filter(condition => matches(condition, false)).length >= gate;
    if (gate) return conditions.some(condition => matches(condition, false));
    let group = true;
    let groupHasTimer = false;
    for (const [i, condition] of conditions.entries()) {
      const timed = conditionUsesElapsedTime(condition);
      groupHasTimer ||= timed;
      group = group && matches(condition, timed);
      // In the stored DSL the connector belongs to the preceding condition.
      if (i === conditions.length - 1 || condition.logicalOperator === 'OR') {
        if (group && (!tradeClock || tradeClock.includeCandleOnly || groupHasTimer)) return true;
        group = true;
        groupHasTimer = false;
      }
    }
    return false;
  };
}

const marketHours = {
  LONDON: { clock: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/London' }), open: 8, close: 17 },
  NEW_YORK: { clock: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York' }), open: 8, close: 17 },
  TOKYO: { clock: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Tokyo' }), open: 9, close: 18 },
  SYDNEY: { clock: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Australia/Sydney' }), open: 8, close: 17 },
};

function sessionIsOpen(session: keyof typeof marketHours | 'OVERLAP', timestamp: number): boolean {
  if (session === 'OVERLAP') return sessionIsOpen('LONDON', timestamp) && sessionIsOpen('NEW_YORK', timestamp);
  const { clock, open, close } = marketHours[session];
  const hour = Number(clock.format(timestamp));
  return hour >= open && hour < close;
}

export function createStrategyEvaluator(strategy: StrategyDSL, data: OHLCV[], externalSeries: CandleSeries = {}) {
  const base = strategy.timeframe ?? '15m';
  const evaluate = createCandleEvaluator(base, data, externalSeries);
  const weighted = strategy.logicGates?.find(gate => gate.operator === 'WEIGHTED_SCORE');
  const entryGate = weighted ? weighted.threshold ?? 2 : strategy.logicGates?.some(gate => gate.operator === 'ANY_TRUE');
  const filters = strategy.filters?.map(filter => {
    const { sessions, daysOfWeek, minVolatilityATR, maxVolatilityATR, volumeFilterMinSMA } = filter;
    const rules: Condition[] = [];
    if (minVolatilityATR !== undefined) rules.push({
      id: 'min-atr', left: { type: 'ATR', parameters: { period: 14, factor: 100 } },
      comparator: 'GREATER_THAN_OR_EQUAL', right: { type: 'PRICE', parameters: { factor: minVolatilityATR } },
    });
    if (maxVolatilityATR !== undefined) rules.push({
      id: 'max-atr', left: { type: 'ATR', parameters: { period: 14, factor: 100 } },
      comparator: 'LESS_THAN_OR_EQUAL', right: { type: 'PRICE', parameters: { factor: maxVolatilityATR } },
    });
    if (volumeFilterMinSMA !== undefined) rules.push({
      id: 'min-volume', left: { type: 'VOLUME' }, comparator: 'GREATER_THAN_OR_EQUAL',
      right: { type: 'VOLUME_SMA', offset: 1, parameters: { period: 20, factor: volumeFilterMinSMA } },
    });
    return { sessions, daysOfWeek, rules };
  });

  return {
    entry(index: number, state?: SignalState) {
      if (!evaluate(strategy.entryConditions, index, state, entryGate, { allowInitialCooldown: true })) return false;
      const timestamp = data[index].timestamp + intervalMs[base];
      return filters?.every(({ sessions, daysOfWeek, rules }) =>
        (!daysOfWeek?.length || daysOfWeek.includes(new Date(timestamp).getUTCDay() || 7)) &&
        (!sessions?.length || sessions.some(session => sessionIsOpen(session, timestamp))) &&
        (!rules.length || evaluate(rules, index, state))) ?? true;
    },
    exit(index: number, state?: SignalState) {
      return evaluate(strategy.exitConditions ?? [], index, state);
    },
    exitOnTrade(index: number, state: SignalState, tradeClock: TradeSignalClock) {
      return evaluate(strategy.exitConditions ?? [], index, state, false, { tradeClock });
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN QUANTITATIVE BACKTESTING ENGINE
// ═══════════════════════════════════════════════════════════════════════════

export function runLocalBacktest(
  strategy: StrategyDSL | null,
  data: OHLCV[],
  initialCapital: number = 10000,
  leverage: number = strategy ? 1 : 10,
  feePct: number = 0.05,
  slippagePct: number = 0.03,
  targetVenue: string = "Binance Futures",
  externalSeries: CandleSeries = {},
  tradeStartTimestamp?: number,
): BacktestResult {
  const symbol = strategy?.instruments[0]?.symbol ?? 'BTC/USDT';
  const tf = strategy?.timeframe ?? '15m';
  const duration = intervalMs[tf];
  if (!data.length && tradeStartTimestamp === undefined) {
    const { price, volatility } = getRealisticAssetPrice(symbol);
    data = generateMockData(90, price, tf, volatility, `${symbol}_${tf}_90`);
  }

  const first = tradeStartTimestamp === undefined ? 0 : data.findIndex(bar => bar.timestamp >= tradeStartTimestamp);
  const startIndex = first < 0 ? data.length : first;
  const startPrice = data[startIndex]?.close ?? 1;
  const endPrice = data[startIndex] ? data.at(-1)!.close : startPrice;
  const direction = strategy?.action.type === 'SELL' ? -1 : 1;
  const effectiveLeverage = strategy?.action.leverage ?? strategy?.riskParameters.leverage ?? leverage;
  const risk: RiskParameters = strategy?.riskParameters ?? { stopLossPercentage: 3, takeProfitPercentage: 6 };
  const targets = profitTargets(risk);
  const executionStrategy = strategy ?? {
    name: 'Sample strategy', description: '', instruments: [], entryConditions: [],
    action: { type: 'BUY', quantityValue: 50 }, riskParameters: risk,
  };
  const evaluate = strategy ? createStrategyEvaluator(strategy, data, externalSeries) : undefined;
  const feeRate = Math.max(0, feePct) / 100;
  const slipRate = Math.max(0, slippagePct) / 100;
  const orderType = strategy?.action.orderType ?? 'MARKET';
  const maker = orderType === 'LIMIT';
  const equityCurve: EquityPoint[] = [];
  const unroundedEquity: number[] = [];
  const trades: ExecutedTrade[] = [];
  let cashEquity = Math.max(0, initialCapital);
  let maxEquity = cashEquity;
  let maxDrawdownPercent = 0;
  let winningTrades = 0;
  let losingTrades = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let totalFeeCost = 0;
  let totalSlippageCost = 0;
  let totalFundingCost = 0;
  let totalDuration = 0;
  let lastTradeAt: number | undefined;
  let pendingLimit: number | undefined;
  let account = markAccountRisk(undefined, risk, cashEquity, data[startIndex]?.timestamp ?? 0);
  let position: {
    openedAt: number;
    entryIndex: number;
    entry: number;
    entrySlippage: number;
    initialQty: number;
    qty: number;
    realizedPnl: number;
    protection: PositionProtection;
  } | undefined;

  function markedEquity(price: number) {
    if (!position) return cashEquity;
    const margin = position.entry * position.qty / effectiveLeverage;
    const openPnl = (price - position.entry) * position.qty * direction;
    return Math.max(0, cashEquity + Math.max(-margin, openPnl));
  }

  function openPosition(index: number, fillAt: number, referencePrice: number) {
    const entry = referencePrice * (maker ? 1 : 1 + direction * slipRate);
    const size = calculatePositionSize(executionStrategy, cashEquity, cashEquity, entry, effectiveLeverage);
    if (!size) return;
    position = {
      openedAt: fillAt, entryIndex: index, entry, entrySlippage: Math.abs(entry - referencePrice),
      initialQty: size.qty, qty: size.qty, realizedPnl: 0,
      protection: { bestPrice: entry, nextTarget: 0, breakEven: false, trailingPct: risk.trailingStopPercentage },
    };
    lastTradeAt = fillAt;
  }

  function closePosition(index: number, fillAt: number, referencePrice: number, quantity: number, reason: ExecutedTrade['reason']) {
    if (!position || quantity <= 0) return;
    const qty = Math.min(quantity, position.qty);
    const exitPrice = referencePrice * (1 - direction * slipRate);
    const durationMs = Math.max(0, fillAt - position.openedAt);
    const fundedNotional = /\b(?:futures|perpetual)\b/i.test(targetVenue) ? position.entry * qty : 0;
    const fundingCost = fundedNotional * 0.0001 * Math.floor(durationMs / (8 * 3_600_000));
    const feeCost = qty * (position.entry * (maker ? Math.min(feeRate, 0.0002) : feeRate) + exitPrice * feeRate);
    const slippageCost = qty * (position.entrySlippage + Math.abs(referencePrice - exitPrice));
    const grossPnl = (exitPrice - position.entry) * qty * direction + slippageCost;
    const margin = position.entry * qty / effectiveLeverage;
    const netPnl = Math.max(-margin - feeCost - fundingCost, grossPnl - slippageCost - feeCost - fundingCost);

    cashEquity = Math.max(0, cashEquity + netPnl);
    totalFeeCost += feeCost;
    totalSlippageCost += slippageCost;
    totalFundingCost += fundingCost;
    totalDuration += durationMs;
    position.realizedPnl += netPnl;
    position.qty -= qty;
    lastTradeAt = fillAt;
    if (netPnl > 0) {
      winningTrades++;
      grossProfit += netPnl;
    } else if (netPnl < 0) {
      losingTrades++;
      grossLoss -= netPnl;
    }
    trades.push({
      id: `trd-${trades.length + 1}`,
      entryDate: data[position.entryIndex].date,
      exitDate: data[index].date,
      venue: targetVenue,
      pair: symbol,
      side: direction === 1 ? 'BUY_LONG' : 'SELL_SHORT',
      orderType,
      entryPrice: position.entry,
      exitPrice,
      qty,
      leverage: effectiveLeverage,
      grossPnl: +grossPnl.toFixed(2),
      feeCost: +feeCost.toFixed(2),
      slippageCost: +slippageCost.toFixed(2),
      fundingCost: +fundingCost.toFixed(2),
      netPnl: +netPnl.toFixed(2),
      pnlPercent: +(netPnl / margin * 100).toFixed(2),
      reason,
    });
    if (position.qty <= position.initialQty * 1e-12) {
      account.consecutiveLosses = position.realizedPnl < 0 ? account.consecutiveLosses + 1 : 0;
      position = undefined;
    }
  }

  const executionIssue = strategy ? simulationRiskError(strategy) ?? (
    strategy.instruments.length !== 1 || !['BUY', 'SELL'].includes(strategy.action.type) || (orderType !== 'MARKET' && !maker)
      ? 'This backtest supports single-market strategies with long or short market and limit entries.'
      : undefined) ?? (
    strategy.action.limitPriceOffsetPct !== undefined && (!maker || strategy.action.limitPriceOffsetPct < 0 ||
      (direction === 1 && strategy.action.limitPriceOffsetPct >= 100))
      ? 'A limit offset requires a limit order and an attainable, nonnegative percentage.'
      : undefined) : undefined;
  for (let i = startIndex; i < data.length; i++) {
    const candle = data[i];
    const closeAt = candle.timestamp + duration;
    const isLast = i === data.length - 1;
    const adverse = direction === 1 ? candle.low : candle.high;
    let favorable = direction === 1 ? candle.high : candle.low;
    // When a candle hits both stop and target, the intrabar order is unknown. Process existing stops first.
    const hadPosition = !!position;
    account = markAccountRisk(account, risk, markedEquity(candle.open), candle.timestamp);
    if (!riskAllowsEntry(account, risk)) pendingLimit = undefined;
    if (pendingLimit !== undefined && (adverse - pendingLimit) * direction <= 0) {
      const fill = (candle.open - pendingLimit) * direction < 0 ? candle.open : pendingLimit;
      openPosition(i, candle.timestamp, fill);
      // An intrabar limit touch gives no evidence that the favorable extreme came after the fill.
      if ((candle.open - pendingLimit) * direction > 0) {
        favorable = (candle.close - fill) * direction > 0 ? candle.close : fill;
      }
      pendingLimit = undefined;
    }

    if (position && (account.dailyHalt || account.portfolioHalt)) {
      closePosition(i, candle.timestamp, candle.open, position.qty, 'RISK_LIMIT');
    }
    if (position) {
      const stop = adverseExit(position.protection, risk, position.entry, direction, effectiveLeverage, adverse);
      if (stop?.level !== undefined) {
        const fill = (candle.open - stop.level) * direction < 0 ? candle.open : stop.level;
        closePosition(i, closeAt, fill, position.qty, stop.reason);
      }
    }

    while (position && targets[position.protection.nextTarget]) {
      const target = targets[position.protection.nextTarget];
      const level = priceAtGain(position.entry, direction, target.targetPercentage);
      if ((favorable - level) * direction < -1e-10) break;
      position.protection = advanceProtection(position.protection, risk, position.entry, direction, level, target);
      closePosition(i, closeAt, level, position.initialQty * target.allocationPercentage / 100, 'TAKE_PROFIT');
    }

    if (position && !targets.length && risk.takeProfitPercentage) {
      const level = priceAtGain(position.entry, direction, risk.takeProfitPercentage);
      if ((favorable - level) * direction >= -1e-10) closePosition(i, closeAt, level, position.qty, 'TAKE_PROFIT');
    }

    account = markAccountRisk(account, risk, markedEquity(candle.close), closeAt);
    if (position) {
      position.protection = advanceProtection(position.protection, risk, position.entry, direction, favorable);
      const signalExit = evaluate?.exit(i, { enteredAt: position.openedAt, lastTradeAt });
      if (account.dailyHalt || account.portfolioHalt) {
        closePosition(i, closeAt, candle.close, position.qty, 'RISK_LIMIT');
      } else if (signalExit || isLast) {
        closePosition(i, closeAt, candle.close, position.qty, signalExit ? 'SIGNAL_EXIT' : 'END_OF_DATA');
      }
    } else if (!hadPosition && lastTradeAt !== closeAt && !isLast && pendingLimit === undefined && !executionIssue && riskAllowsEntry(account, risk)) {
      const signal = evaluate ? evaluate.entry(i, { lastTradeAt }) : i % 18 === 0;
      if (signal) {
        if (maker) pendingLimit = candle.close * (1 - direction * Math.max(0, strategy?.action.limitPriceOffsetPct ?? 0) / 100);
        else openPosition(i, closeAt, candle.close);
      }
    }

    const equity = markedEquity(candle.close);
    maxEquity = Math.max(maxEquity, equity);
    const drawdown = maxEquity > 0 ? (maxEquity - equity) / maxEquity : 0;
    maxDrawdownPercent = Math.max(maxDrawdownPercent, drawdown);
    unroundedEquity.push(equity);
    equityCurve.push({
      date: candle.date,
      value: Math.round(equity),
      benchmark: Math.round(initialCapital * (candle.close / startPrice)),
      drawdownPct: +(drawdown * 100).toFixed(1),
    });
  }

  const totalTrades = trades.length;
  const equity = cashEquity;
  const benchmarkReturnPercent = ((endPrice - startPrice) / startPrice) * 100;
  const totalReturnPercent = initialCapital > 0 ? ((equity - initialCapital) / initialCapital) * 100 : 0;
  const winRate = totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0;
  const lossRateRaw = totalTrades > 0 ? (losingTrades / totalTrades) * 100 : 0;

  const returns = unroundedEquity.map((value, i) => {
    const previous = unroundedEquity[i - 1] ?? initialCapital;
    return previous > 0 ? value / previous - 1 : 0;
  });
  const sampleCount = Math.max(1, returns.length);
  const mean = returns.reduce((sum, value) => sum + value, 0) / sampleCount;
  const volatility = Math.sqrt(returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / sampleCount);
  const downside = Math.sqrt(returns.reduce((sum, value) => sum + Math.min(value, 0) ** 2, 0) / sampleCount);
  const annualization = Math.sqrt(365 * intervalMs['1d'] / duration);
  const sharpe = volatility > 0 ? mean / volatility * annualization : 0;
  const sortino = downside > 0 ? mean / downside * annualization : 0;
  const calmar = maxDrawdownPercent > 0 ? totalReturnPercent / (maxDrawdownPercent * 100) : 0;
  const profitFactor = grossLoss > 0 ? (grossProfit / grossLoss).toFixed(2) : grossProfit > 0 ? '∞' : '0.00';
  const expectancy = totalTrades > 0 ? ((grossProfit - grossLoss) / totalTrades) : 0;
  const avgWin = winningTrades > 0 ? grossProfit / winningTrades : 0;
  const avgLoss = losingTrades > 0 ? grossLoss / losingTrades : 1;
  const payoffRatio = avgLoss > 0 ? avgWin / avgLoss : 1.0;

  const avgMinutes = totalTrades > 0 ? Math.round(totalDuration / totalTrades / 60_000) : 0;
  const avgDuration = avgMinutes >= 60 ? `${Math.floor(avgMinutes / 60)}h ${avgMinutes % 60}m` : `${avgMinutes}m`;

  const monthlyMap = new Map<string, { start: number; end: number }>();
  unroundedEquity.forEach((value, i) => {
    const month = new Date(data[startIndex + i].timestamp).toISOString().slice(0, 7);
    const period = monthlyMap.get(month) ?? { start: unroundedEquity[i - 1] ?? initialCapital, end: value };
    period.end = value;
    monthlyMap.set(month, period);
  });

  const monthlyReturns = [...monthlyMap].map(([month, { start, end }]) => ({
    month,
    pnlPct: start > 0 ? +((end / start - 1) * 100).toFixed(1) : 0,
  }));

  return {
    metrics: {
      totalReturn: `${totalReturnPercent >= 0 ? '+' : ''}${totalReturnPercent.toFixed(1)}%`,
      totalReturnRaw: totalReturnPercent,
      benchmarkReturn: `${benchmarkReturnPercent >= 0 ? '+' : ''}${benchmarkReturnPercent.toFixed(1)}%`,
      benchmarkReturnRaw: benchmarkReturnPercent,
      winRate: `${winRate.toFixed(1)}%`,
      winRateRaw: winRate,
      lossRateRaw,
      maxDrawdown: `-${(maxDrawdownPercent * 100).toFixed(1)}%`,
      maxDrawdownRaw: maxDrawdownPercent * 100,
      sharpeRatio: totalTrades > 0 ? sharpe.toFixed(2) : "0.00",
      sortinoRatio: totalTrades > 0 ? sortino.toFixed(2) : "0.00",
      calmarRatio: calmar.toFixed(2),
      profitFactor,
      expectancy: `$${expectancy.toFixed(2)}`,
      payoffRatio: payoffRatio.toFixed(2),
      totalTrades: totalTrades.toString(),
      winningTrades,
      losingTrades,
      avgDuration,
      feeCostTotal: `-$${totalFeeCost.toFixed(2)}`,
      slippageCostTotal: `-$${totalSlippageCost.toFixed(2)}`,
      fundingCostTotal: `-$${totalFundingCost.toFixed(2)}`,
      monteCarloVar95: '—',
      monteCarloVar99: '—',
      walkForwardRobustness: '—',
    },
    equityCurve,
    trades,
    monthlyReturns,
    executionIssue,
  };
}
