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
  // The catalogue includes coins below the first 250.
  const pending = Promise.all([1, 2, 3].map(page =>
    readPublicJson(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=${page}`).then(jsonRows, () => []))).then(pages => pages.flat())
  snapshot = { until: now + 120_000, rows: pending }
  const rows = await pending
  if (snapshot.rows === pending) snapshot = { until: now + (rows.length ? 120_000 : 15_000), rows }
  return rows
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** Finds one coin's row. A ticker shared by two coins is matched by name, and an unclear or old match is dropped. */
function findProfile(rows: ReturnType<typeof jsonRows>, symbol: string) {
  const name = normalizedName(catalog.get(symbol)!)
  const matches = rows.filter(row => exactIds[symbol]
    ? row.id === exactIds[symbol]
    : row.symbol === symbol.split('/')[0].toLowerCase() && typeof row.name === 'string' && normalizedName(row.name) === name)
  const [row] = matches
  const updated = typeof row?.last_updated === 'string' ? Date.parse(row.last_updated) : NaN
  return matches.length === 1 && Math.abs(Date.now() - updated) <= 900_000 ? row : undefined
}

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const query = new URL(request.url).searchParams
  if (!query.has('symbol')) {
    const rows = await getProfiles()
    const profiles = Object.fromEntries([...catalog.keys()].flatMap(symbol => {
      const row = findProfile(rows, symbol)
      return row ? [[symbol, { marketCap: positive(row.market_cap), rank: positive(row.market_cap_rank) }]] : []
    }))
    return NextResponse.json({ profiles, source: 'coingecko' }, { headers: { 'Cache-Control': 'no-store' }, status: rows.length ? 200 : 503 })
  }
  const symbol = normalizeMarketSymbol(query.get('symbol') ?? '')
  if (!symbol || !catalog.has(symbol)) return NextResponse.json({ error: 'Unknown market.' }, { status: 404 })
  const row = findProfile(await getProfiles(), symbol)
  if (!row) {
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
