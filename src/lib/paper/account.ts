import { conditionUsesElapsedTime, createStrategyEvaluator, type CandleSeries, type Direction } from '@/lib/backtester/engine'
import { advanceProtection, adverseExit, markAccountRisk, priceAtGain, profitTargets, resolveRisk, riskAllowsEntry, type AccountRiskState, type PositionProtection } from '@/lib/backtester/execution'
import { hasCurrentCandles, intervalMs, isFreshTrade, latestCloseTime, strategyTimeframes, type MarketTrade } from './market'
import { paperPositionSize, paperStrategyError } from './strategy'
import type { RiskParameters, StrategyDSL, Timeframe } from '@/lib/types/strategy'

// The paper trading rules. The browser runs them for guests and the server runs them for signed-in users.

const maxTrades = 500
/** Binance Spot's standard rate. Each strategy exit pays for both sides, as in a backtest. */
export const paperFeeRate = 0.001

export interface Position {
  symbol: string
  qty: number
  avgPrice: number
  currentPrice: number
  side?: 'LONG' | 'SHORT'
  unrealizedPnl?: number
  unrealizedPnlPercent?: number
  strategyId?: string
  openedAt?: number
  margin?: number
  bestPrice?: number
  initialQty?: number
  realizedPnl?: number
  protection?: PositionProtection
  /** The strategy's risk settings with ATR distances fixed as percentages at entry. Positions saved by older versions have none. */
  risk?: RiskParameters
}

export interface Trade {
  id: string
  symbol: string
  type: 'BUY' | 'SELL'
  qty: number
  price: number
  time: string
  marketTradeId?: number
  strategyId?: string
  /** Entry and exit fees, charged when a strategy closes. */
  fee?: number
}

export interface ActiveStrategy {
  id: string
  /** The matching record in the signed-in account. */
  savedId?: string
  name: string
  strategy: StrategyDSL
  status: 'RUNNING' | 'STOPPED'
  pnl: number
  hasTriggeredEntry?: boolean
  startedAt?: number
  lastSignalBar?: number
  lastFillAt?: number
  realizedPnl?: number
  accountRisk?: AccountRiskState
}

export interface EquityDataPoint {
  time: string
  value: number
}

export interface PaperAccount {
  balance: number
  positions: Position[]
  trades: Trade[]
  equityHistory: EquityDataPoint[]
  activeStrategies: ActiveStrategy[]
  currentPrices: Record<string, number>
  haltRequestedAt: number | null
  lastMarketTrades: Record<string, MarketTrade>
  candleSnapshots: Record<string, CandleSeries>
  pendingHalt: boolean
}

export const newPaperAccount = (): PaperAccount => ({
  balance: 100_000,
  positions: [],
  trades: [],
  equityHistory: [{ time: '00:00', value: 100_000 }],
  activeStrategies: [],
  currentPrices: {},
  pendingHalt: false,
  haltRequestedAt: null,
  lastMarketTrades: {},
  candleSnapshots: {},
})

function collateral(position: Position) {
  return position.margin ?? position.avgPrice * position.qty
}

function markPosition(position: Position, price: number): Position {
  const direction = position.side === 'SHORT' ? -1 : 1
  const pnl = Math.max(-collateral(position), (price - position.avgPrice) * position.qty * direction)
  const best = position.bestPrice ?? position.avgPrice
  return {
    ...position,
    currentPrice: price,
    bestPrice: direction > 0 ? Math.max(price, best) : Math.min(price, best),
    unrealizedPnl: pnl,
    unrealizedPnlPercent: pnl / (position.avgPrice * position.qty) * 100,
  }
}

const roundTripFee = (position: Position, qty: number, price: number) =>
  position.strategyId ? qty * (position.avgPrice + price) * paperFeeRate : 0

function equityOf(balance: number, positions: Position[]) {
  return balance + positions.reduce((value, position) => value + collateral(position) + (position.unrealizedPnl ?? 0), 0)
}

