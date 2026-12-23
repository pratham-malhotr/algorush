import { NextResponse } from 'next/server'
import { getBinanceStrategyCandles, getLatestSpotTrade, isSpotSymbol } from '@/lib/prices/binanceSpot'
import { TimeframeSchema } from '@/lib/types/strategy'
import { limited, limits } from '@/lib/server/rateLimit'

const noStore = { 'Cache-Control': 'no-store' }

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const params = new URL(request.url).searchParams
  const symbol = params.get('symbol') ?? ''
  const interval = params.get('interval')
  const timeframe = interval === null ? undefined : TimeframeSchema.safeParse(interval)
  const limit = Number(params.get('limit') ?? 600)
  if (!isSpotSymbol(symbol) || (timeframe && !timeframe.success) ||
      !Number.isInteger(limit) || limit < 2 || limit > 1600) {
    return NextResponse.json({ error: 'Expected a crypto pair, a supported interval and 2–1600 candles.' }, { status: 400 })
  }

  try {
    const data = timeframe?.success
      ? { candles: await getBinanceStrategyCandles(symbol, timeframe.data, limit) }
      : { trade: await getLatestSpotTrade(symbol) }
    return NextResponse.json({ ...data, source: 'binance_spot' }, { headers: noStore })
  } catch {
    return NextResponse.json({ error: 'Fresh Binance Spot data is unavailable for this pair.' }, { status: 503, headers: noStore })
  }
}
