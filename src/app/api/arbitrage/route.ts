import { NextResponse } from 'next/server';
import { ALL_ASSETS, Asset } from '@/lib/constants/assets';
import { formatPricePrecision } from '@/lib/arbitrage/radarEngine';
import { limited, limits } from '@/lib/server/rateLimit'

export const dynamic = 'force-dynamic';

export interface ExchangeQuote {
  exchange: string;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  last: number;
  volumeUsdt: number;
}

export interface SpatialOpportunity {
  id: string;
  pair: string;
  symbol: string;
  name: string;
  category: string;
  rank: number;
  buyExchange: string;
  buyPrice: number;
  sellExchange: string;
  sellPrice: number;
  grossSpreadPct: number;
  buyFeeRatePct: number;
  sellFeeRatePct: number;
  networkGasFeeUsdt: number;
  maxTradeVolumeUsdt: number;
  executionTimeMs: number;
  status: 'HOT' | 'LIVE' | 'EXECUTABLE' | 'COMPRESSED';
  venueType: 'CEX_TO_CEX' | 'CEX_TO_DEX' | 'DEX_TO_DEX' | 'CEX_MAKER_TAKER';
  mevRisk: 'LOW' | 'MEDIUM' | 'HIGH';
  quotes: Record<string, { bid: number; ask: number; last: number }>;
  buyOrderBook: {
    asks: { price: number; quantity: number; totalUsdt: number }[];
    bids: { price: number; quantity: number; totalUsdt: number }[];
  };
  sellOrderBook: {
    bids: { price: number; quantity: number; totalUsdt: number }[];
    asks: { price: number; quantity: number; totalUsdt: number }[];
  };
  notes?: string;
}

export interface BasisOpportunity {
  id: string;
  pair: string;
  symbol: string;
  category: string;
  spotVenue: string;
  spotPrice: number;
  futuresVenue: string;
  futuresPrice: number;
  fundingRate8h: number; // in percentage e.g. 0.05
  annualizedApyPct: number; // e.g. 54.75%
  basisSpreadPct: number;
  estAnnualReturnUsdt: number;
  nextFundingIn: string;
  recommendedCapitalUsdt: number;
  riskLevel: 'LOW' | 'MEDIUM';
  notes?: string;
}

export interface TriangularOpportunity {
  id: string;
  exchange: string;
  category: string;
  loopPath: string;
  startCapitalUsdt: number;
  endCapitalUsdt: number;
  netProfitUsdt: number;
  netReturnPct: number;
  legs: { from: string; to: string; rate: number }[];
  timestamp: string;
  notes?: string;
}

// Regular-tier spot taker fees in percent, checked 2026-12-23. Rates vary by region and account.
// Gate.io publishes 0.1 to 0.2, so the higher figure applies.
const EXCHANGE_FEES: Record<string, number> = {
  Binance: 0.1,
  OKX: 0.1,
  Bybit: 0.1,
  KuCoin: 0.1,
  'Gate.io': 0.2,
  Kraken: 0.8
};

// Global server-side cache for high performance & resilience
let cachedPayload: any = null;
let lastCacheTimestamp = 0;
const CACHE_TTL_MS = 2500; // 2.5s real-time refresh
const MAX_STALE_MS = 15_000; // Older quotes are withheld, even when every venue is down.
let activeScan: Promise<any> | null = null;

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const now = Date.now();
  if (cachedPayload && now - lastCacheTimestamp < CACHE_TTL_MS) {
    return NextResponse.json({ ...cachedPayload, cached: true });
  }

  try {
    // Concurrent callers share one scan, so traffic does not multiply exchange requests.
    activeScan ??= scanMarkets().finally(() => { activeScan = null; });
    return NextResponse.json(await activeScan);
  } catch (error) {
    console.error('[API /api/arbitrage] Scan error:', error);
    if (cachedPayload && Date.now() - lastCacheTimestamp < MAX_STALE_MS) {
      return NextResponse.json({ ...cachedPayload, cached: true, stale: true });
    }
    return NextResponse.json({ error: 'Live exchange quotes are unavailable.' }, { status: 503 });
  }
}

