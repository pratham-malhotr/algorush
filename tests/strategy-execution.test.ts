import assert from 'node:assert/strict';
import test from 'node:test';
import { createStrategyEvaluator, generateMockData, runLocalBacktest, strategyLookbackByTimeframe, type OHLCV } from '../src/lib/backtester/engine';
import { intervalMs, latestCloseTime } from '../src/lib/paper/market';
import { paperStrategyError } from '../src/lib/paper/strategy';
import { getBinanceStrategyCandles } from '../src/lib/prices/binanceSpot';
import { usePaperTradingStore } from '../src/store/usePaperTradingStore';
import type { Condition, StrategyDSL } from '../src/lib/types/strategy';

const minute = intervalMs['1m'];
const monday = Date.UTC(2026, 5, 15, 13);
const above = (threshold: number): Condition => ({ id: `price-${threshold}`, left: { type: 'PRICE' }, comparator: 'GREATER_THAN', right: threshold });
const elapsed = (seconds: number, type: 'TIME_SINCE_ENTRY' | 'TIME_SINCE_LAST_TRADE'): Condition => ({
  id: type, left: { type }, comparator: 'GREATER_THAN_OR_EQUAL', right: seconds,
});

function bar(index: number, close: number, values: Partial<OHLCV> = {}, start = monday): OHLCV {
  const timestamp = start + minute * index;
  return { timestamp, date: new Date(timestamp).toISOString(), open: close, low: close, high: close, close, volume: 50, ...values };
}

function strategy(overrides: Partial<StrategyDSL> = {}): StrategyDSL {
  return {
    name: 'Test strategy', description: '', instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }],
    timeframe: '1m', entryConditions: [above(90)],
    action: { type: 'BUY', quantityType: 'FIXED_USD', quantityValue: 1_000 }, riskParameters: {}, ...overrides,
  };
}

