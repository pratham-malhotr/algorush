import type { Condition, Indicator, RiskParameters, StrategyDSL } from '../types/strategy';
import { generateMockData, getRealisticAssetPrice } from '../backtester/engine';
import {
  loadHistoricalMarket, simulateHistoricalMarket, splitHistoricalMarket, type BacktestConfig, type HistoricalMarket,
} from '../builder/backtestHistory';
import { intervalMs } from '../paper/market';

export type OptimizationMetric = 'SHARPE' | 'WIN_RATE' | 'MIN_DRAWDOWN';

type Path = (string | number)[];

/** One number that the optimizer may change, and every place in the strategy where it is used. */
export interface ParameterGene {
  key: string;
  label: string;
  group: 'indicator' | 'threshold' | 'risk';
  paths: Path[];
  current: number;
  min: number;
  max: number;
  step: number;
}

export interface PeriodMetrics {
  sharpeRatio: number;
  totalReturnPct: number;
  winRatePct: number;
  maxDrawdownPct: number;
  trades: number;
}

export interface CandidateChromosome {
  id: string;
  generation: number;
  genes: Record<string, number>;
  strategy: StrategyDSL;
  /** Measured on the earlier candles, which the search used to choose it. */
  metrics: PeriodMetrics & { score: number };
  /** Measured on the later candles, which played no part in the choice. */
  outOfSample: PeriodMetrics;
}

export interface OptimizationResult {
  dataSource: 'BINANCE_SPOT' | 'SIMULATED';
  generationsRun: number;
  evaluated: number;
  genes: ParameterGene[];
  period: { from: number; splitAt: number; through: number };
  bestChromosome: CandidateChromosome;
  topCandidates: CandidateChromosome[];
  baselineMetrics: PeriodMetrics;
  baselineOutOfSample: PeriodMetrics;
}

export const inSampleShare = 0.7;
const defaultConfig: BacktestConfig = { capital: 10_000, days: 90, feeRate: 0.1, slippage: 0.03, benchmark: '' };
const wholeNumbers = new Set(['period', 'fast', 'slow', 'signal', 'conversion', 'base', 'spanB', 'smoothK', 'smoothD', 'stochPeriod']);
const boundedIndicators = /^(?:RSI|ADX|STOCH|MFI|AROON|CHOPPINESS|PLUS_DI|MINUS_DI|BOLLINGER_WIDTH_PERCENTILE|ATR_PERCENTILE)/;
const riskNames: Partial<Record<keyof RiskParameters, string>> = {
  stopLossPercentage: 'Stop %', takeProfitPercentage: 'Target %', trailingStopPercentage: 'Trail %',
  stopLossAtrMultiple: 'Stop ATR×', takeProfitAtrMultiple: 'Target ATR×', trailingStopAtrMultiple: 'Trail ATR×', takeProfitRMultiple: 'Target R',
};

const tidy = (value: number) => Number(value.toPrecision(10));

function ruleLists(strategy: StrategyDSL): [Path, Condition[]][] {
  const { oppositeSide } = strategy;
  return [
    [['entryConditions'], strategy.entryConditions],
    [['exitConditions'], strategy.exitConditions ?? []],
    [['oppositeSide', 'entryConditions'], oppositeSide?.entryConditions ?? []],
    [['oppositeSide', 'exitConditions'], oppositeSide?.exitConditions ?? []],
  ];
}

