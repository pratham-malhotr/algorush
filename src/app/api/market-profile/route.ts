import { NextResponse } from 'next/server'
import { ALL_ASSETS } from '@/lib/constants/assets'
import { normalizeMarketSymbol } from '@/lib/prices/marketQuote'
import { jsonRows, readPublicJson } from '@/lib/prices/spotQuotes'
import { limited, limits } from '@/lib/server/rateLimit'

const normalizedName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '')
const catalog = new Map(ALL_ASSETS.map(asset => [asset.symbol, asset.name]))
const exactIds: Record<string, string> = { 'BTC/USDT': 'bitcoin', 'ETH/USDT': 'ethereum', 'SOL/USDT': 'solana', 'XRP/USDT': 'ripple' }
let snapshot: { until: number; rows: ReturnType<typeof jsonRows> | Promise<ReturnType<typeof jsonRows>> } | undefined

async function getProfiles() {
  const now = Date.now()
  if (snapshot && snapshot.until > now) return snapshot.rows
  const pending = readPublicJson('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250')
    .then(jsonRows)
    .catch(() => [])
  snapshot = { until: now + 120_000, rows: pending }
  const rows = await pending
  if (snapshot.rows === pending) snapshot = { until: now + (rows.length ? 120_000 : 15_000), rows }
  return rows
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const symbol = normalizeMarketSymbol(new URL(request.url).searchParams.get('symbol') ?? '')
  if (!symbol || !catalog.has(symbol)) return NextResponse.json({ error: 'Unknown market.' }, { status: 404 })
  const name = normalizedName(catalog.get(symbol)!)
  const matches = (await getProfiles()).filter(row => exactIds[symbol]
    ? row.id === exactIds[symbol]
    : row.symbol === symbol.split('/')[0].toLowerCase() && typeof row.name === 'string' && normalizedName(row.name) === name)
  const [row] = matches
  const updated = typeof row?.last_updated === 'string' ? Date.parse(row.last_updated) : NaN
  if (matches.length !== 1 || !Number.isFinite(updated) || Math.abs(Date.now() - updated) > 900_000) {
    return NextResponse.json({ error: 'Market valuation data unavailable.' }, { status: 503 })
  }
  return NextResponse.json({
    marketCap: positive(row.market_cap),
    fullyDiluted: positive(row.fully_diluted_valuation),
    circulatingSupply: positive(row.circulating_supply),
    maxSupply: positive(row.max_supply),
    ath: positive(row.ath),
    athChange: typeof row.ath_change_percentage === 'number' ? row.ath_change_percentage : undefined,
    rank: positive(row.market_cap_rank),
    source: 'coingecko',
  }, { headers: { 'Cache-Control': 'no-store' } })
}
