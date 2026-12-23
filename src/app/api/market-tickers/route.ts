import { NextResponse } from 'next/server'
import { ALL_ASSETS } from '@/lib/constants/assets'
import { normalizeMarketSymbol } from '@/lib/prices/marketQuote'
import { getSpotQuotes } from '@/lib/prices/spotQuotes'
import { limited, limits } from '@/lib/server/rateLimit'

const catalog = [...new Set(ALL_ASSETS.map(asset => asset.symbol))]
const headers = { 'Cache-Control': 'no-store' }

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const raw = new URL(request.url).searchParams.get('symbol')
  if (raw !== null) {
    const symbol = normalizeMarketSymbol(raw)
    if (!symbol) return NextResponse.json({ success: false, error: 'Invalid spot pair.' }, { status: 400, headers })
    const quotes = await getSpotQuotes([symbol])
    const ticker = quotes[symbol]
    return ticker
      ? NextResponse.json({ success: true, ticker }, { headers })
      : NextResponse.json({ success: false, error: 'Spot quote unavailable.', symbol }, { status: 503, headers })
  }

  const tickers = await getSpotQuotes(catalog)
  return NextResponse.json({
    success: Object.keys(tickers).length > 0,
    count: Object.keys(tickers).length,
    tickers,
    unavailable: catalog.filter(symbol => !tickers[symbol]),
  }, { headers, status: Object.keys(tickers).length > 0 ? 200 : 503 })
}