async function scanMarkets() {
  const startTime = Date.now();
  const latencies: Record<string, number> = {};

  async function timedFetch(name: string, url: string, options: RequestInit = {}) {
    const t0 = performance.now();
    try {
      const res = await fetch(url, options);
      if (!res.ok) return null;
      latencies[name] = Math.max(1, Math.round(performance.now() - t0));
      return await res.json();
    } catch {
      return null;
    }
  }

    // Parallel live ingestion across top cryptocurrency exchanges
    const [
      binanceBookRes,
      binance24hRes,
      binanceFuturesRes,
      bybitSpotRes,
      bybitLinearRes,
      kucoinRes,
      gateSpotRes,
      okxSpotRes,
      krakenRes,
      fundingInfoRes
    ] = await Promise.allSettled([
      timedFetch('Binance', 'https://data-api.binance.vision/api/v3/ticker/bookTicker', {
        headers: { 'User-Agent': 'AlgoRush/1.0' },
        signal: AbortSignal.timeout(3500)
      }),
      fetch('https://data-api.binance.vision/api/v3/ticker/24hr', {
        headers: { 'User-Agent': 'AlgoRush/1.0' },
        signal: AbortSignal.timeout(3500)
      }).then(r => r.json()),
      fetch('https://fapi.binance.com/fapi/v1/premiumIndex', {
        headers: { 'User-Agent': 'AlgoRush/1.0' },
        signal: AbortSignal.timeout(3500)
      }).then(r => r.json()),
      timedFetch('Bybit', 'https://api.bybit.com/v5/market/tickers?category=spot', {
        headers: { 'User-Agent': 'AlgoRush/1.0' },
        signal: AbortSignal.timeout(3500)
      }),
      fetch('https://api.bybit.com/v5/market/tickers?category=linear', {
        headers: { 'User-Agent': 'AlgoRush/1.0' },
        signal: AbortSignal.timeout(3500)
      }).then(r => r.json()),
      timedFetch('KuCoin', 'https://api.kucoin.com/api/v1/market/allTickers', {
        headers: { 'User-Agent': 'AlgoRush/1.0' },
        signal: AbortSignal.timeout(3500)
      }),
      timedFetch('Gate.io', 'https://api.gateio.ws/api/v4/spot/tickers', {
        headers: { 'User-Agent': 'AlgoRush/1.0' },
        signal: AbortSignal.timeout(3500)
      }),
      timedFetch('OKX', 'https://www.okx.com/api/v5/market/tickers?instType=SPOT', {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(3500)
      }),
      timedFetch('Kraken', 'https://api.kraken.com/0/public/Ticker?pair=XBTUSDT,ETHUSDT,SOLUSDT,XRPUSDT,ADAUSDT,DOGEUSDT,AVAXUSDT,DOTUSDT,LINKUSDT,LTCUSDT', {
        headers: { 'User-Agent': 'AlgoRush/1.0' },
        signal: AbortSignal.timeout(3500)
      }),
      // Lists only the contracts whose funding interval is not the usual eight hours.
      fetch('https://fapi.binance.com/fapi/v1/fundingInfo', {
        headers: { 'User-Agent': 'AlgoRush/1.0' },
        signal: AbortSignal.timeout(3500)
      }).then(r => r.ok ? r.json() : Promise.reject(new Error('Funding intervals are unavailable.')))
    ]);

    // 1. Process Binance Spot data (BookTicker + 24hr volumes)
    const binanceQuotes: Record<string, { bid: number; ask: number; bidQty: number; askQty: number; last: number; quoteVol: number }> = {};
    if (binanceBookRes.status === 'fulfilled' && Array.isArray(binanceBookRes.value)) {
      binanceBookRes.value.forEach((t: any) => {
        if (t.symbol) {
          binanceQuotes[t.symbol] = {
            bid: parseFloat(t.bidPrice) || 0,
            ask: parseFloat(t.askPrice) || 0,
            bidQty: parseFloat(t.bidQty) || 0,
            askQty: parseFloat(t.askQty) || 0,
            last: (parseFloat(t.bidPrice) + parseFloat(t.askPrice)) / 2 || 0,
            quoteVol: 0
          };
        }
      });
    }

    if (binance24hRes.status === 'fulfilled' && Array.isArray(binance24hRes.value)) {
      binance24hRes.value.forEach((t: any) => {
        if (t.symbol && binanceQuotes[t.symbol]) {
          binanceQuotes[t.symbol].last = parseFloat(t.lastPrice) || binanceQuotes[t.symbol].last;
          binanceQuotes[t.symbol].quoteVol = parseFloat(t.quoteVolume) || 0;
        }
      });
    }

    // 2. Process Binance Futures (Basis & funding rates)
    const binanceFunding: Record<string, { markPrice: number; fundingRate8h: number; nextFundingTime: number }> = {};
    // Many contracts pay every 1 or 4 hours. Without the intervals a yield would be wrong, so none is shown.
    const fundingHours = fundingInfoRes.status === 'fulfilled' && Array.isArray(fundingInfoRes.value)
      ? new Map<string, number>(fundingInfoRes.value.map((row: any) => [row.symbol, Number(row.fundingIntervalHours) || 8])) : undefined;
    if (fundingHours && binanceFuturesRes.status === 'fulfilled' && Array.isArray(binanceFuturesRes.value)) {
      binanceFuturesRes.value.forEach((t: any) => {
        if (t.symbol && t.symbol.endsWith('USDT')) {
          binanceFunding[t.symbol] = {
            markPrice: parseFloat(t.markPrice) || 0,
            fundingRate8h: (parseFloat(t.lastFundingRate) || 0) * 100 * 8 / (fundingHours.get(t.symbol) ?? 8),
            nextFundingTime: t.nextFundingTime || (Date.now() + 1000 * 60 * 60 * 4)
          };
        }
      });
    }

    // 3. Process Bybit Spot data
    const bybitQuotes: Record<string, { bid: number; ask: number; bidQty: number; askQty: number; last: number; quoteVol: number }> = {};
    if (bybitSpotRes.status === 'fulfilled' && bybitSpotRes.value?.result?.list) {
      bybitSpotRes.value.result.list.forEach((t: any) => {
        if (t.symbol && t.symbol.endsWith('USDT')) {
          const bid = parseFloat(t.bid1Price) || 0;
          const ask = parseFloat(t.ask1Price) || 0;
          bybitQuotes[t.symbol] = {
            bid,
            ask,
            bidQty: parseFloat(t.bid1Size) || 0,
            askQty: parseFloat(t.ask1Size) || 0,
            last: parseFloat(t.lastPrice) || (bid + ask) / 2,
            quoteVol: parseFloat(t.turnover24h) || 0
          };
        }
      });
    }

    // 4. Process Bybit Linear (Perpetuals)
    const bybitFunding: Record<string, { markPrice: number; fundingRate8h: number; nextFundingTime: number }> = {};
    if (bybitLinearRes.status === 'fulfilled' && bybitLinearRes.value?.result?.list) {
      bybitLinearRes.value.result.list.forEach((t: any) => {
        if (t.symbol && t.symbol.endsWith('USDT')) {
          bybitFunding[t.symbol] = {
            markPrice: parseFloat(t.markPrice) || 0,
            fundingRate8h: (parseFloat(t.fundingRate) || 0) * 100 * 8 / (Number(t.fundingIntervalHour) || 8),
            nextFundingTime: parseFloat(t.nextFundingTime) || (Date.now() + 1000 * 60 * 60 * 4)
          };
        }
      });
    }

    // 5. Process KuCoin Spot data (allTickers)
    const kucoinQuotes: Record<string, { bid: number; ask: number; bidQty: number; askQty: number; last: number; quoteVol: number }> = {};
    if (kucoinRes.status === 'fulfilled' && kucoinRes.value?.data?.ticker && Array.isArray(kucoinRes.value.data.ticker)) {
      kucoinRes.value.data.ticker.forEach((t: any) => {
        if (t.symbol && t.symbol.endsWith('-USDT')) {
          const sym = t.symbol.replace('-', '');
          const bid = parseFloat(t.buy) || 0;
          const ask = parseFloat(t.sell) || 0;
          if (bid > 0 && ask > 0) {
            kucoinQuotes[sym] = {
              bid,
              ask,
              bidQty: parseFloat(t.bestBidSize) || 0,
              askQty: parseFloat(t.bestAskSize) || 0,
              last: parseFloat(t.last) || (bid + ask) / 2,
              quoteVol: parseFloat(t.volValue) || 0
            };
          }
        }
      });
    }

    // 6. Process Gate.io Spot data
    const gateQuotes: Record<string, { bid: number; ask: number; bidQty: number; askQty: number; last: number; quoteVol: number }> = {};
    if (gateSpotRes.status === 'fulfilled' && Array.isArray(gateSpotRes.value)) {
      gateSpotRes.value.forEach((t: any) => {
        if (t.currency_pair && t.currency_pair.endsWith('_USDT')) {
          const sym = t.currency_pair.replace('_', '');
          const bid = parseFloat(t.highest_bid) || 0;
          const ask = parseFloat(t.lowest_ask) || 0;
          if (bid > 0 && ask > 0) {
            gateQuotes[sym] = {
              bid,
              ask,
              bidQty: parseFloat(t.highest_size) || 0,
              askQty: parseFloat(t.lowest_size) || 0,
              last: parseFloat(t.last) || (bid + ask) / 2,
              quoteVol: parseFloat(t.quote_volume) || 0
            };
          }
        }
      });
    }

    // 7. Process OKX Spot data
    const okxQuotes: Record<string, { bid: number; ask: number; bidQty: number; askQty: number; last: number; quoteVol: number }> = {};
    if (okxSpotRes.status === 'fulfilled' && okxSpotRes.value?.data && Array.isArray(okxSpotRes.value.data)) {
      okxSpotRes.value.data.forEach((t: any) => {
        if (t.instId && t.instId.endsWith('-USDT')) {
          const sym = t.instId.replace('-', '');
          const bid = parseFloat(t.bidPx) || 0;
          const ask = parseFloat(t.askPx) || 0;
          if (bid > 0 && ask > 0) {
            okxQuotes[sym] = {
              bid,
              ask,
              bidQty: parseFloat(t.bidSz) || 0,
              askQty: parseFloat(t.askSz) || 0,
              last: parseFloat(t.last) || (bid + ask) / 2,
              quoteVol: parseFloat(t.volCcy24h) || 0
            };
          }
        }
      });
    }

    // 8. Process Kraken Tickers
    const krakenQuotes: Record<string, { bid: number; ask: number; bidQty: number; askQty: number; last: number; quoteVol: number }> = {};
    if (krakenRes.status === 'fulfilled' && krakenRes.value?.result) {
      const res = krakenRes.value.result;
      const mapping: Record<string, string> = {
        'XBTUSDT': 'BTCUSDT',
        'ETHUSDT': 'ETHUSDT',
        'SOLUSDT': 'SOLUSDT',
        'XRPUSDT': 'XRPUSDT',
        'ADAUSDT': 'ADAUSDT',
        'XDGUSDT': 'DOGEUSDT',
        'AVAXUSDT': 'AVAXUSDT',
        'DOTUSDT': 'DOTUSDT',
        'LINKUSDT': 'LINKUSDT',
        'LTCUSDT': 'LTCUSDT'
      };
      Object.keys(res).forEach((pairKey) => {
        const normalized = mapping[pairKey] || pairKey;
        const data = res[pairKey];
        if (data && data.a && data.b) {
          const ask = parseFloat(data.a[0]) || 0;
          const bid = parseFloat(data.b[0]) || 0;
          const last = parseFloat(data.c?.[0]) || (ask + bid) / 2;
          const vol = parseFloat(data.v?.[1]) || 0;
          if (bid > 0 && ask > 0) {
            krakenQuotes[normalized] = {
              bid,
              ask,
              bidQty: parseFloat(data.b[2]) || 0,
              askQty: parseFloat(data.a[2]) || 0,
              last,
              quoteVol: vol * last
            };
          }
        }
      });
    }

    let totalLiquidityScanned = 0;
    let totalOrderBooksScanned = 0;

    // Build Authentic Spatial Arbitrage Opportunities across all 105 assets
    const spatialOpportunities: SpatialOpportunity[] = [];

    ALL_ASSETS.forEach((asset, index) => {
      const baseSym = asset.symbol.split('/')[0].toUpperCase();
      const rawSym = `${baseSym}USDT`;

      const candidateVenues: ExchangeQuote[] = [];

      // Add live quotes from all participating exchanges
      if (binanceQuotes[rawSym]?.bid > 0 && binanceQuotes[rawSym]?.ask > 0) {
        const q = binanceQuotes[rawSym];
        candidateVenues.push({
          exchange: 'Binance',
          bid: q.bid,
          ask: q.ask,
          bidQty: q.bidQty || 0,
          askQty: q.askQty || 0,
          last: q.last,
          volumeUsdt: q.quoteVol || 0
        });
      }

      if (bybitQuotes[rawSym]?.bid > 0 && bybitQuotes[rawSym]?.ask > 0) {
        const q = bybitQuotes[rawSym];
        candidateVenues.push({
          exchange: 'Bybit',
          bid: q.bid,
          ask: q.ask,
          bidQty: q.bidQty || 0,
          askQty: q.askQty || 0,
          last: q.last,
          volumeUsdt: q.quoteVol || 0
        });
      }

      if (kucoinQuotes[rawSym]?.bid > 0 && kucoinQuotes[rawSym]?.ask > 0) {
        const q = kucoinQuotes[rawSym];
        candidateVenues.push({
          exchange: 'KuCoin',
          bid: q.bid,
          ask: q.ask,
          bidQty: q.bidQty || 0,
          askQty: q.askQty || 0,
          last: q.last,
          volumeUsdt: q.quoteVol || 0
        });
      }

      if (gateQuotes[rawSym]?.bid > 0 && gateQuotes[rawSym]?.ask > 0) {
        const q = gateQuotes[rawSym];
        candidateVenues.push({
          exchange: 'Gate.io',
          bid: q.bid,
          ask: q.ask,
          bidQty: q.bidQty || 0,
          askQty: q.askQty || 0,
          last: q.last,
          volumeUsdt: q.quoteVol || 0
        });
      }

      if (okxQuotes[rawSym]?.bid > 0 && okxQuotes[rawSym]?.ask > 0) {
        const q = okxQuotes[rawSym];
        candidateVenues.push({
          exchange: 'OKX',
          bid: q.bid,
          ask: q.ask,
          bidQty: q.bidQty || 0,
          askQty: q.askQty || 0,
          last: q.last,
          volumeUsdt: q.quoteVol || 0
        });
      }

      if (krakenQuotes[rawSym]?.bid > 0 && krakenQuotes[rawSym]?.ask > 0) {
        const q = krakenQuotes[rawSym];
        candidateVenues.push({
          exchange: 'Kraken',
          bid: q.bid,
          ask: q.ask,
          bidQty: q.bidQty || 0,
          askQty: q.askQty || 0,
          last: q.last,
          volumeUsdt: q.quoteVol || 0
        });
      }

      if (candidateVenues.length < 2) return;

      // ═══ DYNAMIC LIVE BENCHMARK (MEDIAN LAST PRICE) ═══
      // Compute the live median across genuine quotes to prevent token unit collisions (e.g. 1000SHIB vs SHIB)
      const sortedPrices = [...candidateVenues].map(c => c.last).sort((a, b) => a - b);
      const midIdx = Math.floor(sortedPrices.length / 2);
      const liveMedianPrice = sortedPrices.length % 2 !== 0 
        ? sortedPrices[midIdx] 
        : (sortedPrices[midIdx - 1] + sortedPrices[midIdx]) / 2;

      // Filter genuine quotes within 5% of live median
      const validVenues = candidateVenues.filter(c => {
        if (c.bid <= 0 || c.ask <= 0 || c.bid > c.ask * 1.05) return false;
        const diff = Math.abs(c.last - liveMedianPrice) / liveMedianPrice;
        return diff <= 0.05;
      });

      if (validVenues.length < 2) return;

      validVenues.forEach(v => {
        totalOrderBooksScanned++;
        totalLiquidityScanned += v.volumeUsdt;
      });

      // Find the absolute best buy (lowest ask) and best sell (highest bid) across live exchanges
      let bestBuy = validVenues[0];
      let bestSell = validVenues[1];

      validVenues.forEach(q => {
        if (q.ask < bestBuy.ask) bestBuy = q;
        if (q.bid > bestSell.bid) bestSell = q;
      });

      // If best buy and best sell are the same venue, find optimal distinct pair
      if (bestBuy.exchange === bestSell.exchange) {
        const otherBuys = validVenues.filter(q => q.exchange !== bestSell.exchange);
        const otherSells = validVenues.filter(q => q.exchange !== bestBuy.exchange);
        if (otherBuys.length > 0 && otherSells.length > 0) {
          let altBuy = otherBuys[0];
          otherBuys.forEach(q => { if (q.ask < altBuy.ask) altBuy = q; });
          let altSell = otherSells[0];
          otherSells.forEach(q => { if (q.bid > altSell.bid) altSell = q; });

          const spreadWithAltBuy = ((bestSell.bid - altBuy.ask) / altBuy.ask) * 100;
          const spreadWithAltSell = ((altSell.bid - bestBuy.ask) / bestBuy.ask) * 100;

          if (spreadWithAltBuy > spreadWithAltSell) {
            bestBuy = altBuy;
          } else {
            bestSell = altSell;
          }
        } else {
          return;
        }
      }

      // ═══ STRICTLY AUTHENTIC NUMBERS WITH PRECISE TICK FORMATTING ═══
      const buyPrice = formatPricePrecision(bestBuy.ask);
      const sellPrice = formatPricePrecision(bestSell.bid);
      const grossSpreadPct = +(((sellPrice - buyPrice) / buyPrice) * 100).toFixed(3);

      // Real spot cross-venue sanity filter: reject extreme artifacts
      if (grossSpreadPct > 5.0 || grossSpreadPct < -2.0) return;

      const buyFeePct = EXCHANGE_FEES[bestBuy.exchange];
      const sellFeePct = EXCHANGE_FEES[bestSell.exchange];
      const totalFeePct = buyFeePct + sellFeePct;
      const netSpreadPct = +(grossSpreadPct - totalFeePct).toFixed(3);

      // Status classification reflecting institutional reality
      let status: 'HOT' | 'LIVE' | 'EXECUTABLE' | 'COMPRESSED' = 'LIVE';
      if (netSpreadPct >= 0.20) {
        status = 'HOT';
      } else if (netSpreadPct > 0) {
        status = 'EXECUTABLE';
      } else if (grossSpreadPct > 0) {
        status = 'LIVE';
      } else {
        status = 'COMPRESSED';
      }

      // Live quotes map across all venues
      const quotesMap: Record<string, { bid: number; ask: number; last: number }> = {};
      validVenues.forEach(v => {
        quotesMap[v.exchange] = { 
          bid: formatPricePrecision(v.bid), 
          ask: formatPricePrecision(v.ask), 
          last: formatPricePrecision(v.last)
        };
      });

      // The scanner has top-of-book quotes. Full depth is fetched from the selected venue.
      const level = (price: number, quantity: number) => Number.isFinite(quantity) && quantity > 0
        ? [{ price, quantity, totalUsdt: price * quantity }]
        : [];
      const buyOrderBook = { asks: level(bestBuy.ask, bestBuy.askQty), bids: level(bestBuy.bid, bestBuy.bidQty) };
      const sellOrderBook = { asks: level(bestSell.ask, bestSell.askQty), bids: level(bestSell.bid, bestSell.bidQty) };

      // Only the size quoted at the best price is tradable at that price. Pairs with no reported size are skipped.
      const quotedSizes = [bestBuy.ask * bestBuy.askQty, bestSell.bid * bestSell.bidQty].filter(size => size > 0);
      if (quotedSizes.length === 0) return;
      const maxTradableVol = Math.max(1, Math.min(...quotedSizes));

      // Slower of the two measured quote requests. Order placement is not measured.
      const executionTimeMs = Math.max(latencies[bestBuy.exchange], latencies[bestSell.exchange]);

      spatialOpportunities.push({
        id: `arb-spatial-${baseSym.toLowerCase()}`,
        pair: asset.symbol,
        symbol: baseSym,
        name: asset.name,
        category: asset.segment || 'Altcoins',
        rank: index + 1,
        buyExchange: bestBuy.exchange,
        buyPrice,
        sellExchange: bestSell.exchange,
        sellPrice,
        grossSpreadPct,
        buyFeeRatePct: buyFeePct,
        sellFeeRatePct: sellFeePct,
        networkGasFeeUsdt: 0,
        maxTradeVolumeUsdt: Math.round(maxTradableVol),
        executionTimeMs,
        status,
        venueType: 'CEX_TO_CEX',
        mevRisk: 'LOW',
        quotes: quotesMap,
        buyOrderBook,
        sellOrderBook,
        notes: `Real live spread between ${bestBuy.exchange} and ${bestSell.exchange} across ${validVenues.length} active exchanges. Assumes funds already held on both. Transfer costs are not included.`
      });
    });

    // Sort spatial opportunities: highest gross spread first
    spatialOpportunities.sort((a, b) => b.grossSpreadPct - a.grossSpreadPct);

    // ═══ 2. AUTHENTIC BASIS ARBITRAGE (CASH AND CARRY YIELD) ═══
    const basisOpportunities: BasisOpportunity[] = [];
    ALL_ASSETS.forEach((asset) => {
      const baseSym = asset.symbol.split('/')[0].toUpperCase();
      const rawSym = `${baseSym}USDT`;

      // Live spot price from Binance, Bybit, or OKX
      const spot = [
        { venue: 'Binance Spot', price: binanceQuotes[rawSym]?.last },
        { venue: 'Bybit Spot', price: bybitQuotes[rawSym]?.last },
        { venue: 'OKX Spot', price: okxQuotes[rawSym]?.last },
      ].find(item => item.price > 0);
      const spotLive = spot?.price;
      if (!spot || !spotLive || spotLive <= 0) return;

      const binanceFund = binanceFunding[rawSym];
      const bybitFund = bybitFunding[rawSym];

      if (binanceFund || bybitFund) {
        const fundRate = binanceFund ? binanceFund.fundingRate8h : bybitFund!.fundingRate8h;
        const futuresP = binanceFund?.markPrice || bybitFund?.markPrice;
        if (!futuresP || futuresP <= 0) return;

        // Accurate 8h funding yield annualized: 3 periods per day * 365 days
        // Holding spot and shorting the perpetual earns only positive funding. It pays when funding is negative.
        if (fundRate <= 0) return;
        const apy = +(fundRate * 3 * 365).toFixed(2);
        const basisSpread = +(((futuresP - spotLive) / spotLive) * 100).toFixed(3);

        const recCapital = baseSym === 'BTC' ? 50000 : baseSym === 'ETH' ? 40000 : 25000;
        const estAnnual = +((recCapital * (apy / 100))).toFixed(2);

        // Next funding countdown calculation
        const nextTime = binanceFund?.nextFundingTime || bybitFund?.nextFundingTime || (Date.now() + 1000 * 60 * 60 * 4);
        const diffHours = Math.max(0, Math.floor((nextTime - Date.now()) / (1000 * 60 * 60)));
        const diffMins = Math.max(0, Math.floor(((nextTime - Date.now()) % (1000 * 60 * 60)) / (1000 * 60)));
        const nextFundingIn = `${diffHours}h ${diffMins}m`;

        basisOpportunities.push({
          id: `basis-${baseSym.toLowerCase()}`,
          pair: asset.symbol,
          symbol: `${baseSym}/USDT`,
          category: asset.segment || 'Altcoins',
          spotVenue: spot.venue,
          spotPrice: formatPricePrecision(spotLive),
          futuresVenue: binanceFund ? 'Binance Perpetual' : 'Bybit Linear',
          futuresPrice: formatPricePrecision(futuresP),
          fundingRate8h: +fundRate.toFixed(4),
          annualizedApyPct: apy,
          basisSpreadPct: basisSpread,
          estAnnualReturnUsdt: estAnnual,
          nextFundingIn,
          recommendedCapitalUsdt: recCapital,
          riskLevel: 'MEDIUM',
          notes: `Delta-neutral Cash-and-Carry on ${baseSym}: Current funding +${fundRate.toFixed(4)}%. The yield assumes this rate holds, and excludes fees and liquidation risk on the short.`
        });
      }
    });

    // Sort basis by highest APY
    basisOpportunities.sort((a, b) => b.annualizedApyPct - a.annualizedApyPct);

    // ═══ 3. DYNAMIC REAL TRIANGULAR ARBITRAGE (BINANCE BOOKTICKER) ═══
    const startCapitalTri = 50000;
    const takerFee = EXCHANGE_FEES.Binance / 100;

    const candidateTriLoops = [
      { base: 'BTC', intermediate: 'ETH', pair: 'ETHBTC', category: 'Layer 1' },
      { base: 'BTC', intermediate: 'SOL', pair: 'SOLBTC', category: 'Layer 1' },
      { base: 'BTC', intermediate: 'BNB', pair: 'BNBBTC', category: 'Layer 1' },
      { base: 'BTC', intermediate: 'XRP', pair: 'XRPBTC', category: 'Layer 1' },
      { base: 'BTC', intermediate: 'ADA', pair: 'ADABTC', category: 'Layer 1' },
      { base: 'BTC', intermediate: 'DOGE', pair: 'DOGEBTC', category: 'Meme' }
    ];

    const triangularOpportunities: TriangularOpportunity[] = [];

    candidateTriLoops.forEach((loop) => {
      const p1 = `${loop.base}USDT`;
      const p2 = loop.pair;
      const p3 = `${loop.intermediate}USDT`;

      const q1 = binanceQuotes[p1];
      const q2 = binanceQuotes[p2];
      const q3 = binanceQuotes[p3];

      if (!q1 || !q2 || !q3 || q1.ask <= 0 || q2.ask <= 0 || q3.bid <= 0 || q3.ask <= 0 || q2.bid <= 0 || q1.bid <= 0) {
        return;
      }

      // Forward Path: USDT -> Base (BTC) -> Intermediate (e.g. ETH) -> USDT
      const baseAmtA = (startCapitalTri / q1.ask) * (1 - takerFee);
      const interAmtA = (baseAmtA / q2.ask) * (1 - takerFee);
      const endUsdtA = (interAmtA * q3.bid) * (1 - takerFee);
      const netProfitA = +(endUsdtA - startCapitalTri).toFixed(2);
      const netReturnPctA = +(((endUsdtA - startCapitalTri) / startCapitalTri) * 100).toFixed(3);

      // Reverse Path: USDT -> Intermediate (e.g. ETH) -> Base (BTC) -> USDT
      const interAmtB = (startCapitalTri / q3.ask) * (1 - takerFee);
      const baseAmtB = (interAmtB * q2.bid) * (1 - takerFee);
      const endUsdtB = (baseAmtB * q1.bid) * (1 - takerFee);
      const netProfitB = +(endUsdtB - startCapitalTri).toFixed(2);
      const netReturnPctB = +(((endUsdtB - startCapitalTri) / startCapitalTri) * 100).toFixed(3);

      const isForward = netReturnPctA >= netReturnPctB;
      const chosenNetProfit = isForward ? netProfitA : netProfitB;
      const chosenNetReturnPct = isForward ? netReturnPctA : netReturnPctB;
      const chosenEndCapital = +(startCapitalTri + chosenNetProfit).toFixed(2);

      const loopPath = isForward
        ? `USDT → ${loop.base} → ${loop.intermediate} → USDT`
        : `USDT → ${loop.intermediate} → ${loop.base} → USDT`;

      const legs = isForward ? [
        { from: 'USDT', to: loop.base, rate: +(1 / q1.ask).toFixed(6) },
        { from: loop.base, to: loop.intermediate, rate: +(1 / q2.ask).toFixed(6) },
        { from: loop.intermediate, to: 'USDT', rate: +(q3.bid).toFixed(2) }
      ] : [
        { from: 'USDT', to: loop.intermediate, rate: +(1 / q3.ask).toFixed(6) },
        { from: loop.intermediate, to: loop.base, rate: +(q2.bid).toFixed(6) },
        { from: loop.base, to: 'USDT', rate: +(q1.bid).toFixed(2) }
      ];

      triangularOpportunities.push({
        id: `tri-${loop.base.toLowerCase()}-${loop.intermediate.toLowerCase()}`,
        exchange: 'Binance Spot',
        category: loop.category,
        loopPath,
        startCapitalUsdt: startCapitalTri,
        endCapitalUsdt: chosenEndCapital,
        netProfitUsdt: chosenNetProfit,
        netReturnPct: chosenNetReturnPct,
        legs,
        timestamp: 'Live Real-time',
        notes: `Three separate Binance orders via ${loop.pair}. Prices can move between legs.`
      });
    });

    triangularOpportunities.sort((a, b) => b.netReturnPct - a.netReturnPct);

    const activeExchanges = Object.entries({
      Binance: binanceQuotes, Bybit: bybitQuotes, KuCoin: kucoinQuotes, 'Gate.io': gateQuotes, OKX: okxQuotes, Kraken: krakenQuotes
    }).filter(([, quotes]) => Object.keys(quotes).length > 0).map(([exchange]) => exchange);
    if (activeExchanges.length < 2) throw new Error('Fewer than two exchanges returned quotes.');

    const responsePayload = {
      spatial: spatialOpportunities,
      basis: basisOpportunities,
      triangular: triangularOpportunities,
      scannedCoinsCount: spatialOpportunities.length,
      scannedExchanges: activeExchanges,
      scannedOrderBooksCount: totalOrderBooksScanned,
      totalLiquidityScannedUsdt: totalLiquidityScanned,
      scanLatencyMs: Date.now() - startTime,
      timestamp: Date.now()
    };

    cachedPayload = responsePayload;
    lastCacheTimestamp = Date.now();
    return responsePayload;
}
