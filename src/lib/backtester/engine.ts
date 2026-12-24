import type { StrategyDSL, Condition, Indicator, RiskParameters, Timeframe } from '../types/strategy';
import { intervalMs, latestCloseTime, strategyConditions } from '../paper/market';
import { advanceProtection, adverseExit, calculatePositionSize, markAccountRisk, priceAtGain, profitTargets, resolveRisk, riskAllowsEntry, simulationRiskError, usesAtrRisk, type PositionProtection } from './execution';
import { calculateATR, indicatorSettings, indicatorWarmup, seriesFor } from './indicators';

export { calculateBollingerBands, calculateCCI, calculateEMA, calculateHMA, calculateMACD, calculateRSI, calculateSMA, calculateStochastic, calculateWilliamsR, calculateWMA } from './indicators';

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

/** Rough price levels for generated test candles. They are not market prices and must never be shown as such. */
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

export type Direction = 1 | -1;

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
  'DEMA', 'TEMA', 'BOLLINGER_WIDTH', 'BOLLINGER_PERCENT_B', 'BOLLINGER_WIDTH_PERCENTILE', 'KELTNER_MIDDLE', 'DONCHIAN_MIDDLE',
  'HIGHEST', 'LOWEST', 'ICHIMOKU_SENKOU_A', 'ICHIMOKU_SENKOU_B', 'PLUS_DI', 'MINUS_DI', 'STOCH_RSI_K', 'STOCH_RSI_D', 'MFI', 'CMF',
  'ZSCORE', 'SLOPE', 'ATR_PERCENT', 'ATR_PERCENTILE', 'CHOPPINESS', 'AROON_UP', 'AROON_DOWN', 'PSAR', 'CHANDELIER_LONG', 'CHANDELIER_SHORT',
  'SESSION_VWAP', 'RSI_DIVERGENCE', 'BULLISH_ENGULFING', 'BEARISH_ENGULFING', 'HAMMER', 'SHOOTING_STAR', 'INSIDE_BAR',
]);

/** Closed candles required for this indicator, including its configured offset. */
export function indicatorRequiredCandles(indicator: Indicator, timeframe: Timeframe = indicator.timeframe ?? '15m'): number {
  return indicatorWarmup(indicator.type, indicatorSettings(indicator), intervalMs[timeframe]) + (indicator.offset ?? 0);
}

export function strategyLookbackByTimeframe(strategy: StrategyDSL): Map<Timeframe, number> {
  const base = strategy.timeframe ?? '15m';
  const filterBars = strategy.filters?.some(filter => filter.volumeFilterMinSMA !== undefined) ? 21
    : strategy.filters?.some(filter => filter.minVolatilityATR !== undefined || filter.maxVolatilityATR !== undefined) ? 14 : 2;
  const riskBars = usesAtrRisk(strategy.riskParameters) ? strategy.riskParameters.atrPeriod ?? 14 : 2;
  const frames = new Map<Timeframe, number>([[base, Math.max(filterBars, riskBars)]]);
  for (const condition of strategyConditions(strategy)) {
    const indicators = typeof condition.right === 'object' ? [condition.left, condition.right] : [condition.left];
    for (const indicator of indicators) {
      const timeframe = indicator.timeframe ?? base;
      const needed = indicatorRequiredCandles(indicator, timeframe) + Number(condition.comparator.startsWith('CROSSES_'));
      frames.set(timeframe, Math.max(frames.get(timeframe) ?? 2, needed));
    }
  }
  return frames;
}

/** The value at one candle. Every indicator the evaluator or a chart reads comes through here. */
function evaluateIndicatorValue(
  ind: Indicator,
  targetIdx: number,
  data: OHLCV[],
  calcCache: Map<string, number[]>,
): number {
  const offset = ind.offset ?? 0;
  targetIdx -= offset;
  if (!Number.isInteger(offset) || offset < 0 || targetIdx < 0 || !data[targetIdx]) return NaN;
  if (!candleIndicators.has(ind.type) || ind.type.startsWith('TIME_SINCE_')) return NaN;

  const cacheKey = JSON.stringify([ind.type, ind.source, Object.entries(ind.parameters ?? {}).sort()]);
  let series = calcCache.get(cacheKey);
  if (!series) {
    series = seriesFor(ind, data);
    calcCache.set(cacheKey, series);
  }
  return (series[targetIdx] ?? NaN) * (ind.parameters?.factor ?? 1);
}

/** One value per bar, exactly as the evaluator reads it: NaN until warm, with offset and factor applied. Bars use the indicator's own timeframe. */
export function indicatorSeries(indicator: Indicator, bars: OHLCV[]): number[] {
  const cache = new Map<string, number[]>();
  return bars.map((_, index) => evaluateIndicatorValue(indicator, index, bars, cache));
}

