import { toast } from 'sonner'
import { create } from 'zustand'
import { persist, type PersistStorage } from 'zustand/middleware'
import { strategyLookbackByTimeframe, type CandleSeries } from '@/lib/backtester/engine'
import { applyMarketTrade, fillManualTrade, haltTrading, newPaperAccount, startStrategy, type PaperAccount, type Trade } from '@/lib/paper/account'
import { isFreshTrade, type MarketTrade } from '@/lib/paper/market'
import { paperStrategyError } from '@/lib/paper/strategy'
import { haltTestnetRuns } from '@/lib/exchanges/testnetRunStorage'
import { readPaperMarket } from '@/lib/paper/feed'
import { useAuthStore } from '@/store/useAuthStore'
import type { StrategyDSL, Timeframe } from '@/lib/types/strategy'

export type { ActiveStrategy, EquityDataPoint, Position, Trade } from '@/lib/paper/account'

interface PaperTradingState extends PaperAccount {
  /** The signed-in user whose account lives on the server, or null for a guest account in this browser. */
  remoteUser: string | null
  version: number
  sync: () => Promise<void>
  /** Gives the id of the running strategy, or nothing when the server refused it. */
  deployStrategy: (strategy: StrategyDSL, options?: { validate?: boolean }) => Promise<string | undefined>
  executeTrade: (type: Trade['type'], symbol: string, qty: number, price: number) => void
  updateMarketPrices: (quotes: Record<string, number>) => void
  markStrategyTriggered: (id: string, triggered: boolean) => void
  applyMarketUpdate: (symbol: string, trade: MarketTrade, candles: CandleSeries) => void
  haltAllTrading: () => void
}

type ServerAccount = Omit<PaperAccount, 'currentPrices' | 'candleSnapshots'>
type Command =
  | { action: 'deploy'; strategy: StrategyDSL }
  | { action: 'trade'; type: Trade['type']; symbol: string; qty: number; price: number }
  | { action: 'halt' }

const guestAccount = 'algotext-paper-trading'
const pollingSymbols = new Set<string>()
let legacyFeed = false
let commands: Promise<unknown> = Promise.resolve()

const clock = (time: string) => {
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? time : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export const usePaperTradingStore = create<PaperTradingState>()(
  persist((set, get) => {
    async function request(userId: string, command?: Command) {
      const response = await fetch('/api/paper', {
        cache: 'no-store', signal: AbortSignal.timeout(20_000),
        ...(command ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) } : {}),
      })
      if (response.status === 401) void useAuthStore.getState().refresh()
      const data = await response.json().catch(() => ({})) as { error?: string; created?: boolean; userId?: string; version?: number; account?: ServerAccount }
      if (!response.ok || !data.account || data.version === undefined) throw new Error(data.error ?? 'Your paper account could not be reached.')
      const { account, version } = data
      // An answer for someone who has since signed out, or one overtaken by a newer answer, is dropped.
      if (data.userId === userId && get().remoteUser === userId && version >= get().version) {
        const now = Date.now()
        set({
          ...account, version,
          equityHistory: account.equityHistory.map(point => ({ ...point, time: clock(point.time) })),
          currentPrices: Object.fromEntries(Object.entries(account.lastMarketTrades).flatMap(([symbol, trade]) => isFreshTrade(trade, now) ? [[symbol, trade.price]] : [])),
        })
      }
      return data
    }

    /** Sends commands one at a time, so a sell never arrives before the buy it closes. */
    function send(command: Command) {
      const userId = get().remoteUser
      const result = commands.then(async () => {
        if (userId && get().remoteUser === userId) return await request(userId, command)
      }).catch(error => { toast.error(error instanceof Error ? error.message : 'Your paper account could not be updated.') })
      commands = result
      return result
    }

    return {
    ...newPaperAccount(),
    remoteUser: null,
    version: 0,

    sync: async () => {
      const userId = get().remoteUser
      if (!userId) return
      const { created } = await request(userId)
      // A guest's running strategies move into a brand new account. Later sign-ins leave the guest's data alone.
      if (!created) return
      try {
        for (const strategy of guestStrategies()) {
          if (get().remoteUser !== userId) return
          await request(userId, { action: 'deploy', strategy })
        }
        localStorage.removeItem(guestAccount) // Only once the server has every strategy.
      } catch {
        toast.error('Some strategies could not be moved to your account. They are still in this browser when you sign out.')
      }
    },

    // Older callers schedule the refresh. The simulator reads its own timestamped market data.
    updateMarketPrices: () => {
      if (get().remoteUser) return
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
      // The server adds the new strategy last.
      if (get().remoteUser) return send({ action: 'deploy', strategy }).then(answer => answer?.account?.activeStrategies.at(-1)?.id)
      const id = crypto.randomUUID()
      set(state => startStrategy(state, strategy, id))
      return Promise.resolve(id)
    },

    // Existing manual Market and Arbitrage callers keep their own position.
    executeTrade: (type, symbol, qty, price) => {
      if (get().remoteUser) { void send({ action: 'trade', type, symbol, qty, price }); return }
      set(state => legacyFeed && (state.activeStrategies.some(active => active.status === 'RUNNING' && active.strategy.instruments[0]?.symbol === symbol) ||
        state.positions.some(position => position.symbol === symbol && position.strategyId)) ? state : fillManualTrade(state, type, symbol, qty, price))
    },

    applyMarketUpdate: (symbol, trade, candles) => set(state => {
      if (state.remoteUser) return state
      const next = applyMarketTrade(state, symbol, trade, candles)
      if (next === state || !next.equityHistory) return next
      return { ...next, equityHistory: next.equityHistory.map(point => ({ ...point, time: clock(point.time) })) }
    }),

    haltAllTrading: () => {
      haltTestnetRuns()
      set(haltTrading)
      void send({ action: 'halt' })
    },
  }}, {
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

function savedGuestStrategies() {
  try {
    const saved = JSON.parse(localStorage.getItem(guestAccount) ?? '{}').state as Partial<PaperAccount> | undefined
    return saved?.activeStrategies ?? []
  } catch {
    return []
  }
}

const guestStrategies = () => savedGuestStrategies().filter(active => active.status === 'RUNNING').map(active => active.strategy)

/** True when another tab saved this strategy to the guest account after this page loaded. */
export const guestHasStrategy = (id: string) => savedGuestStrategies().some(active => active.id === id)

const noStorage: PersistStorage<unknown> = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
let guestStorage: PersistStorage<unknown> | undefined

/** Shows the server's account to a signed-in user, and this browser's own account to a guest. */
export function switchPaperAccount(userId: string | null) {
  const store = usePaperTradingStore
  if (store.getState().remoteUser === userId) return
  const { persist } = store // Missing when the browser blocks storage.
  if (persist && !store.getState().remoteUser) guestStorage = persist.getOptions().storage as PersistStorage<unknown> | undefined
  // A signed-in account is never written to the browser, and must not overwrite the guest's.
  persist?.setOptions({ storage: noStorage as never })
  store.setState({ ...store.getInitialState(), ...newPaperAccount(), remoteUser: userId })
  if (userId) {
    void store.getState().sync().catch(() => undefined) // The engine keeps retrying.
  } else if (persist && guestStorage) {
    persist.setOptions({ storage: guestStorage as never })
    void persist.rehydrate()
  }
}
