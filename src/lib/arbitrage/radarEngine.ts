import { ALL_ASSETS, MarketSegment } from '@/lib/constants/assets';

export interface OrderBookLevel {
  price: number;
  quantity: number;
  totalUsdt: number;
}

export interface OrderBookLadder {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

export type ArbitrageCategory =
  | 'ALL'
  | 'BTC'
  | 'SOL'
  | 'GOLD'
  | 'ETH'
  | 'Layer 1'
  | 'Layer 2'
  | 'DeFi'
  | 'AI & Big Data'
  | 'Meme'
  | 'DePIN'
  | 'RWA'
  | 'Gaming'
  | 'Infrastructure'
  | 'Payments'
  | 'ALTCOINS'
  | string;

export interface SpatialArbitrageOpportunity {
  id: string;
  pair: string;
  symbol: string;
  name?: string;
  category: ArbitrageCategory;
  rank?: number;
  buyExchange: string;
  buyPrice: number;
  sellExchange: string;
  sellPrice: number;
  grossSpreadPct: number;
  buyFeeUsdt: number;
  sellFeeUsdt: number;
  buyFeeRatePct?: number;
  sellFeeRatePct?: number;
  slippageCostUsdt: number;
  netProfitUsdt: number;
  netReturnPct: number;
  maxTradeVolumeUsdt: number;
  executionTimeMs: number;
  status: 'HOT' | 'LIVE' | 'EXECUTABLE' | 'COMPRESSED';
  venueType: 'CEX_TO_CEX' | 'CEX_TO_DEX' | 'DEX_TO_DEX' | 'CEX_MAKER_TAKER';
  gasFeeUsdt?: number;
  networkGasFeeUsdt?: number;
  mevRisk: 'LOW' | 'MEDIUM' | 'HIGH';
  buyOrderBook: OrderBookLadder;
  sellOrderBook: OrderBookLadder;
  quotes?: Record<string, { bid: number; ask: number; last: number }>;
  notes?: string;
}

export interface BasisArbitrageOpportunity {
  id: string;
  pair?: string;
  symbol: string;
  category: ArbitrageCategory;
  spotVenue: string;
  spotPrice: number;
  futuresVenue: string;
  futuresPrice: number;
  fundingRate8h: number; // e.g. 0.08%
  annualizedApyPct: number; // e.g. 87.6%
  basisSpreadPct: number;
  estAnnualReturnUsdt: number; // e.g. $43,800 on $50k
  nextFundingIn: string; // e.g. 2h 14m
  recommendedCapitalUsdt: number;
  riskLevel: 'LOW' | 'MEDIUM';
  notes?: string;
}

export interface TriangularArbitrageOpportunity {
  id: string;
  exchange: string;
  category: ArbitrageCategory;
  loopPath: string; // e.g. USDT -> BTC -> ETH -> USDT
  startCapitalUsdt: number;
  endCapitalUsdt: number;
  netProfitUsdt: number;
  netReturnPct: number;
  legs: {
    from: string;
    to: string;
    rate: number;
  }[];
  timestamp: string;
  notes?: string;
}

export interface ArbitrageScanResponse {
  spatial: SpatialArbitrageOpportunity[];
  basis: BasisArbitrageOpportunity[];
  triangular: TriangularArbitrageOpportunity[];
  scannedCoinsCount: number;
  scannedExchanges: string[];
  scannedOrderBooksCount: number;
  totalLiquidityScannedUsdt: number;
  scanLatencyMs?: number;
  timestamp: number;
}

/**
 * Format profit amount cleanly with proper sign and color class.
 * Never produces "+-75" or "+$ -75".
 */
export function formatProfit(amount: number): {
  text: string;
  isPositive: boolean;
  colorClass: string;
} {
  const isPos = amount >= 0;
  const absVal = Math.abs(amount).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  const text = `${isPos ? '+' : '-'}$${absVal} USDT`;
  const colorClass = isPos ? 'text-emerald-500' : 'text-accent-red';
  return { text, isPositive: isPos, colorClass };
}

/**
 * Format ROI percentage cleanly with proper sign and color class.
 */
export function formatRoi(pct: number): {
  text: string;
  isPositive: boolean;
  colorClass: string;
} {
  const isPos = pct >= 0;
  const absVal = Math.abs(pct).toFixed(3);
  const text = `${isPos ? '+' : '-'}${absVal}%`;
  const colorClass = isPos ? 'text-emerald-500' : 'text-accent-red';
  return { text, isPositive: isPos, colorClass };
}

/**
 * Format price preserving authentic institutional exchange precision.
 */
export function formatPricePrecision(price: number): number {
  if (!price || isNaN(price) || price <= 0) return 0;
  return +price.toPrecision(10); // Rounding any harder invents or hides spreads on low-priced coins.
}

/**
 * Display formatted string of price with commas and dynamic decimal places.
 */
export function formatPriceDisplay(price: number): string {
  if (!price || isNaN(price) || price <= 0) return '0.00';
  const decimals = price >= 500 ? 2 : price >= 10 ? 3 : Math.min(12, Math.ceil(-Math.log10(price)) + 4);
  return price.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: decimals
  });
}