/** Finds the strategy's own numbers. Values that name the same line, such as both Bollinger Bands, move together. */
export function tunableGenes(strategy: StrategyDSL): ParameterGene[] {
  const genes = new Map<string, ParameterGene>();
  function add(gene: Omit<ParameterGene, 'paths'>, path: Path) {
    const known = genes.get(gene.key);
    if (known) known.paths.push(path);
    else if (gene.max > gene.min) genes.set(gene.key, { ...gene, paths: [path] });
  }

  for (const [listPath, rules] of ruleLists(strategy)) {
    rules.forEach((rule, index) => {
      for (const side of ['left', 'right'] as const) {
        const operand = rule[side];
        if (typeof operand !== 'object') continue;
        const family = operand.type.split('_')[0];
        for (const [name, value] of Object.entries(operand.parameters ?? {})) {
          const whole = wholeNumbers.has(name);
          if (!whole && name !== 'multiplier' && name !== 'factor') continue;
          if (!(value > 0) || (name === 'factor' && value === 1)) continue;
          const step = whole ? Math.max(1, Math.round(value * 0.05)) : 0.1;
          add({
            key: [family, operand.timeframe ?? '', name, value].join(':'),
            label: `${family}${operand.timeframe ? ` ${operand.timeframe}` : ''} ${name}`,
            group: 'indicator', current: value, step,
            min: whole ? Math.max(2, Math.round(value * 0.5)) : Math.max(0.1, tidy(value * 0.5)),
            max: whole ? Math.min(500, Math.round(value * 1.5) + 1) : tidy(value * 1.5),
          }, [...listPath, index, side, 'parameters', name]);
        }
      }
      if (typeof rule.right === 'number' && rule.right !== 0 && rule.comparator !== 'EQUAL') {
        const value = rule.right;
        const spread = Math.abs(value) * 0.3;
        const bounded = boundedIndicators.test(rule.left.type);
        const step = Math.abs(value) >= 10 ? Math.max(1, Math.round(Math.abs(value) * 0.05)) : tidy(Math.abs(value) * 0.05);
        add({
          key: `threshold:${JSON.stringify(rule.left)}:${rule.comparator}:${value}`, label: `${rule.left.type.replaceAll('_', ' ')} level`, group: 'threshold',
          current: value, step, min: bounded ? Math.max(1, value - spread) : tidy(value - spread),
          max: bounded ? Math.min(99, value + spread) : tidy(value + spread),
        }, [...listPath, index, 'right']);
      }
    });
  }

  const risk = strategy.riskParameters;
  const leverage = strategy.action.leverage ?? risk.leverage ?? 1;
  for (const [name, label] of Object.entries(riskNames)) {
    const value = risk[name as keyof RiskParameters];
    if (typeof value !== 'number' || value <= 0) continue;
    const step = value >= 2 ? 0.1 : 0.05;
    const limit = name === 'stopLossPercentage' ? 95 / leverage : name.endsWith('Percentage') ? 95 : Infinity;
    add({
      key: `risk:${name}`, label, group: 'risk', current: value, step,
      min: Math.max(0.1, tidy(value * 0.5)), max: Math.min(limit, tidy(value * 1.5)),
    }, ['riskParameters', name]);
  }
  return [...genes.values()];
}

export function applyGenes(strategy: StrategyDSL, genes: ParameterGene[], values: Record<string, number>): StrategyDSL {
  const tuned = structuredClone(strategy);
  for (const gene of genes) {
    const value = values[gene.key];
    if (value === undefined) continue;
    for (const path of gene.paths) {
      let target = tuned as unknown as Record<string | number, unknown>;
      for (const part of path.slice(0, -1)) target = target[part] as Record<string | number, unknown>;
      target[path[path.length - 1]] = value;
    }
  }
  return tuned;
}

function comparedPeriods(rule: Condition): [Indicator, Indicator] | undefined {
  const { left, right } = rule;
  if (typeof right === 'object' && right.type === left.type && right.timeframe === left.timeframe &&
      left.parameters?.period && right.parameters?.period) return [left, right];
}

/** A tuned rule must still say the same thing, so a fast average stays faster than its slow one. */
function keepsMeaning(tuned: StrategyDSL, original: StrategyDSL): boolean {
  const before = ruleLists(original).flatMap(([, rules]) => rules);
  return ruleLists(tuned).flatMap(([, rules]) => rules).every((rule, index) => {
    for (const operand of [rule.left, rule.right]) {
      if (typeof operand === 'object' && operand.type.startsWith('MACD') &&
          (operand.parameters?.fast ?? 12) >= (operand.parameters?.slow ?? 26)) return false;
    }
    const now = comparedPeriods(rule);
    const then = comparedPeriods(before[index]);
    if (!now || !then) return true;
    const order = ([a, b]: [Indicator, Indicator]) => Math.sign(a.parameters!.period - b.parameters!.period);
    return order(now) === order(then);
  });
}

function measure(strategy: StrategyDSL, config: BacktestConfig, market: HistoricalMarket): PeriodMetrics {
  const { metrics, trades } = simulateHistoricalMarket(strategy, config, market);
  return {
    sharpeRatio: Number(metrics.sharpeRatio) || 0,
    totalReturnPct: Number(metrics.totalReturnRaw.toFixed(1)),
    winRatePct: Number(metrics.winRateRaw.toFixed(1)),
    maxDrawdownPct: Number(metrics.maxDrawdownRaw.toFixed(1)),
    trades: trades.length,
  };
}

function fitness({ sharpeRatio, totalReturnPct, winRatePct, maxDrawdownPct, trades }: PeriodMetrics, target: OptimizationMetric): number {
  // A candidate that never trades has no evidence behind it.
  if (trades === 0) return -1_000_000;
  let score = sharpeRatio * 2 + totalReturnPct / 10 - maxDrawdownPct * 0.5;
  if (target === 'WIN_RATE') score = winRatePct * 2 - maxDrawdownPct;
  if (target === 'MIN_DRAWDOWN') score = (100 - maxDrawdownPct) * 2 + totalReturnPct / 10;
  // A good score from a handful of trades is mostly luck.
  return Number((score > 0 ? score * Math.min(1, trades / 20) : score).toFixed(2));
}

