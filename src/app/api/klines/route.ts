import { NextResponse } from 'next/server'
import { TimeframeSchema } from '@/lib/types/strategy'
import { normalizeMarketSymbol, spotVenues, type SpotVenue } from '@/lib/prices/marketQuote'
import { getSpotQuotes } from '@/lib/prices/spotQuotes'
import { getSpotCandles } from '@/lib/prices/spotCandles'
import { getClosedSpotCandles } from '@/lib/prices/binanceSpot'
import { latestCloseTime } from '@/lib/paper/market'
import { limited, limits } from '@/lib/server/rateLimit'

const headers = { 'Cache-Control': 'no-store' }

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const query = new URL(request.url).searchParams
  const symbol = normalizeMarketSymbol(query.get('symbol') ?? 'BTC/USDT')
  const interval = TimeframeSchema.safeParse(query.get('interval') ?? query.get('timeframe') ?? '15m')
  const limit = Number(query.get('limit') ?? 500)
  const venue = query.get('source')
  const before = query.has('before') ? Number(query.get('before')) : undefined
  if (!symbol || !interval.success || !Number.isInteger(limit) || limit < 2 || limit > 1000 ||
      (venue !== null && !Object.hasOwn(spotVenues, venue))) {
    return NextResponse.json({ error: 'Invalid spot market, interval, source or candle count.' }, { status: 400, headers })
  }
  if (before !== undefined && (venue !== 'binance_spot' || !Number.isSafeInteger(before) || before <= 0 ||
      before > Date.now() || latestCloseTime(interval.data, before) !== before)) {
    return NextResponse.json({ error: 'Invalid Binance Spot candle boundary.' }, { status: 400, headers })
  }

  try {
    const source = venue as SpotVenue | null ?? (await getSpotQuotes([symbol]))[symbol]?.source
    if (source) {
      const candles = before === undefined
        ? await getSpotCandles(symbol, interval.data, limit, source)
        : await getClosedSpotCandles(symbol, interval.data, limit, before)
      if (before !== undefined || candles.length >= 2) return NextResponse.json({ symbol, interval: interval.data, source, candles }, { headers })
    }
  } catch {
    // Upstream gaps and unavailable venues stay unavailable.
  }
  return NextResponse.json({ error: 'Current spot candles are unavailable for this market.' }, { status: 503, headers })
}
