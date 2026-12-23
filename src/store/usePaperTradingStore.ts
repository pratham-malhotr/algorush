import { toast } from 'sonner'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { conditionUsesElapsedTime, createStrategyEvaluator, strategyLookbackByTimeframe, type CandleSeries } from '@/lib/backtester/engine'
import { advanceProtection, adverseExit, markAccountRisk, priceAtGain, profitTargets, riskAllowsEntry, type AccountRiskState, type PositionProtection } from '@/lib/backtester/execution'
import { hasCurrentCandles, intervalMs, isFreshTrade, latestCloseTime, strategyTimeframes, type MarketTrade } from '@/lib/paper/market'
import { paperPositionSize, paperStrategyError } from '@/lib/paper/strategy'
import { readPaperMarket } from '@/lib/paper/feed'
import { saveToAccount, type AccountStrategy } from '@/lib/account/savedStrategies'
import type { StrategyDSL, Timeframe } from '@/lib/types/strategy'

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

interface PaperTradingState {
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
  deployStrategy: (strategy: StrategyDSL, options?: { validate?: boolean }) => void
  executeTrade: (type: Trade['type'], symbol: string, qty: number, price: number) => void
  updateMarketPrices: (quotes: Record<string, number>) => void
  markStrategyTriggered: (id: string, triggered: boolean) => void
  applyMarketUpdate: (symbol: string, trade: MarketTrade, candles: CandleSeries) => void
  haltAllTrading: () => void
  restoreStrategies: (saved: AccountStrategy[]) => void
}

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

function equityOf(balance: number, positions: Position[]) {
  return balance + positions.reduce((value, position) => value + collateral(position) + (position.unrealizedPnl ?? 0), 0)
}

const guestAccount = 'algotext-paper-trading'
const pollingSymbols = new Set<string>()
let legacyFeed = false