function randomSource(seed: string) {
  let state = 2166136261;
  for (const letter of seed) state = Math.imul(state ^ letter.charCodeAt(0), 16777619);
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

type OptimizerInput = {
  strategy: StrategyDSL; market: HistoricalMarket; config: BacktestConfig; target: OptimizationMetric;
  generations: number; perGeneration: number; dataSource: OptimizationResult['dataSource'];
};

function* evolve({ strategy, market, config, target, generations, perGeneration, dataSource }: OptimizerInput): Generator<number, OptimizationResult> {
  const genes = tunableGenes(strategy);
  if (!genes.length) throw new Error('This strategy has no numbers to tune. Add an indicator period, a threshold or a stop first.');
  const [inSample, outOfSample] = splitHistoricalMarket(market, inSampleShare);
  if (inSample.visible.length < 50 || outOfSample.visible.length < 20) {
    throw new Error('Too few candles to hold back an untouched test period. Use a longer lookback.');
  }
  const random = randomSource(JSON.stringify([strategy.entryConditions, strategy.oppositeSide, strategy.riskParameters, target]));
  const seen = new Set<string>();
  const pool: { id: string; generation: number; genes: Record<string, number>; strategy: StrategyDSL; metrics: CandidateChromosome['metrics'] }[] = [];

  function snap(gene: ParameterGene, value: number) {
    const steps = Math.round((value - gene.current) / gene.step);
    return tidy(Math.min(gene.max, Math.max(gene.min, gene.current + steps * gene.step)));
  }
  function evaluate(values: Record<string, number>, generation: number) {
    const key = genes.map(gene => values[gene.key]).join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    const tuned = applyGenes(strategy, genes, values);
    if (!keepsMeaning(tuned, strategy)) return false;
    try {
      const metrics = measure(tuned, config, inSample);
      pool.push({ id: `chrom-${generation}-${pool.length + 1}`, generation, genes: values, strategy: tuned, metrics: { ...metrics, score: fitness(metrics, target) } });
      return true;
    } catch (error) {
      if (generation === 0) throw error; // The strategy itself cannot run, so no variation of it can either.
      return false;
    }
  }
  function child(generation: number) {
    const parent = () => {
      const [a, b] = [pool[Math.floor(random() * pool.length)], pool[Math.floor(random() * pool.length)]];
      return a.metrics.score >= b.metrics.score ? a : b;
    };
    const [mother, father] = [parent(), parent()];
    const forced = Math.floor(random() * genes.length);
    return Object.fromEntries(genes.map((gene, index) => {
      const inherited = (random() < 0.5 ? mother : father).genes[gene.key];
      if (generation === 1) return [gene.key, snap(gene, gene.min + random() * (gene.max - gene.min))];
      if (index !== forced && random() > 0.25) return [gene.key, inherited];
      return [gene.key, snap(gene, inherited + (random() - 0.5) * (gene.max - gene.min) * 0.5)];
    }));
  }

  evaluate(Object.fromEntries(genes.map(gene => [gene.key, gene.current])), 0);
  const baseline = pool[0];
  let generation = 0;
  while (generation < generations) {
    generation++;
    let found = 0;
    for (let attempt = 0; found < perGeneration && attempt < perGeneration * 8; attempt++) {
      if (evaluate(child(generation), generation)) {
        found++;
        yield generation;
      }
    }
    pool.sort((a, b) => b.metrics.score - a.metrics.score);
    pool.length = Math.min(pool.length, perGeneration * 2);
    if (found === 0) break; // Every nearby combination has been tried.
  }

  // The later candles are read once, after the ranking is final.
  const topCandidates = pool.slice(0, 5).map(candidate => ({ ...candidate, outOfSample: measure(candidate.strategy, config, outOfSample) }));
  return {
    dataSource, generationsRun: generation, evaluated: seen.size, genes,
    period: { from: inSample.visible[0].timestamp, splitAt: outOfSample.first, through: market.through },
    bestChromosome: topCandidates[0], topCandidates,
    baselineMetrics: baseline.metrics,
    baselineOutOfSample: measure(strategy, config, outOfSample),
  };
}

const sampleStrategy: StrategyDSL = {
  name: 'EMA cross sample', description: 'Used when no strategy is loaded.',
  instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }], timeframe: '1h',
  entryConditions: [{
    id: 'cross', left: { type: 'EMA', parameters: { period: 10 } }, comparator: 'CROSSES_ABOVE', right: { type: 'EMA', parameters: { period: 30 } },
  }],
  action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 50 },
  riskParameters: { stopLossPercentage: 3, takeProfitPercentage: 6 },
};

