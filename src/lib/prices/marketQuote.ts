export const spotVenues = {
  binance_spot: 'Binance',
  lbank_spot: 'LBank',
  kucoin_spot: 'KuCoin',
  gate_spot: 'Gate.io',
  okx_spot: 'OKX',
  bybit_spot: 'Bybit',
} as const

export type SpotVenue = keyof typeof spotVenues

export interface MarketQuote {
  symbol: string
  price: number
  change24h: number
  high24h: number
  low24h: number
  volume24h: number
  quoteVolume: number
  source: SpotVenue
  asOf: number
}

export const MARKET_QUOTE_MAX_AGE = 30_000

export function normalizeMarketSymbol(input: string): string | undefined {
  const symbol = input.trim().toUpperCase().replace(/[-_]/g, '/')
  if (/^[A-Z0-9]{1,15}\/[A-Z0-9]{2,8}$/.test(symbol)) return symbol
  const pair = symbol.match(/^([A-Z0-9]{1,15}?)(FDUSD|USDT|USDC|BUSD|USD|BTC|ETH|EUR)$/)
  if (pair) return `${pair[1]}/${pair[2]}`
}

export function isFreshQuote(quote: MarketQuote, now = Date.now()): boolean {
  return quote.price > 0 && Number.isFinite(quote.price) && Number.isSafeInteger(quote.asOf) &&
    quote.asOf <= now + 3_000 && now - quote.asOf <= MARKET_QUOTE_MAX_AGE
}

export function formatMarketPrice(price?: number, symbol = 'BTC/USDT'): string {
  if (price === undefined || !Number.isFinite(price)) return '—'
  const precision = price >= 100 ? 2 : price >= 0.01 ? 4 : Math.min(15, Math.max(8, Math.ceil(-Math.log10(Math.abs(price) || 1)) + 3))
  const quote = symbol.split('/')[1] ?? 'USDT'
  const number = price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: precision })
  return /^(?:USDT|USD|USDC|FDUSD|BUSD)$/.test(quote) ? `$${number}` : `${number} ${quote}`
}

export function formatQuoteVolume(value: number, symbol = 'BTC/USDT'): string {
  const currency = symbol.split('/')[1]
  const number = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(value)
  return /^(?:USDT|USD|USDC|FDUSD|BUSD)$/.test(currency) ? `$${number}` : `${number} ${currency}`
}
