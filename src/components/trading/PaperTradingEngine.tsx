'use client'

import { useEffect } from 'react'
import { usePaperTradingStore } from '@/store/usePaperTradingStore'
import type { OHLCV } from '@/lib/backtester/engine'
import { isFreshTrade, latestCloseTime, strategyTimeframes, type MarketTrade } from '@/lib/paper/market'
import type { Timeframe } from '@/lib/types/strategy'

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
      const { activeStrategies, positions, pendingHalt, currentPrices, lastMarketTrades } = usePaperTradingStore.getState()
      const now = Date.now()
      const quoted = Object.entries(currentPrices)
      const fresh = quoted.filter(([symbol]) => lastMarketTrades[symbol] && isFreshTrade(lastMarketTrades[symbol], now))
      if (fresh.length !== quoted.length) usePaperTradingStore.setState({ currentPrices: Object.fromEntries(fresh) })
      const markets = new Map<string, Set<Timeframe>>()
      for (const active of activeStrategies) {
        if (active.status !== 'RUNNING' || pendingHalt) continue
        const symbol = active.strategy.instruments[0]?.symbol
        if (!symbol) continue
        const frames = markets.get(symbol) ?? new Set<Timeframe>()
        strategyTimeframes(active.strategy).forEach(tf => frames.add(tf))
        markets.set(symbol, frames)
      }
      for (const position of positions) {
        if (!markets.has(position.symbol)) markets.set(position.symbol, new Set())
      }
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

  return null
}
