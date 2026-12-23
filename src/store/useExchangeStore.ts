import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isConnectableExchange, type ExchangeCredentials, type VerifiedExchangeAccount } from '@/lib/exchanges/connectionTypes'

export type ExchangeId = 
  | 'binance' 
  | 'lbank' 
  | 'okx' 
  | 'bybit' 
  | 'gateio' 
  | 'bitget' 
  | 'kucoin' 
  | 'mexc' 
  | 'coinbase' 
  | 'kraken' 
  | 'hyperliquid' 
  | 'web3_wallet'
  | 'cryptocom'
  | 'htx'
  | 'bitfinex'
  | 'phemex'
  | 'deribit'
  | 'upbit'
  | 'bingx'
  | 'coinex'
  | 'whitebit'
  | 'bitstamp'
  | 'poloniex'
  | 'gemini'
  | 'dydx'
  | 'jupiter'
  | 'raydium'
  | 'uniswap'
  | 'pancakeswap'
  | 'apex'
  | 'backpack'
  | 'woox'
  | 'bitmart'
  | 'xt'
  | 'tapbit'
  | 'pionex'
  | 'coincall'
  | 'blofin'
  | 'paradex'
  | 'vertex'
  | 'gmx'
  | 'orderly'
  | 'synfutures'
  | 'drift'
  | 'zetamarkets'
  | 'bluefin'
  | 'aevo'
  | 'helix'
  | 'robinhood'
  | 'revolut'
  | 'bitflyer'
  | 'mercadobitcoin'
  | 'bithumb'
  | 'coinone'
  | 'bitvavo'
  | 'indodax'
  | 'wazirx'
  | 'coindcx'
  | 'coinswitch'
  | 'coinspot'
  | 'bitso'
  | 'hitbtc'
  | 'probit'
  | (string & {});

export type { ExchangeCredentials } from '@/lib/exchanges/connectionTypes'
export type ConnectedAccount = VerifiedExchangeAccount

interface ExchangeState {
  accounts: ConnectedAccount[]
  activeAccountId: string | null
  isConnectModalOpen: boolean
  selectedExchangeForModal: ExchangeId | null
  setIsConnectModalOpen: (open: boolean, exchangeId?: ExchangeId) => void
  setActiveAccount: (id: string | null) => void
  loadAccounts: () => Promise<void>
  /** Drops what this page shows and asks the server what the current user has. */
  resetAccounts: () => void
  connectExchange: (exchangeId: ExchangeId, name: string, credentials: ExchangeCredentials, keepModalOpen?: boolean) => Promise<boolean>
  disconnectExchange: (id: string) => Promise<void>
  getActiveAccount: () => ConnectedAccount | null
  testConnection: (id: string) => Promise<boolean>
}

const endpoint = '/api/exchange-connections'
let revision = 0

async function requestConnections(method: string, query = '', payload?: object) {
  try {
    const response = await fetch(endpoint + query, {
      method, cache: 'no-store', signal: AbortSignal.timeout(12_000),
      ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}),
    })
    const data: { error?: string; account?: ConnectedAccount; accounts?: ConnectedAccount[] } = await response.json()
    return { response, data }
  } catch {
    throw new Error('AlgoText could not be reached. Check your internet connection and try again.')
  }
}

export const useExchangeStore = create<ExchangeState>()(
  persist(
    (set, get) => ({
      accounts: [],
      activeAccountId: null,
      isConnectModalOpen: false,
      selectedExchangeForModal: null,
      setIsConnectModalOpen: (open, exchangeId) =>
        set({ isConnectModalOpen: open, selectedExchangeForModal: exchangeId ?? null }),
      setActiveAccount: id => set({ activeAccountId: id }),

      loadAccounts: async () => {
        const requestVersion = revision
        try {
          const { response, data } = await requestConnections('GET')
          if (response.ok && data.accounts && requestVersion === revision) {
            const accounts = data.accounts
            set(state => ({
              accounts,
              activeAccountId: accounts.some(account => account.id === state.activeAccountId) ? state.activeAccountId : accounts[0]?.id ?? null,
            }))
          }
        } catch {
          // Transient failures do not create or replace known connections.
        }
      },

      resetAccounts: () => {
        revision++ // Ignores an answer still on its way for the previous user.
        set({ accounts: [] })
        void get().loadAccounts()
      },

      connectExchange: async (exchangeId, name, credentials, keepModalOpen) => {
        if (!isConnectableExchange(exchangeId)) throw new Error('Account verification is unavailable for this exchange.')
        const { response, data } = await requestConnections('POST', '', { exchangeId, name, credentials })
        if (!response.ok || !data.account) throw new Error(data.error ?? 'Account verification failed.')
        const account = data.account
        revision++
        set(state => ({
          accounts: [...state.accounts, account], activeAccountId: account.id, isConnectModalOpen: !!keepModalOpen,
        }))
        return true
      },

      disconnectExchange: async id => {
        const { response, data } = await requestConnections('DELETE', '?id=' + encodeURIComponent(id))
        if (!response.ok) throw new Error(data.error ?? 'Could not disconnect the account.')
        revision++
        set(state => {
          const accounts = state.accounts.filter(account => account.id !== id)
          return { accounts, activeAccountId: state.activeAccountId === id ? accounts[0]?.id ?? null : state.activeAccountId }
        })
      },

      getActiveAccount: () => {
        const { accounts, activeAccountId } = get()
        return accounts.find(account => account.id === activeAccountId && account.status === 'CONNECTED') ?? null
      },

      testConnection: async id => {
        const { response, data } = await requestConnections('PATCH', '?id=' + encodeURIComponent(id))
        const account = data.account
        if (account) {
          revision++
          set(state => ({ accounts: state.accounts.map(existing => existing.id === id ? account : existing) }))
        }
        if (response.status === 404) await get().loadAccounts()
        if (!response.ok) throw new Error(data.error ?? 'Could not refresh the connection.')
        return true
      },
    }),
    {
      name: 'algotext-exchanges',
      version: 1,
      migrate: () => ({ activeAccountId: null }),
      partialize: state => ({ activeAccountId: state.activeAccountId }),
    },
  ),
)