export function compareConditionValues(
  left: number, right: number, comparator: Condition['comparator'], previous?: () => [number, number],
): boolean {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  switch (comparator) {
    case 'GREATER_THAN': return left > right;
    case 'LESS_THAN': return left < right;
    case 'EQUAL': return left === right || Math.abs(left - right) < 1e-8 * Math.min(1, Math.max(Math.abs(left), Math.abs(right)));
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

    // A score gate assigns one point to each true condition. Required conditions must hold and earn no points.
    if (typeof gate === 'number') return gate > 0 && conditions.every(condition => !condition.required || matches(condition, false)) &&
      conditions.filter(condition => !condition.required && matches(condition, false)).length >= gate;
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

  const primary: Direction = strategy.action.type === 'SELL' ? -1 : 1;
  const rules = (direction: Direction) => direction === primary ? strategy : strategy.oppositeSide;
  const { riskParameters: risk } = strategy;
  let atrSeries: number[] | undefined;

  function enters(direction: Direction, index: number, state?: SignalState): boolean {
    return evaluate(rules(direction)?.entryConditions ?? [], index, state, entryGate, { allowInitialCooldown: true });
  }

  /** The direction to enter on this candle. Rules for both directions at once cancel out. */
  function signal(index: number, state?: SignalState): Direction | undefined {
    const long = enters(1, index, state);
    if (long === enters(-1, index, state)) return;
    const timestamp = data[index].timestamp + intervalMs[base];
    const allowed = filters?.every(({ sessions, daysOfWeek, rules }) =>
      (!daysOfWeek?.length || daysOfWeek.includes(new Date(timestamp).getUTCDay() || 7)) &&
      (!sessions?.length || sessions.some(session => sessionIsOpen(session, timestamp))) &&
      (!rules.length || evaluate(rules, index, state))) ?? true;
    return allowed ? long ? 1 : -1 : undefined;
  }

  return {
    signal,
    /** Whether the strategy's main direction enters on this candle. */
    entry(index: number, state?: SignalState) {
      return signal(index, state) === primary;
    },
    exit(index: number, state?: SignalState, direction: Direction = primary) {
      return evaluate(rules(direction)?.exitConditions ?? [], index, state);
    },
    exitOnTrade(index: number, state: SignalState, tradeClock: TradeSignalClock, direction: Direction = primary) {
      return evaluate(rules(direction)?.exitConditions ?? [], index, state, false, { tradeClock });
    },
    /** The ATR that stop and target distances use, on this candle. */
    riskAtr(index: number): number {
      if (!usesAtrRisk(risk)) return NaN;
      const period = risk.atrPeriod ?? 14;
      atrSeries ??= calculateATR(data.map(bar => bar.high), data.map(bar => bar.low), data.map(bar => bar.close), period);
      return index < period - 1 ? NaN : atrSeries[index] ?? NaN;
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

  const first = tradeStartTimestamp === undefined ? 0 : data.findIndex(bar => bar.timestamp >= tradeStartTimestamp);
  const startIndex = first < 0 ? data.length : first;
  const startPrice = data[startIndex]?.close ?? 1;
  const endPrice = data[startIndex] ? data.at(-1)!.close : startPrice;
  const primary: Direction = strategy?.action.type === 'SELL' ? -1 : 1;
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
  let pendingLimit: { price: number; atr: number } | undefined;
  let skippedStops = 0;
  let account = markAccountRisk(undefined, risk, cashEquity, data[startIndex]?.timestamp ?? 0);
  let position: {
    direction: Direction;
    risk: RiskParameters;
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
    const openPnl = (price - position.entry) * position.qty * position.direction;
    return Math.max(0, cashEquity + Math.max(-margin, openPnl));
  }

  function openPosition(index: number, fillAt: number, referencePrice: number, direction: Direction, atr: number) {
    const entry = referencePrice * (maker ? 1 : 1 + direction * slipRate);
    const resolved = resolveRisk(risk, { atr, price: entry, direction, leverage: effectiveLeverage });
    if (!resolved) {
      skippedStops++;
      return;
    }
    const size = calculatePositionSize({ ...executionStrategy, riskParameters: resolved }, cashEquity, cashEquity, entry, effectiveLeverage);
    if (!size) return;
    position = {
      direction, risk: resolved,
      openedAt: fillAt, entryIndex: index, entry, entrySlippage: Math.abs(entry - referencePrice),
      initialQty: size.qty, qty: size.qty, realizedPnl: 0,
      protection: { bestPrice: entry, nextTarget: 0, breakEven: false, trailingPct: resolved.trailingStopPercentage },
    };
    lastTradeAt = fillAt;
  }

  function closePosition(index: number, fillAt: number, referencePrice: number, quantity: number, reason: ExecutedTrade['reason']) {
    if (!position || quantity <= 0) return;
    const { direction } = position;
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

  let executionIssue = strategy ? simulationRiskError(strategy) ?? (strategy.oppositeSide && orderType !== 'MARKET'
    ? 'Strategies that trade both directions use market orders.' : undefined) ?? (
    strategy.instruments.length !== 1 || !['BUY', 'SELL'].includes(strategy.action.type) || (orderType !== 'MARKET' && !maker)
      ? 'This backtest supports single-market strategies with long or short market and limit entries.'
      : undefined) ?? (
    strategy.action.limitPriceOffsetPct !== undefined && (!maker || strategy.action.limitPriceOffsetPct < 0 ||
      (primary === 1 && strategy.action.limitPriceOffsetPct >= 100))
      ? 'A limit offset requires a limit order and an attainable, nonnegative percentage.'
      : undefined) : undefined;
  for (let i = startIndex; i < data.length; i++) {
    const candle = data[i];
    const closeAt = candle.timestamp + duration;
    const isLast = i === data.length - 1;
    const direction = position?.direction ?? primary;
    const adverse = direction === 1 ? candle.low : candle.high;
    let favorable = direction === 1 ? candle.high : candle.low;
    account = markAccountRisk(account, risk, markedEquity(candle.open), candle.timestamp);
    if (!riskAllowsEntry(account, risk)) pendingLimit = undefined;
    if (pendingLimit !== undefined && (adverse - pendingLimit.price) * direction <= 0) {
      const { price, atr } = pendingLimit;
      const fill = (candle.open - price) * direction < 0 ? candle.open : price;
      openPosition(i, candle.timestamp, fill, direction, atr);
      // An intrabar limit touch gives no evidence that the favorable extreme came after the fill.
      if ((candle.open - price) * direction > 0) {
        favorable = (candle.close - fill) * direction > 0 ? candle.close : fill;
      }
      pendingLimit = undefined;
    }

    if (position && (account.dailyHalt || account.portfolioHalt)) {
      closePosition(i, candle.timestamp, candle.open, position.qty, 'RISK_LIMIT');
    }
    // When a candle hits both stop and target, the intrabar order is unknown. Process existing stops first.
    if (position) {
      const stop = adverseExit(position.protection, position.risk, position.entry, direction, effectiveLeverage, adverse);
      if (stop?.level !== undefined) {
        const fill = (candle.open - stop.level) * direction < 0 ? candle.open : stop.level;
        closePosition(i, closeAt, fill, position.qty, stop.reason);
      }
    }

    while (position && targets[position.protection.nextTarget]) {
      const target = targets[position.protection.nextTarget];
      const level = priceAtGain(position.entry, direction, target.targetPercentage);
      if ((favorable - level) * direction < -1e-10) break;
      position.protection = advanceProtection(position.protection, position.risk, position.entry, direction, level, target);
      closePosition(i, closeAt, level, position.initialQty * target.allocationPercentage / 100, 'TAKE_PROFIT');
    }

    if (position && !targets.length && position.risk.takeProfitPercentage) {
      const level = priceAtGain(position.entry, direction, position.risk.takeProfitPercentage);
      if ((favorable - level) * direction >= -1e-10) closePosition(i, closeAt, level, position.qty, 'TAKE_PROFIT');
    }

    account = markAccountRisk(account, risk, markedEquity(candle.close), closeAt);
    if (position) {
      position.protection = advanceProtection(position.protection, position.risk, position.entry, direction, favorable);
      const timing = { enteredAt: position.openedAt, lastTradeAt };
      const reverse = !!strategy?.oppositeSide && evaluate?.signal(i, timing) === -direction;
      const signalExit = reverse || evaluate?.exit(i, timing, direction);
      if (account.dailyHalt || account.portfolioHalt) {
        closePosition(i, closeAt, candle.close, position.qty, 'RISK_LIMIT');
      } else if (signalExit || isLast) {
        closePosition(i, closeAt, candle.close, position.qty, signalExit ? 'SIGNAL_EXIT' : 'END_OF_DATA');
        account = markAccountRisk(account, risk, cashEquity, closeAt);
        if (reverse && !isLast && !executionIssue && riskAllowsEntry(account, risk)) {
          openPosition(i, closeAt, candle.close, direction === 1 ? -1 : 1, evaluate!.riskAtr(i));
        }
      }
    } else if (!isLast && pendingLimit === undefined && !executionIssue && riskAllowsEntry(account, risk)) {
      // A position stopped out during this candle leaves its close free for a new signal, as in paper trading.
      const signal = evaluate ? evaluate.signal(i, { lastTradeAt }) : i % 18 === 0 ? primary : undefined;
      const atr = evaluate?.riskAtr(i) ?? NaN;
      if (signal) {
        if (maker) pendingLimit = { price: candle.close * (1 - signal * Math.max(0, strategy?.action.limitPriceOffsetPct ?? 0) / 100), atr };
        else openPosition(i, closeAt, candle.close, signal, atr);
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

  if (skippedStops && !trades.length) {
    executionIssue ??= 'Entry signals appeared, but the ATR stop or target was too wide to place at this leverage. Lower the leverage or the ATR multiple.';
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
