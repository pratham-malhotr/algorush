export const exchangeConnectors = {
  binance: { name: 'Binance', testnet: true, passphrase: false },
  kucoin: { name: 'KuCoin', testnet: false, passphrase: true },
  okx: { name: 'OKX', testnet: true, passphrase: true },
  lbank: { name: 'LBank', testnet: false, passphrase: false },
  bybit: { name: 'Bybit', testnet: true, passphrase: false },
  gateio: { name: 'Gate.io', testnet: false, passphrase: false },
  bitget: { name: 'Bitget', testnet: false, passphrase: true },
  mexc: { name: 'MEXC', testnet: false, passphrase: false },
  kraken: { name: 'Kraken', testnet: false, passphrase: false },
  bingx: { name: 'BingX', testnet: false, passphrase: false },
} as const

export type ConnectableExchange = keyof typeof exchangeConnectors

export function isConnectableExchange(id: string): id is ConnectableExchange {
  return Object.hasOwn(exchangeConnectors, id)
}

export interface ExchangeCredentials {
  apiKey: string
  apiSecret: string
  passphrase?: string
  keyVersion?: '2' | '3'
  okxRegion?: 'global' | 'us-au' | 'eea'
  isTestnet: boolean
}

export interface VerifiedExchangeAccount {
  id: string
  exchangeId: ConnectableExchange
  name: string
  status: 'CONNECTED' | 'ERROR'
  isTestnet: boolean
  balanceUsdt: number
  balanceBtc: number
  connectedAt: string
  verifiedAt: string
  pingMs: number
  permissions: { canRead: boolean; canTrade: false; canFutures: false; canWithdraw: false }
}
