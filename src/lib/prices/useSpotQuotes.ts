'use client'

import { useQuery } from '@tanstack/react-query'
import { isFreshQuote, type MarketQuote } from './marketQuote'

async function readQuotes(symbol: string | undefined, signal: AbortSignal) {
  const query = symbol ? `?symbol=${encodeURIComponent(symbol)}` : ''
  const response = await fetch('/api/market-tickers' + query, {
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  })
  if (!response.ok) throw new Error('Spot quotes are unavailable')
  return response.json() as Promise<{ ticker?: MarketQuote; tickers?: Record<string, MarketQuote> }>
}

export function useSpotQuotes(symbol?: string, enabled = true) {
  const query = useQuery({
    queryKey: ['spot-quotes', symbol],
    queryFn: ({ signal }) => readQuotes(symbol, signal),
    enabled,
    staleTime: 3_000,
    refetchInterval: 5_000,
    retry: false,
  })
  // Using fetch status also rechecks quote age on each poll, even for unchanged payloads.
  const canDisplay = !query.isError && query.fetchStatus !== 'paused'
  const ticker = canDisplay ? query.data?.ticker : undefined
  const tickers = canDisplay ? query.data?.tickers : undefined
  return {
    ticker: ticker && isFreshQuote(ticker) ? ticker : undefined,
    tickers: tickers ? Object.fromEntries(Object.entries(tickers).filter(([, quote]) => isFreshQuote(quote))) : undefined,
    isPending: query.isPending,
  }
}
