import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

interface CachedKlines {
  timestamp: number;
  data: any[];
}

const klinesCache = new Map<string, CachedKlines>();
const CACHE_TTL_MS = 60 * 1000; // 1 minute in-memory cache

function normalizeSymbol(symbol: string): string {
  const clean = symbol.toUpperCase().replace(/[\/\-_]/g, '');
  if (!clean.endsWith('USDT') && !clean.endsWith('USD') && !clean.endsWith('BUSD')) {
    return `${clean}USDT`;
  }
  return clean;
}

function normalizeInterval(interval: string): string {
  const i = interval.toLowerCase().trim();
  if (['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w'].includes(i)) {
    return i;
  }
  if (i === '15') return '15m';
  if (i === '5') return '5m';
  if (i === '60' || i === '1hour') return '1h';
  if (i === '240' || i === '4hour') return '4h';
  if (i === 'day' || i === 'daily') return '1d';
  return '15m';
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const rawSymbol = searchParams.get('symbol') || 'BTC/USDT';
    const rawInterval = searchParams.get('interval') || searchParams.get('timeframe') || '15m';
    const limit = Math.min(1000, Math.max(50, parseInt(searchParams.get('limit') || '500', 10)));

    const symbol = normalizeSymbol(rawSymbol);
    const interval = normalizeInterval(rawInterval);
    const cacheKey = `${symbol}_${interval}_${limit}`;

    const cached = klinesCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return NextResponse.json({
        symbol,
        interval,
        source: 'binance_cached',
        candles: cached.data
      });
    }

    // Try Binance Spot first, fallback to Binance Futures
    const endpoints = [
      `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
      `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`
    ];

    let rawData: any = null;
    let endpointUsed = '';

    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(4000),
          headers: { 'User-Agent': 'AlgoRush-QuantEngine/1.0' }
        });
        if (res.ok) {
          rawData = await res.json();
          endpointUsed = url.includes('fapi') ? 'binance_futures' : 'binance_spot';
          break;
        }
      } catch {
        // try next endpoint
      }
    }

    if (Array.isArray(rawData) && rawData.length > 0) {
      const candles = rawData.map((k: any) => {
        const timestamp = Number(k[0]);
        const d = new Date(timestamp);
        const isDailyOrHigher = ['1d', '3d', '1w'].includes(interval) || limit > 500;
        const date = isDailyOrHigher
          ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
          : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;

        return {
          date,
          timestamp,
          open: parseFloat(k[1]),
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close: parseFloat(k[4]),
          volume: parseFloat(k[5])
        };
      });

      klinesCache.set(cacheKey, { timestamp: Date.now(), data: candles });

      return NextResponse.json({
        symbol,
        interval,
        source: endpointUsed,
        candles
      });
    }

    return NextResponse.json({
      error: `Could not fetch live Binance candles for ${symbol}`,
      fallback: true
    }, { status: 404 });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'Failed to fetch klines' }, { status: 500 });
  }
}
