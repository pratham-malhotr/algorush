import { useQuery } from '@tanstack/react-query'
import type { OrderBookLevel, SpatialArbitrageOpportunity } from '@/lib/arbitrage/radarEngine'

/** Current order books for both sides of an opportunity. Nothing is returned when either book is missing. */
export function useOrderBooks(arb: SpatialArbitrageOpportunity | null, enabled: boolean) {
  const { data, isFetching, isError } = useQuery({
    queryKey: ['order-books', arb?.symbol, arb?.buyExchange, arb?.sellExchange],
    enabled: enabled && !!arb,
    refetchInterval: 5_000,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }): Promise<{ asks: OrderBookLevel[]; bids: OrderBookLevel[] } | null> => {
      const query = new URLSearchParams({ symbol: arb!.symbol, buyExchange: arb!.buyExchange, sellExchange: arb!.sellExchange })
      const response = await fetch('/api/arbitrage/depth?' + query, { cache: 'no-store', signal })
      if (!response.ok) throw new Error('Order books are unavailable')
      const { buyVenue, sellVenue } = await response.json()
      return buyVenue?.asks?.length && sellVenue?.bids?.length ? { asks: buyVenue.asks, bids: sellVenue.bids } : null
    },
  })
  return { depth: isError ? undefined : data ?? undefined, isLoading: isFetching && !data }
}