/** Generated candles for tests and offline checks. Never present a result from them as a backtest. */
export function simulatedMarket(strategy: StrategyDSL, days = 90): HistoricalMarket {
  const timeframe = strategy.timeframe ?? '15m';
  const symbol = strategy.instruments[0]?.symbol ?? 'BTC/USDT';
  const { price, volatility } = getRealisticAssetPrice(symbol);
  const bars = generateMockData(days, price, timeframe, volatility, `${symbol}_${timeframe}_${days}`);
  return {
    bars, series: { [timeframe]: bars }, visible: bars, comparison: undefined,
    first: bars[0].timestamp, through: bars[bars.length - 1].timestamp + intervalMs[timeframe], timeframe, benchmarkSymbol: symbol,
  };
}

/** Synchronous form. Without a market it runs on generated candles and says so in dataSource. */
export function runGeneticOptimization(
  strategy: StrategyDSL | null, target: OptimizationMetric = 'SHARPE', generations = 30, populationSize = 20,
  market?: HistoricalMarket, config: BacktestConfig = defaultConfig,
): OptimizationResult {
  const subject = strategy ?? sampleStrategy;
  const run = evolve({
    strategy: subject, market: market ?? simulatedMarket(subject), config, target, generations,
    perGeneration: Math.max(1, Math.floor(populationSize / 2)), dataSource: market ? 'BINANCE_SPOT' : 'SIMULATED',
  });
  let step = run.next();
  while (!step.done) step = run.next();
  return step.value;
}

/** Loads enough history to warm up the longest period that the search may try. */
export function loadOptimizationMarket(strategy: StrategyDSL, config: BacktestConfig, signal: AbortSignal): Promise<HistoricalMarket> {
  const longest = Object.fromEntries(tunableGenes(strategy).filter(gene => gene.group === 'indicator').map(gene => [gene.key, gene.max]));
  return loadHistoricalMarket(applyGenes(strategy, tunableGenes(strategy), longest), config, signal);
}

const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/** Tunes the strategy on real Binance Spot candles without freezing the page. */
export async function optimizeStrategy(strategy: StrategyDSL, options: {
  config: BacktestConfig; target: OptimizationMetric; generations: number; signal: AbortSignal; onProgress?: (generation: number) => void;
}): Promise<OptimizationResult> {
  const { config, target, generations, signal, onProgress } = options;
  const market = await loadOptimizationMarket(strategy, config, signal);
  const run = evolve({ strategy, market, config, target, generations, perGeneration: 10, dataSource: 'BINANCE_SPOT' });
  let step = run.next();
  let pausedAt = performance.now();
  while (!step.done) {
    if (performance.now() - pausedAt > 30) {
      onProgress?.(step.value);
      await pause();
      signal.throwIfAborted();
      pausedAt = performance.now();
    }
    step = run.next();
  }
  return step.value;
}

export type SensitivityGrid = {
  rowLabel?: string;
  columnLabel: string;
  rows: { value?: number; cells: { value: number; metrics?: PeriodMetrics; isCurrent: boolean }[] }[];
};

/** Backtests neighbouring values of the strategy's first two parameters over the whole period. */
export async function measureSensitivity(strategy: StrategyDSL, config: BacktestConfig, signal: AbortSignal, loaded?: HistoricalMarket): Promise<SensitivityGrid> {
  const genes = tunableGenes(strategy);
  const [column, row] = [...genes.filter(gene => gene.group === 'indicator'), ...genes.filter(gene => gene.group !== 'indicator')];
  if (!column) throw new Error('This strategy has no numbers to vary.');
  const market = loaded ?? await loadOptimizationMarket(strategy, config, signal);
  const nearby = (gene: ParameterGene) => [...new Set([0.75, 1, 1.25, 1.5].map(scale => scale === 1 ? gene.current
    : tidy(Math.min(gene.max, Math.max(gene.min, gene.current + Math.round((gene.current * scale - gene.current) / gene.step) * gene.step)))))]
    .sort((a, b) => a - b);
  const rows: SensitivityGrid['rows'] = [];
  for (const rowValue of row ? nearby(row) : [undefined]) {
    const cells = [];
    for (const value of nearby(column)) {
      signal.throwIfAborted();
      const tuned = applyGenes(strategy, genes, { [column.key]: value, ...(row && rowValue !== undefined ? { [row.key]: rowValue } : {}) });
      cells.push({
        value, isCurrent: value === column.current && (!row || rowValue === row.current),
        metrics: keepsMeaning(tuned, strategy) ? measure(tuned, config, market) : undefined,
      });
      await pause();
    }
    rows.push({ value: rowValue, cells });
  }
  return { rowLabel: row?.label, columnLabel: column.label, rows };
}

export function describeGenes(genes: ParameterGene[], values: Record<string, number>): string {
  return genes.map(gene => `${gene.label} ${values[gene.key]}`).join(' • ');
}