export const usePaperTradingStore = create<PaperTradingState>()(
  persist((set, get) => ({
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

    // Older callers schedule the refresh. The simulator reads its own timestamped market data.
    updateMarketPrices: () => {
      legacyFeed = true
      const state = get()
      const markets = new Map<string, Map<Timeframe, number>>()
      for (const active of state.activeStrategies) {
        if (active.status !== 'RUNNING' || paperStrategyError(active.strategy)) continue
        const symbol = active.strategy.instruments[0].symbol
        const frames = markets.get(symbol) ?? new Map<Timeframe, number>()
        for (const [frame, warmup] of strategyLookbackByTimeframe(active.strategy)) {
          frames.set(frame, Math.max(warmup, frames.get(frame) ?? 0))
        }
        markets.set(symbol, frames)
      }
      for (const position of state.positions) {
        if (position.symbol.includes('/') && !markets.has(position.symbol)) markets.set(position.symbol, new Map())
      }
      for (const [symbol, frames] of markets) {
        if (pollingSymbols.has(symbol)) continue
        pollingSymbols.add(symbol)
        void readPaperMarket(symbol, frames, state.candleSnapshots[symbol] ?? {}, state.lastMarketTrades[symbol])
          .then(update => { if (update) get().applyMarketUpdate(symbol, update.trade, update.candles) })
          .catch(() => undefined)
          .finally(() => pollingSymbols.delete(symbol))
      }
    },

    markStrategyTriggered: (id) => set(state => ({
      activeStrategies: state.activeStrategies.map(active => active.id === id
        ? { ...active, hasTriggeredEntry: state.positions.some(position => position.strategyId === id) }
        : active),
    })),

    deployStrategy: (strategy, options) => {
      const error = paperStrategyError(strategy)
      if (error && options?.validate) throw new Error(error)
      const id = crypto.randomUUID()
      const definition = JSON.stringify(strategy)
      const savedId = get().activeStrategies.find(active => active.savedId && JSON.stringify(active.strategy) === definition)?.savedId
      set(state => ({
        activeStrategies: [...state.activeStrategies, {
          id,
          savedId,
          name: strategy.name,
          strategy,
          status: error ? 'STOPPED' : 'RUNNING',
          pnl: 0,
          startedAt: Date.now(),
          hasTriggeredEntry: false,
          accountRisk: markAccountRisk(undefined, strategy.riskParameters, equityOf(state.balance, state.positions), Date.now()),
        }],
      }))
      if (savedId) return
      saveToAccount(strategy)
        .then(saved => {
          if (saved) set(state => ({ activeStrategies: state.activeStrategies.map(active => active.id === id ? { ...active, savedId: saved } : active) }))
        })
        .catch(() => toast.error('The strategy is running here but could not be saved to your account.'))
    },

    // Strategies from other devices arrive stopped. Nothing starts trading without a click.
    restoreStrategies: saved => set(state => {
      const known = new Set(state.activeStrategies.map(active => active.savedId))
      return {
        activeStrategies: [...state.activeStrategies, ...saved.filter(({ id }) => !known.has(id)).map(({ id, name, definition }) => ({
          id, savedId: id, name, strategy: definition, status: 'STOPPED' as const, pnl: 0,
        }))],
      }
    }),

    // Existing manual Market and Arbitrage callers keep their own position.
    executeTrade: (type, symbol, qty, price) => {
      if (!Number.isFinite(qty) || !Number.isFinite(price) || qty <= 0 || price <= 0) return
      set(state => {
        if (legacyFeed && (state.activeStrategies.some(active => active.status === 'RUNNING' && active.strategy.instruments[0]?.symbol === symbol) ||
          state.positions.some(position => position.symbol === symbol && position.strategyId))) return state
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
        return { balance, positions, trades: [trade, ...state.trades] }
      })
    },

    applyMarketUpdate: (symbol, trade, candles) => {
      if (!isFreshTrade(trade, Date.now())) return
      set(state => {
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
        function fill(position: Position, closing: boolean, qty = position.qty) {
          const buy = (position.side !== 'SHORT') !== closing
          trades.unshift({
            id: crypto.randomUUID(), symbol, type: buy ? 'BUY' : 'SELL', qty,
            price: trade.price, time: new Date(trade.timestamp).toISOString(),
            marketTradeId: trade.id, strategyId: position.strategyId,
          })
        }

        if (state.pendingHalt) {
          for (const position of positions.filter(p => p.symbol === symbol && trade.timestamp > Math.max(p.openedAt ?? 0, state.haltRequestedAt ?? 0))) {
            balance += collateral(position) + (position.unrealizedPnl ?? 0)
            positions = positions.filter(p => p !== position)
            fill(position, true)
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
          const hasTimedExit = position && strategy.exitConditions?.some(conditionUsesElapsedTime)
          const evaluate = newSignal || hasTimedExit ? createStrategyEvaluator(strategy, data ?? [], snapshot) : undefined
          const timing = { enteredAt: position?.openedAt, lastTradeAt: active.lastFillAt }
          const risk = strategy.riskParameters
          const leverage = strategy.action.leverage ?? risk.leverage ?? 1
          const accountRisk = markAccountRisk(active.accountRisk, risk, equityOf(balance, positions), trade.timestamp)
          const updated = { ...active, accountRisk, lastSignalBar: newSignal ? signalAt : active.lastSignalBar }
          let realized = active.realizedPnl ?? 0

          function reducePosition(quantity: number, protection?: PositionProtection) {
            if (!position || quantity <= 0) return
            const current = position
            const qty = Math.min(current.qty, quantity)
            const fraction = qty / current.qty
            const margin = collateral(current) * fraction
            const pnl = (current.unrealizedPnl ?? 0) * fraction
            const tradePnl = (current.realizedPnl ?? 0) + pnl
            const initialQty = current.initialQty ?? current.qty
            fill(current, true, qty)
            balance += margin + pnl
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

          if (position) {
            const signalExit = evaluate?.exitOnTrade(lastIndex, timing, {
              timestamp: trade.timestamp,
              previousTimestamp: previousTrade?.timestamp,
              includeCandleOnly: newSignal && signalAt > (position.openedAt ?? 0),
            })
            const direction = position.side === 'SHORT' ? -1 : 1
            const targets = profitTargets(risk)
            let protection = position.protection ?? {
              bestPrice: position.bestPrice ?? position.avgPrice, nextTarget: 0, breakEven: false, trailingPct: risk.trailingStopPercentage,
            }
            const stop = adverseExit(protection, risk, position.avgPrice, direction, leverage, trade.price)
            if (stop || accountRisk.dailyHalt || accountRisk.portfolioHalt) reducePosition(position.qty)
            while (position && targets[protection.nextTarget]) {
              const target = targets[protection.nextTarget]
              const level = priceAtGain(position.avgPrice, direction, target.targetPercentage)
              if ((trade.price - level) * direction < -1e-10) break
              protection = advanceProtection(protection, risk, position.avgPrice, direction, trade.price, target)
              reducePosition((position.initialQty ?? position.qty) * target.allocationPercentage / 100, protection)
            }
            if (position) {
              const takeProfit = !targets.length && risk.takeProfitPercentage &&
                (trade.price - priceAtGain(position.avgPrice, direction, risk.takeProfitPercentage)) * direction >= -1e-10
              if (takeProfit || signalExit) reducePosition(position.qty)
            }
            if (position) position.protection = advanceProtection(protection, risk, position.avgPrice, direction, trade.price)
            return { ...updated, pnl: realized + (position?.unrealizedPnl ?? 0), hasTriggeredEntry: !!position }
          }

          if (!riskAllowsEntry(accountRisk, risk) || !evaluate?.entry(lastIndex, timing)) return updated
          const size = paperPositionSize(strategy, balance, equityOf(balance, positions), trade.price)
          if (!size) return updated
          const opened: Position = {
            ...size, symbol, avgPrice: trade.price, currentPrice: trade.price,
            side: strategy.action.type === 'SELL' ? 'SHORT' : 'LONG',
            strategyId: active.id, openedAt: trade.timestamp, bestPrice: trade.price, unrealizedPnl: 0,
            initialQty: size.qty,
            protection: { bestPrice: trade.price, nextTarget: 0, breakEven: false, trailingPct: risk.trailingStopPercentage },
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
          trades,
          activeStrategies,
          pendingHalt: state.pendingHalt && positions.length > 0,
          currentPrices: { ...state.currentPrices, [symbol]: trade.price },
          lastMarketTrades: { ...state.lastMarketTrades, [symbol]: trade },
          candleSnapshots: { ...state.candleSnapshots, [symbol]: snapshot },
          haltRequestedAt: positions.length ? state.haltRequestedAt : null,
          equityHistory: [...state.equityHistory.slice(-59), {
            time: new Date(trade.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            value: Number(equity.toFixed(2)),
          }],
        }
      })
    },

    haltAllTrading: () => set(state => ({
      pendingHalt: state.positions.length > 0,
      haltRequestedAt: state.positions.length > 0 ? Date.now() : null,
      activeStrategies: state.activeStrategies.map(active => ({ ...active, status: 'STOPPED' })),
    })),
  }), {
    name: guestAccount,
    partialize: ({ balance, positions, trades, equityHistory, activeStrategies, pendingHalt, haltRequestedAt }) => ({
      balance, positions, trades, equityHistory, activeStrategies, pendingHalt, haltRequestedAt,
    }),
    merge: (persisted, current) => {
      const saved = (persisted ?? {}) as Partial<PaperTradingState>
      return {
        ...current,
        ...saved,
        currentPrices: {},
        candleSnapshots: {},
        activeStrategies: (saved.activeStrategies ?? []).map(active =>
          active.startedAt === undefined ? { ...active, status: 'STOPPED', hasTriggeredEntry: false } : active),
      }
    },
  }),
)

/** Gives each signed-in user a separate paper account in this browser. A first sign-in takes over the guest's. */
export function switchPaperAccount(userId: string | null) {
  const { persist, getInitialState } = usePaperTradingStore
  if (!persist) { // This browser blocks storage, so the paper account lives in memory only.
    usePaperTradingStore.setState(getInitialState())
    return
  }
  const name = userId ? `${guestAccount}:${userId}` : guestAccount
  const { name: current, partialize } = persist.getOptions()
  if (current === name) return
  if (!localStorage.getItem(name)) {
    const guest = userId && current === guestAccount ? localStorage.getItem(guestAccount) : null
    localStorage.setItem(name, guest ?? JSON.stringify({ state: partialize!(getInitialState()), version: 0 }))
    if (guest) localStorage.removeItem(guestAccount)
  }
  persist.setOptions({ name })
  void persist.rehydrate()
}
