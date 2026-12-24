"use client"

import { formatMarketPrice, spotVenues } from '@/lib/prices/marketQuote'
import { useSpotQuotes } from '@/lib/prices/useSpotQuotes'

const tickerSymbols = ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'ADA', 'DOGE', 'AVAX', 'LINK', 'DOT']

export function LiveTicker() {
  const { tickers } = useSpotQuotes()

  return (
    <div className="flex h-[36px] w-full overflow-hidden border-b border-bg-border bg-bg-surface">
      <div className="flex animate-marquee whitespace-nowrap hover:[animation-play-state:paused]">
        {/* Render the list twice to create a seamless infinite loop */}
        {[...tickerSymbols, ...tickerSymbols].map((symbol, index) => {
          const ticker = tickers?.[`${symbol}/USDT`]
          const isPositive = (ticker?.change24h ?? 0) >= 0

          return (
            <div key={`${symbol}-${index}`} className="flex items-center">
              <div className="flex items-center gap-2 px-6 font-mono text-[13px]">
                {/* Initial circle placeholder */}
                <div className="h-4 w-4 rounded-full bg-bg-elevated text-[8px] flex items-center justify-center font-bold text-text-tertiary">
                  {symbol[0]}
                </div>
                <span className="font-semibold text-text-primary">{symbol}</span>
                <span className="text-text-secondary transition-colors duration-500" title={ticker ? spotVenues[ticker.source] + " Spot" : "Price unavailable"}>
                  {formatMarketPrice(ticker?.price)}
                </span>
                <span className={isPositive ? "text-accent-green" : "text-accent-red"}>
                  {ticker ? `${isPositive ? "▲" : "▼"} ${Math.abs(ticker.change24h).toFixed(2)}%` : "—"}
                </span>
              </div>
              <div className="h-4 w-px bg-bg-border" />
            </div>
          )
        })}
      </div>
    </div>
  )
}