function closeTo(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} was expected to equal ${expected}`);
}

test('session, weekday, ATR, volume and score requirements all constrain an entry', () => {
  const signal = strategy({
    entryConditions: [above(80), above(90), above(110)],
    logicGates: [{ id: 'score', operator: 'WEIGHTED_SCORE', threshold: 2 }],
    filters: [{ sessions: ['OVERLAP'], daysOfWeek: [1], minVolatilityATR: 1, maxVolatilityATR: 3, volumeFilterMinSMA: 2 }],
  });
  const mondayBars = Array.from({ length: 21 }, (_, i) => bar(i, 100, { low: 99, high: 101, volume: i === 20 ? 100 : 50 }));
  const evaluate = createStrategyEvaluator(signal, mondayBars);
  assert.equal(evaluate.entry(19), false);
  assert.equal(evaluate.entry(20), true);
  for (const change of [
    { daysOfWeek: [2] }, { sessions: ['TOKYO'] as const }, { minVolatilityATR: 2.1 }, { maxVolatilityATR: 1.9 }, { volumeFilterMinSMA: 2.1 },
  ]) {
    const filter = { ...signal.filters![0], ...change } as NonNullable<StrategyDSL['filters']>[number];
    assert.equal(createStrategyEvaluator({ ...signal, filters: [filter] }, mondayBars).entry(20), false);
  }
});

test('requested start uses prior data for warmup and lower timeframe crossings do not repeat', () => {
  const candles = [bar(0, 11), bar(1, 11), bar(2, 11), bar(3, 11)];
  const movingAverage: Condition = { ...above(10), left: { type: 'SMA', parameters: { period: 3 } } };
  const result = runLocalBacktest(strategy({ entryConditions: [movingAverage] }), candles, 10_000, 1, 0, 0, 'Spot', {}, candles[2].timestamp);
  assert.equal(result.equityCurve[0].date, candles[2].date);
  assert.equal(result.trades[0].entryDate, candles[2].date);

  const cross: Condition = { ...above(10), left: { type: 'PRICE', timeframe: '1m' }, comparator: 'CROSSES_ABOVE' };
  const sample = strategy({ timeframe: '3m', entryConditions: [cross] });
  const signalCandles = [bar(0, 11), bar(3, 11)];
  const lowerCandles = [bar(0, 9), bar(1, 9), bar(2, 11), bar(3, 9), bar(4, 11), bar(5, 11)];
  const evaluate = createStrategyEvaluator(sample, signalCandles, { '1m': lowerCandles });
  assert.equal(evaluate.entry(0), true);
  assert.equal(evaluate.entry(1), false);

  const generated = generateMockData(7, 100, '3m');
  assert.equal(generated[1].timestamp - generated[0].timestamp, intervalMs['3m']);
  assert.equal(generated.at(-1)!.timestamp, latestCloseTime('3m', Date.now()) - intervalMs['3m']);
});

test('large indicator lookbacks request contiguous Binance pages without including the current candle', async t => {
  const rules: Condition[] = [{ ...above(20), left: { type: 'STOCHASTIC_D', timeframe: '3m', offset: 100,
    parameters: { period: 500, smoothK: 500, smoothD: 500 } }, comparator: 'CROSSES_ABOVE' }];
  const needed = strategyLookbackByTimeframe(strategy({ entryConditions: rules })).get('3m')!;
  assert.equal(needed, 1599);
  assert.match(paperStrategyError(strategy({ entryConditions: rules })) ?? '', /1,000 candles/);
  const now = monday + 4 * minute;
  const duration = intervalMs['3m'];
  const boundary = latestCloseTime('3m', now);
  t.mock.method(Date, 'now', () => now);
  const requests: [number, number][] = [];
  t.mock.method(globalThis, 'fetch', async (input: URL) => {
    const end = Number(input.searchParams.get('endTime'));
    const count = Number(input.searchParams.get('limit'));
    requests.push([end, count]);
    return Response.json(Array.from({ length: count }, (_, i) => {
      const open = end + 1 - (count - i) * duration;
      return [open, '100', '101', '99', '100', '30', open + duration - 1];
    }));
  });

  const candles = await getBinanceStrategyCandles('HISTORYDEMO/USDT', '3m', needed);
  assert.deepEqual(requests, [[boundary - 1000 * duration - 1, 599], [boundary - 1, 1000]]);
  assert.equal(candles.length, needed);
  assert.equal(candles.at(-1)?.timestamp, boundary - duration);
});

test('backtest scales targets from initial size, holds the runner, and obeys the notional cap', () => {
  const advanced = strategy({
    action: { ...strategy().action, leverage: 4 },
    riskParameters: {
      stopLossPercentage: 4, takeProfitPercentage: 2, maxPositionSizeUSD: 800,
      takeProfitLadder: [
        { targetPercentage: 2, allocationPercentage: 50, moveToBreakEven: true },
        { targetPercentage: 5, allocationPercentage: 25, trailingStopPct: 1 },
      ],
    },
  });
  const candles = [bar(0, 100), bar(1, 104, { open: 102, low: 102 }), bar(2, 106, { open: 104, low: 104 }), bar(3, 101, { open: 105.5, high: 106, low: 99 })];
  const result = runLocalBacktest(advanced, candles, 10_000, 1, 0, 0, 'Spot');
  assert.deepEqual(result.trades.map(fill => [fill.reason, fill.qty]), [['TAKE_PROFIT', 4], ['TAKE_PROFIT', 2], ['TRAILING_STOP', 2]]);
  closeTo(result.trades[2].exitPrice, 104.94);
  assert.equal(result.metrics.avgDuration, '2m');
  assert.equal(result.metrics.walkForwardRobustness, '—');
});

test('limit entry uses a later fill and fees and slippage are charged once', () => {
  const limit = strategy({ action: { ...strategy().action, orderType: 'LIMIT', limitPriceOffsetPct: 2 } });
  const candles = [bar(0, 100), bar(1, 101, { low: 99 }), bar(2, 110, { open: 97, low: 96 })];
  const result = runLocalBacktest(limit, candles, 10_000, 1, 0, 0, 'Spot');
  assert.equal(result.trades[0].entryDate, candles[2].date);
  assert.equal(result.trades[0].entryPrice, 97);

  const market = runLocalBacktest(strategy(), [bar(0, 100), bar(1, 110)], 10_000, 1, 1, 1, 'Spot').trades[0];
  const qty = 1_000 / 101;
  assert.equal(market.slippageCost, +(qty * 2.1).toFixed(2));
  assert.equal(market.feeCost, +(qty * 209.9 * 0.01).toFixed(2));
  assert.equal(market.netPnl, +(qty * (108.9 - 101 - 209.9 * 0.01)).toFixed(2));
});

test('backtest halts entry after an account loss limit or consecutive losing positions', () => {
  const candles = [bar(0, 100), bar(1, 95, { low: 94 }), bar(2, 100), bar(3, 95), bar(4, 100)];
  const drawdown = strategy({ riskParameters: { maxPortfolioLossPct: 0.4 } });
  const daily = strategy({ riskParameters: { maxDailyDrawdownPct: 0.4 } });
  const streak = strategy({ riskParameters: { stopLossPercentage: 2, maxConsecutiveLosses: 1 } });
  for (const [sample, reason] of [[drawdown, 'RISK_LIMIT'], [daily, 'RISK_LIMIT'], [streak, 'STOP_LOSS']] as const) {
    const result = runLocalBacktest(sample, candles, 10_000, 1, 0, 0, 'Spot');
    assert.deepEqual(result.trades.map(fill => fill.reason), [reason]);
  }
});

test('a re-entry cooldown admits the first signal and applies the delay after each fill', () => {
  const cooldown = elapsed(120, 'TIME_SINCE_LAST_TRADE');
  const sample = strategy({ entryConditions: [above(90), cooldown], exitConditions: [elapsed(60, 'TIME_SINCE_ENTRY')] });
  const candles = Array.from({ length: 8 }, (_, i) => bar(i, 100));
  const result = runLocalBacktest(sample, candles, 10_000, 1, 0, 0, 'Spot');
  assert.deepEqual(result.trades.map(fill => fill.entryDate), [0, 3, 6].map(i => candles[i].date));
  assert.equal(createStrategyEvaluator({ ...sample, entryConditions: [above(110), cooldown] }, candles).entry(0), false);

  const maxAge = { ...cooldown, comparator: 'LESS_THAN' } as const;
  const requireRecentFill = createStrategyEvaluator({ ...sample, entryConditions: [above(90), maxAge] }, candles);
  assert.equal(requireRecentFill.entry(0), false);
  assert.equal(requireRecentFill.entry(1, { lastTradeAt: candles[1].timestamp }), true);
});

test('paper cooldown admits the first fill and waits through ineligible candle closes', t => {
  let now = monday;
  t.mock.method(Date, 'now', () => now);
  usePaperTradingStore.setState(usePaperTradingStore.getInitialState());
  const { deployStrategy, applyMarketUpdate } = usePaperTradingStore.getState();
  deployStrategy(strategy({ entryConditions: [above(90), elapsed(90, 'TIME_SINCE_LAST_TRADE')],
    exitConditions: [elapsed(5, 'TIME_SINCE_ENTRY')] }), { validate: true });

  now += 2_000;
  applyMarketUpdate('BTC/USDT', { id: 1, price: 100, timestamp: now }, { '1m': [bar(-2, 100), bar(-1, 100)] });
  now += 5_000;
  applyMarketUpdate('BTC/USDT', { id: 2, price: 100, timestamp: now }, {});
  now = monday + minute + 2_000;
  applyMarketUpdate('BTC/USDT', { id: 3, price: 100, timestamp: now }, { '1m': [bar(-1, 100), bar(0, 100)] });
  assert.deepEqual(usePaperTradingStore.getState().trades.map(fill => fill.marketTradeId), [2, 1]);
  now = monday + 2 * minute + 2_000;
  applyMarketUpdate('BTC/USDT', { id: 4, price: 100, timestamp: now }, { '1m': [bar(0, 100), bar(1, 100)] });
  assert.deepEqual(usePaperTradingStore.getState().trades.map(fill => fill.marketTradeId), [4, 2, 1]);
});

test('a mixed paper exit uses the current closed candle and the latest trade clock', t => {
  let now = monday;
  t.mock.method(Date, 'now', () => now);
  usePaperTradingStore.setState(usePaperTradingStore.getInitialState());
  const { deployStrategy, applyMarketUpdate } = usePaperTradingStore.getState();
  deployStrategy(strategy({ exitConditions: [
    { ...above(105), comparator: 'LESS_THAN' }, elapsed(25, 'TIME_SINCE_ENTRY'),
  ] }), { validate: true });

  now += 2_000;
  applyMarketUpdate('BTC/USDT', { id: 1, price: 100, timestamp: now }, { '1m': [bar(-2, 100), bar(-1, 100)] });
  now += 24_000;
  applyMarketUpdate('BTC/USDT', { id: 2, price: 103, timestamp: now }, {});
  assert.equal(usePaperTradingStore.getState().positions.length, 1);
  now += 1_000;
  applyMarketUpdate('BTC/USDT', { id: 3, price: 106, timestamp: now }, {});
  assert.equal(usePaperTradingStore.getState().positions.length, 0);
  assert.deepEqual(usePaperTradingStore.getState().trades.map(fill => [fill.marketTradeId, fill.price]), [[3, 106], [1, 100]]);
});

test('mixed paper exits wait for a confirmed snapshot after the cached bar expires', t => {
  let now = monday;
  t.mock.method(Date, 'now', () => now);
  usePaperTradingStore.setState(usePaperTradingStore.getInitialState());
  const { deployStrategy, applyMarketUpdate } = usePaperTradingStore.getState();
  deployStrategy(strategy({ exitConditions: [
    { ...above(105), comparator: 'LESS_THAN' }, elapsed(70, 'TIME_SINCE_ENTRY'),
  ] }), { validate: true });

  now += 2_000;
  applyMarketUpdate('BTC/USDT', { id: 1, price: 100, timestamp: now }, { '1m': [bar(-2, 100), bar(-1, 100)] });
  now += 70_000;
  applyMarketUpdate('BTC/USDT', { id: 2, price: 100, timestamp: now }, {});
  now += 1_000;
  applyMarketUpdate('BTC/USDT', { id: 3, price: 100, timestamp: now }, { '1m': [bar(0, 110), bar(1, 100)] });
  now += 1_000;
  applyMarketUpdate('BTC/USDT', { id: 4, price: 100, timestamp: now }, { '1m': [bar(-1, 100), bar(0, 110)] });
  assert.equal(usePaperTradingStore.getState().positions.length, 1);
  now = monday + 2 * minute + 1_000;
  applyMarketUpdate('BTC/USDT', { id: 5, price: 100, timestamp: now }, { '1m': [bar(0, 110), bar(1, 100)] });
  assert.deepEqual(usePaperTradingStore.getState().trades.map(fill => fill.marketTradeId), [5, 1]);
});

test('paper trading fills each staged exit with fresh venue prints and retains collateral for the runner', t => {
  const closeTime = latestCloseTime('1m', Date.now());
  let now = closeTime + 10_000;
  t.mock.method(Date, 'now', () => now);
  usePaperTradingStore.setState(usePaperTradingStore.getInitialState());
  const { deployStrategy, applyMarketUpdate } = usePaperTradingStore.getState();
  deployStrategy(strategy({ riskParameters: {
    stopLossPercentage: 4,
    takeProfitLadder: [{ targetPercentage: 3, allocationPercentage: 40, moveToBreakEven: true },
      { targetPercentage: 5, allocationPercentage: 30, trailingStopPct: 1 }],
  } }), { validate: true });
  const candles = { '1m': [bar(-2, 100, {}, closeTime), bar(-1, 100, {}, closeTime)] };
  const update = (id: number, price: number, snapshot = false) =>
    applyMarketUpdate('BTC/USDT', { id, price, timestamp: ++now }, snapshot ? candles : {});

  update(1, 100, true);
  update(2, 103);
  update(3, 106);
  closeTo(usePaperTradingStore.getState().positions[0].qty, 3);
  closeTo(usePaperTradingStore.getState().positions[0].margin!, 300);
  update(4, 104);
  const result = usePaperTradingStore.getState();
  assert.equal(result.positions.length, 0);
  assert.deepEqual(result.trades.map(fill => [fill.qty, fill.price, fill.marketTradeId]), [[3, 104, 4], [3, 106, 3], [4, 103, 2], [10, 100, 1]]);
  const fees = 0.001 * (10 * 100 + 4 * 103 + 3 * 106 + 3 * 104);
  closeTo(result.activeStrategies[0].realizedPnl!, 42 - fees);
  closeTo(result.balance, 100_042 - fees);
  closeTo(result.trades.reduce((total, { fee = 0 }) => total + fee, 0), fees);
});

test('the backward-compatible refresh hook requires a venue fill for active strategies', async t => {
  let now = monday + 1_000;
  t.mock.method(Date, 'now', () => now);
  usePaperTradingStore.setState(usePaperTradingStore.getInitialState());
  const store = usePaperTradingStore.getState();
  store.deployStrategy(strategy(), { validate: true });
  const id = usePaperTradingStore.getState().activeStrategies[0].id;
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const query = new URL(input, 'http://localhost').searchParams;
    assert.equal(query.get('symbol'), 'BTC/USDT');
    if (query.has('interval')) return Response.json({ candles: [bar(-2, 100), bar(-1, 100)] });
    return Response.json({ trade: { id: 18, price: 100, timestamp: now } });
  });
  now++;
  store.updateMarketPrices({ 'BTC/USDT': 999 });
  store.executeTrade('BUY', 'BTC/USDT', 1, 999);
  store.markStrategyTriggered(id, true);
  assert.equal(usePaperTradingStore.getState().trades.length, 0);
  assert.equal(usePaperTradingStore.getState().activeStrategies[0].hasTriggeredEntry, false);
  await new Promise<void>(resolve => setImmediate(resolve));
  const [fill] = usePaperTradingStore.getState().trades;
  assert.equal(fill.price, 100);
  assert.equal(fill.marketTradeId, 18);
  assert.equal(fill.strategyId, id);
});