/** The candles each symbol needs. An open position needs prices even after its strategy stops. */
export function requiredMarkets(state: PaperAccount) {
  const markets = new Map<string, Set<Timeframe>>()
  for (const active of state.activeStrategies) {
    if (active.status !== 'RUNNING' || state.pendingHalt) continue
    const symbol = active.strategy.instruments[0]?.symbol
    if (!symbol) continue
    const frames = markets.get(symbol) ?? new Set<Timeframe>()
    strategyTimeframes(active.strategy).forEach(frame => frames.add(frame))
    markets.set(symbol, frames)
  }
  for (const position of state.positions) {
    if (!markets.has(position.symbol)) markets.set(position.symbol, new Set())
  }
  return markets
}

/** Starts a strategy. One the engine cannot run is kept, stopped. */
export function startStrategy(state: PaperAccount, strategy: StrategyDSL, id: string, savedId?: string): Partial<PaperAccount> {
  return {
    activeStrategies: [...state.activeStrategies, {
      id,
      savedId,
      name: strategy.name,
      strategy,
      status: paperStrategyError(strategy) ? 'STOPPED' : 'RUNNING',
      pnl: 0,
      startedAt: Date.now(),
      hasTriggeredEntry: false,
      accountRisk: markAccountRisk(undefined, strategy.riskParameters, equityOf(state.balance, state.positions), Date.now()),
    }],
  }
}

export function haltTrading(state: PaperAccount): Partial<PaperAccount> {
  return {
    pendingHalt: state.positions.length > 0,
    haltRequestedAt: state.positions.length > 0 ? Date.now() : null,
    activeStrategies: state.activeStrategies.map(active => ({ ...active, status: 'STOPPED' })),
  }
}

/** Fills a manual order. Returns the same object when nothing changes. */
export function fillManualTrade(state: PaperAccount, type: Trade['type'], symbol: string, qty: number, price: number): PaperAccount | Partial<PaperAccount> {
  if (!Number.isFinite(qty) || !Number.isFinite(price) || qty <= 0 || price <= 0) return state
  if (state.pendingHalt) return state
  const previous = state.positions.find(position => position.symbol === symbol && !position.strategyId)
  let positions = state.positions.filter(position => position !== previous)
  let balance = state.balance
  const side = type === 'BUY' ? 'LONG' : 'SHORT'
  const closing = previous && (previous.side ?? 'LONG') !== side
  const filled = closing ? Math.min(qty, previous.qty) : Math.min(qty, balance / price)
  if (filled <= 0) return state
  if (closing) {
    const margin = collateral(previous) * filled / previous.qty
    const pnl = (price - previous.avgPrice) * filled * (previous.side === 'SHORT' ? -1 : 1)
    balance += Math.max(0, margin + pnl)
    const remaining = previous.qty - filled
    if (remaining > 1e-10) positions.push(markPosition({ ...previous, qty: remaining, margin: collateral(previous) - margin }, price))
  } else {
    const cost = filled * price
    const newQty = filled + (previous?.qty ?? 0)
    const margin = cost + (previous ? collateral(previous) : 0)
    balance = Math.max(0, balance - cost)
    positions = [...positions, markPosition({ symbol, side, qty: newQty, avgPrice: margin / newQty, margin, currentPrice: price }, price)]
  }
  const trade: Trade = { id: crypto.randomUUID(), type, symbol, qty: filled, price, time: new Date().toISOString() }
  return { balance, positions, trades: [trade, ...state.trades].slice(0, maxTrades) }
}

