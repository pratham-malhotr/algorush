'use client'

import { useEffect } from 'react'
import { usePaperTradingStore } from '@/store/usePaperTradingStore'
import type { OHLCV } from '@/lib/backtester/engine'
import { openTestnetRuns } from '@/lib/exchanges/testnetRunStorage'
import { requiredMarkets } from '@/lib/paper/account'
import { isFreshTrade, latestCloseTime, type MarketTrade } from '@/lib/paper/market'
import type { Timeframe } from '@/lib/types/strategy'
import { TestnetMirror } from './TestnetMirror'

async function readMarket<T>(params: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/paper-market?${params}`, {
    cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(7_000)]),
  })
  if (!response.ok) throw new Error('Binance Spot feed is unavailable')
  return response.json()
}

export function PaperTradingEngine() {
  useEffect(() => {
    const controller = new AbortController()
    const history = new Map<string, { boundary: number; candles: OHLCV[] }>()
    let timer: ReturnType<typeof setTimeout>

    async function tick() {
      const state = usePaperTradingStore.getState()
      if (state.remoteUser) {
        // The server trades for signed-in users, whether or not this page is open. This only shows the result,
        // which a testnet run also needs while the page is in the background.
        history.clear()
        if (!document.hidden || openTestnetRuns().length) await state.sync().catch(() => undefined)
        if (!controller.signal.aborted) timer = setTimeout(tick, 3_000)
        return
      }
      const { currentPrices, lastMarketTrades } = state
      const now = Date.now()
      const quoted = Object.entries(currentPrices)
      const fresh = quoted.filter(([symbol]) => lastMarketTrades[symbol] && isFreshTrade(lastMarketTrades[symbol], now))
      if (fresh.length !== quoted.length) usePaperTradingStore.setState({ currentPrices: Object.fromEntries(fresh) })
      const markets = requiredMarkets(state)
      if (markets.size === 0) history.clear()

      await Promise.allSettled([...markets].map(async ([symbol, frames]) => {
        const candles: Partial<Record<Timeframe, OHLCV[]>> = {}
        const now = Date.now()
        await Promise.allSettled([...frames].map(async interval => {
          const key = `${symbol}:${interval}`
          const boundary = latestCloseTime(interval, now)
          const cached = history.get(key)
          if (cached?.boundary === boundary) {
            candles[interval] = cached.candles
            return
          }
          const result = await readMarket<{ candles: OHLCV[] }>(
            new URLSearchParams({ symbol, interval, limit: '1000' }), controller.signal,
          )
          if (history.size >= 100) history.clear()
          history.set(key, { boundary, candles: result.candles })
          candles[interval] = result.candles
        }))

        if (controller.signal.aborted) return
        const { trade } = await readMarket<{ trade: MarketTrade }>(new URLSearchParams({ symbol }), controller.signal)
        if (!controller.signal.aborted) usePaperTradingStore.getState().applyMarketUpdate(symbol, trade, candles)
      }))

      if (!controller.signal.aborted) timer = setTimeout(tick, 2_000)
    }

    void tick()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [])

  return <TestnetMirror />
}
