import { NextResponse } from 'next/server'
import { normalizeMarketSymbol } from '@/lib/prices/marketQuote'
import { getSpotQuotes } from '@/lib/prices/spotQuotes'
import { limited, limits } from '@/lib/server/rateLimit'

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const raw = new URL(request.url).searchParams.get('symbols')?.split(',') ?? []
  const symbols = raw.map(normalizeMarketSymbol)
  if (raw.length === 0 || raw.length > 20 || symbols.some(symbol => symbol === undefined)) {
    return NextResponse.json({ error: 'Provide 1–20 valid spot pairs.' }, { status: 400 })
  }
  const quotes = await getSpotQuotes(symbols.filter(symbol => symbol !== undefined))
  const prices = Object.fromEntries(raw.flatMap((symbol, i) => {
    const quote = quotes[symbols[i]!]
    return quote ? [[symbol.trim(), quote.price]] : []
  }))
  return NextResponse.json({ prices, quotes, unavailable: symbols.filter(symbol => !quotes[symbol!]) }, {
    headers: { 'Cache-Control': 'no-store' }, status: Object.keys(prices).length ? 200 : 503,
  })
}