/** Moves the account to a new market trade. Returns the same object when the trade is old or already applied. */
export function applyMarketTrade(state: PaperAccount, symbol: string, trade: MarketTrade, candles: CandleSeries): PaperAccount | Partial<PaperAccount> {
  if (!isFreshTrade(trade, Date.now())) return state
  const previousTrade = state.lastMarketTrades[symbol]
  if (previousTrade && (trade.timestamp < previousTrade.timestamp || trade.id <= previousTrade.id)) return state
  const cachedCandles = state.candleSnapshots[symbol] ?? {}
  const snapshot: CandleSeries = {}
  for (const timeframe of Object.keys({ ...cachedCandles, ...candles }) as Timeframe[]) {
    const received = candles[timeframe]
    const cached = cachedCandles[timeframe]
    if (received && hasCurrentCandles(received, timeframe, trade.timestamp)) {
      snapshot[timeframe] = received
    } else if (cached?.at(-1)?.timestamp === latestCloseTime(timeframe, trade.timestamp) - intervalMs[timeframe]) {
      snapshot[timeframe] = cached
    }
  }
  let balance = state.balance
  let positions = state.positions.map(position => position.symbol === symbol ? markPosition(position, trade.price) : position)
  const trades = [...state.trades]
  function fill(position: Position, closing: boolean, qty = position.qty, fee = 0) {
    const buy = (position.side !== 'SHORT') !== closing
    trades.unshift({
      id: crypto.randomUUID(), symbol, type: buy ? 'BUY' : 'SELL', qty,
      price: trade.price, time: new Date(trade.timestamp).toISOString(),
      marketTradeId: trade.id, strategyId: position.strategyId, ...(fee ? { fee } : {}),
    })
  }

  if (state.pendingHalt) {
    for (const position of positions.filter(p => p.symbol === symbol && trade.timestamp > Math.max(p.openedAt ?? 0, state.haltRequestedAt ?? 0))) {
      const fee = roundTripFee(position, position.qty, trade.price)
      balance = Math.max(0, balance + collateral(position) + (position.unrealizedPnl ?? 0) - fee)
      positions = positions.filter(p => p !== position)
      fill(position, true, position.qty, fee)
    }
  }

  const activeStrategies = state.activeStrategies.map(active => {
    const strategy = active.strategy
    if (strategy.instruments[0]?.symbol !== symbol) return active
    let position = positions.find(p => p.strategyId === active.id)
    if (active.status !== 'RUNNING' || state.pendingHalt) return { ...active, hasTriggeredEntry: !!position }
    if (trade.timestamp <= Math.max(active.startedAt ?? 0, active.lastFillAt ?? 0)) return active

    const base = strategy.timeframe ?? '15m'
    const data = strategyTimeframes(strategy).every(frame => snapshot[frame]) ? snapshot[base] : undefined
    const lastIndex = (data?.length ?? 0) - 1
    const signalAt = data ? data[lastIndex].timestamp + intervalMs[base] : 0
    const newSignal = signalAt > (active.lastSignalBar ?? 0)
    const primary: Direction = strategy.action.type === 'SELL' ? -1 : 1
    const direction: Direction = position?.side === 'SHORT' ? -1 : 1
    const exitRules = direction === primary ? strategy.exitConditions : strategy.oppositeSide?.exitConditions
    const hasTimedExit = position && exitRules?.some(conditionUsesElapsedTime)
    const evaluate = newSignal || hasTimedExit ? createStrategyEvaluator(strategy, data ?? [], snapshot) : undefined
    const timing = { enteredAt: position?.openedAt, lastTradeAt: active.lastFillAt }
    const risk = strategy.riskParameters
    const leverage = strategy.action.leverage ?? risk.leverage ?? 1
    const accountRisk = markAccountRisk(active.accountRisk, risk, equityOf(balance, positions), trade.timestamp)
    const updated: ActiveStrategy = { ...active, accountRisk, lastSignalBar: newSignal ? signalAt : active.lastSignalBar }
    let realized = active.realizedPnl ?? 0

    function reducePosition(quantity: number, protection?: PositionProtection) {
      if (!position || quantity <= 0) return
      const current = position
      const qty = Math.min(current.qty, quantity)
      const fraction = qty / current.qty
      const margin = collateral(current) * fraction
      const fee = roundTripFee(current, qty, trade.price)
      const pnl = (current.unrealizedPnl ?? 0) * fraction - fee
      const tradePnl = (current.realizedPnl ?? 0) + pnl
      const initialQty = current.initialQty ?? current.qty
      fill(current, true, qty, fee)
      balance = Math.max(0, balance + margin + pnl)
      realized += pnl
      updated.lastFillAt = trade.timestamp
      updated.realizedPnl = realized
      const remaining = current.qty - qty
      if (remaining > initialQty * 1e-12) {
        position = markPosition({ ...current, initialQty, realizedPnl: tradePnl, qty: remaining,
          margin: collateral(current) - margin, protection }, trade.price)
        const partial = position
        positions = positions.map(p => p === current ? partial : p)
      } else {
        position = undefined
        positions = positions.filter(p => p !== current)
        accountRisk.consecutiveLosses = tradePnl < 0 ? accountRisk.consecutiveLosses + 1 : 0
      }
    }

    let signal: Direction | undefined
    if (position) {
      const heldRisk = position.risk ?? risk
      const signalExit = evaluate?.exitOnTrade(lastIndex, timing, {
        timestamp: trade.timestamp,
        previousTimestamp: previousTrade?.timestamp,
        includeCandleOnly: newSignal && signalAt > (position.openedAt ?? 0),
      }, direction)
      if (strategy.oppositeSide && newSignal && signalAt > (position.openedAt ?? 0)) signal = evaluate?.signal(lastIndex, timing)
      const reverse = signal === -direction
      const targets = profitTargets(risk)
      let protection = position.protection ?? {
        bestPrice: position.bestPrice ?? position.avgPrice, nextTarget: 0, breakEven: false, trailingPct: heldRisk.trailingStopPercentage,
      }
      const stop = adverseExit(protection, heldRisk, position.avgPrice, direction, leverage, trade.price)
      if (stop || accountRisk.dailyHalt || accountRisk.portfolioHalt) reducePosition(position.qty)
      while (position && targets[protection.nextTarget]) {
        const target = targets[protection.nextTarget]
        const level = priceAtGain(position.avgPrice, direction, target.targetPercentage)
        if ((trade.price - level) * direction < -1e-10) break
        protection = advanceProtection(protection, heldRisk, position.avgPrice, direction, trade.price, target)
        reducePosition((position.initialQty ?? position.qty) * target.allocationPercentage / 100, protection)
      }
      if (position) {
        const takeProfit = !targets.length && heldRisk.takeProfitPercentage &&
          (trade.price - priceAtGain(position.avgPrice, direction, heldRisk.takeProfitPercentage)) * direction >= -1e-10
        if (takeProfit || signalExit || reverse) reducePosition(position.qty)
      }
      if (position) position.protection = advanceProtection(protection, heldRisk, position.avgPrice, direction, trade.price)
      updated.pnl = realized + (position?.unrealizedPnl ?? 0)
      updated.hasTriggeredEntry = !!position
      // A signal for the other side opens the reverse position on the same trade that closed this one.
      if (position || !reverse) return updated
    } else {
      signal = evaluate?.signal(lastIndex, timing)
    }

    if (!signal || !evaluate || !riskAllowsEntry(accountRisk, risk)) return updated
    const entryRisk = resolveRisk(risk, { atr: evaluate.riskAtr(lastIndex), price: trade.price, direction: signal, leverage })
    if (!entryRisk) return updated
    const size = paperPositionSize({ ...strategy, riskParameters: entryRisk }, balance, equityOf(balance, positions), trade.price)
    if (!size) return updated
    const opened: Position = {
      ...size, symbol, avgPrice: trade.price, currentPrice: trade.price,
      side: signal === -1 ? 'SHORT' : 'LONG',
      strategyId: active.id, openedAt: trade.timestamp, bestPrice: trade.price, unrealizedPnl: 0,
      initialQty: size.qty, risk: entryRisk,
      protection: { bestPrice: trade.price, nextTarget: 0, breakEven: false, trailingPct: entryRisk.trailingStopPercentage },
    }
    balance = Math.max(0, balance - size.margin)
    positions.push(opened)
    fill(opened, false)
    return { ...updated, lastFillAt: trade.timestamp, hasTriggeredEntry: true }
  })

  const equity = equityOf(balance, positions)
  return {
    balance,
    positions,
    trades: trades.slice(0, maxTrades),
    activeStrategies,
    pendingHalt: state.pendingHalt && positions.length > 0,
    currentPrices: { ...state.currentPrices, [symbol]: trade.price },
    lastMarketTrades: { ...state.lastMarketTrades, [symbol]: trade },
    candleSnapshots: { ...state.candleSnapshots, [symbol]: snapshot },
    haltRequestedAt: positions.length ? state.haltRequestedAt : null,
    equityHistory: [...state.equityHistory.slice(-59), {
      time: new Date(trade.timestamp).toISOString(),
      value: Number(equity.toFixed(2)),
    }],
  }
}