/** Fills an order level by level. Returns less than asked for when the quoted book runs out. */
function walkBook(levels: OrderBookLevel[], wanted: { usdt?: number; quantity?: number }) {
  let quantity = 0;
  let usdt = 0;
  for (const level of levels) {
    if (!(level.price > 0 && level.quantity > 0)) continue;
    const room = wanted.usdt !== undefined ? (wanted.usdt - usdt) / level.price : wanted.quantity! - quantity;
    const taken = Math.min(level.quantity, room);
    if (taken <= 0) break;
    quantity += taken;
    usdt += taken * level.price;
  }
  return { quantity, usdt, average: quantity > 0 ? usdt / quantity : 0 };
}

/**
 * What an order would fill at against the quoted order books, after fees. Nothing beyond the quoted size is assumed:
 * when the books hold less than the requested capital, the result covers only the part they can fill.
 */
export function calculateVwapSlippage(
  arb: SpatialArbitrageOpportunity,
  capitalSizeUsdt: number,
  feeTier: 'INSTITUTIONAL' | 'RETAIL' = 'RETAIL',
  isPreFunded: boolean = true,
  depth?: { asks: OrderBookLevel[]; bids: OrderBookLevel[] }
) {
  const capital = Math.max(0, capitalSizeUsdt);
  const asks = depth?.asks.length ? depth.asks : arb.buyOrderBook.asks;
  const bids = depth?.bids.length ? depth.bids : arb.sellOrderBook.bids;
  const quantity = Math.min(walkBook(asks, { usdt: capital }).quantity, walkBook(bids, { quantity: Infinity }).quantity);
  const buy = walkBook(asks, { quantity });
  const sell = walkBook(bids, { quantity });

  const vip = feeTier === 'INSTITUTIONAL';
  const buyFeeUsdt = buy.usdt * (vip ? 0.02 : arb.buyFeeRatePct ?? 0.1) / 100;
  const sellFeeUsdt = sell.usdt * (vip ? 0.035 : arb.sellFeeRatePct ?? 0.1) / 100;
  const gasFeeUsdt = isPreFunded ? 0 : arb.networkGasFeeUsdt ?? 0;
  const slippageCostUsdt = quantity > 0 ? Math.max(0, (buy.average - asks[0].price + bids[0].price - sell.average) * quantity) : 0;
  const grossPnLUsdt = sell.usdt - buy.usdt;
  const netPnLUsdt = grossPnLUsdt - buyFeeUsdt - sellFeeUsdt - gasFeeUsdt;
  const cents = (value: number) => +value.toFixed(2);

  return {
    quantity,
    filledUsdt: cents(buy.usdt),
    effectiveBuyPrice: formatPricePrecision(buy.average),
    effectiveSellPrice: formatPricePrecision(sell.average),
    realizedSlippagePct: buy.usdt > 0 ? +(slippageCostUsdt / buy.usdt * 100).toFixed(3) : 0,
    slippageCostUsdt: cents(slippageCostUsdt),
    buyFeeUsdt: cents(buyFeeUsdt),
    sellFeeUsdt: cents(sellFeeUsdt),
    gasFeeUsdt: cents(gasFeeUsdt),
    totalCostsUsdt: cents(buyFeeUsdt + sellFeeUsdt + gasFeeUsdt),
    grossPnLUsdt: cents(grossPnLUsdt),
    netPnLUsdt: cents(netPnLUsdt),
    netReturnPct: buy.usdt > 0 ? +(netPnLUsdt / buy.usdt * 100).toFixed(3) : 0,
    canAbsorbVolume: buy.usdt >= capital * 0.999,
    isProfitable: netPnLUsdt > 0
  };
}
