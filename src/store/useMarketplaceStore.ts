import { create } from 'zustand';
import type { Condition, Indicator, StrategyDSL } from '@/lib/types/strategy';

export interface CreatorProfile {
  id: string;
  name: string;
  username: string;
  followers: number;
  aum: string; // Assets under management tracking them
  verified: boolean;
}

export interface PublishedStrategy {
  id: string;
  creatorId: string;
  name: string;
  description: string;
  category: 'Crypto' | 'Equities' | 'Forex' | 'Multi-Asset';
  price: number; // 0 means free
  metrics: {
    sharpe: number;
    maxDrawdown: number;
    monthlyReturn: number;
    liveDays: number;
  };
  strategyDSL: StrategyDSL;
  clones: number;
}

interface MarketplaceState {
  creators: Record<string, CreatorProfile>;
  strategies: PublishedStrategy[];
  getStrategy: (id: string) => PublishedStrategy | undefined;
  getCreator: (id: string) => CreatorProfile | undefined;
  getStrategiesByCreator: (creatorId: string) => PublishedStrategy[];
}

const rules = (prefix: string, list: [Indicator, Condition['comparator'], Indicator | number][]): Condition[] =>
  list.map(([left, comparator, right], index) => ({ id: `${prefix}-${index + 1}`, left, comparator, right, logicalOperator: 'AND' }));

const price: Indicator = { type: 'PRICE' };
const of = (type: Indicator['type'], parameters?: Record<string, number>): Indicator => ({ type, parameters });
const market = (quantityValue = 25): StrategyDSL['action'] =>
  ({ type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue, leverage: 1 });

// Mock Data
const mockCreators: Record<string, CreatorProfile> = {
  'c_1': { id: 'c_1', name: 'QuantWizard', username: '@quantwizard', followers: 14200, aum: '$4.2M', verified: false },
  'c_2': { id: 'c_2', name: 'AlphaSeeker', username: '@alphaseeker', followers: 850, aum: '$120K', verified: false },
  'c_3': { id: 'c_3', name: 'Satoshi Trader', username: '@satoshi_trader', followers: 3200, aum: '$480K', verified: false },
  'c_4': { id: 'c_4', name: 'Yield Degen', username: '@yield_degen', followers: 1420, aum: '$210K', verified: false }
};

const mockStrategies: PublishedStrategy[] = [
  {
    id: 's_1',
    creatorId: 'c_1',
    name: 'Bitcoin Mean Reversion Pro',
    description: 'A robust mean reversion strategy running on the 1H timeframe for BTC. Capitalizes on short-term oversold conditions during bull markets.',
    category: 'Crypto',
    price: 49, // $49 one-time unlock
    metrics: { sharpe: 2.1, maxDrawdown: 12.4, monthlyReturn: 4.5, liveDays: 142 },
    clones: 843,
    strategyDSL: {
      name: 'Bitcoin Mean Reversion Pro',
      description: 'A robust mean reversion strategy running on the 1H timeframe for BTC. Capitalizes on short-term oversold conditions during bull markets.',
      instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }],
      timeframe: '1h',
      entryConditions: rules('entry', [[of('RSI', { period: 14 }), 'CROSSES_BELOW', 30], [price, 'GREATER_THAN', of('SMA', { period: 200 })]]),
      exitConditions: rules('exit', [[of('RSI', { period: 14 }), 'CROSSES_ABOVE', 70]]),
      action: market(),
      riskParameters: { stopLossPercentage: 5, takeProfitPercentage: 15, maxPositionSizeUSD: 1000 }
    }
  },
  {
    id: 's_2',
    creatorId: 'c_2',
    name: 'Bitcoin MACD Momentum',
    description: 'Follows daily BTC momentum using MACD crossovers.',
    category: 'Crypto',
    price: 0, // Free
    metrics: { sharpe: 1.4, maxDrawdown: 18.2, monthlyReturn: 2.1, liveDays: 45 },
    clones: 120,
    strategyDSL: {
      name: 'Bitcoin MACD Momentum',
      description: 'Follows daily BTC momentum using MACD crossovers.',
      instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }],
      timeframe: '1d',
      entryConditions: rules('entry', [[of('MACD'), 'CROSSES_ABOVE', of('MACD_SIGNAL')]]),
      exitConditions: rules('exit', [[of('MACD'), 'CROSSES_BELOW', of('MACD_SIGNAL')]]),
      action: market(),
      riskParameters: { stopLossPercentage: 10, takeProfitPercentage: 20 }
    }
  },
  {
    id: 's_3',
    creatorId: 'c_3',
    name: 'Solana High-Volatility Breakout',
    description: 'Community-crafted momentum breakout for SOL/USDT using Bollinger Upper bands and high volume spikes.',
    category: 'Crypto',
    price: 0, // Free
    metrics: { sharpe: 1.85, maxDrawdown: 14.8, monthlyReturn: 6.2, liveDays: 89 },
    clones: 512,
    strategyDSL: {
      name: 'Solana High-Volatility Breakout',
      description: 'Community-crafted momentum breakout for SOL/USDT using Bollinger Upper bands and high volume spikes.',
      instruments: [{ symbol: 'SOL/USDT', assetClass: 'CRYPTO' }],
      timeframe: '15m',
      entryConditions: rules('entry', [[price, 'CROSSES_ABOVE', of('BOLLINGER_UPPER', { period: 20, multiplier: 2 })], [of('VOLUME'), 'GREATER_THAN', of('VOLUME_SMA', { period: 20, factor: 1.5 })], [of('RSI', { period: 14 }), 'GREATER_THAN', 55]]),
      exitConditions: rules('exit', [[price, 'CROSSES_BELOW', of('EMA', { period: 20 })]]),
      action: market(),
      riskParameters: { stopLossPercentage: 3, takeProfitPercentage: 8 }
    }
  },
  {
    id: 's_4',
    creatorId: 'c_2',
    name: 'Ethereum Donchian Trend Rider',
    description: 'Community turtle trading adaptation for ETH on 1H timeframe with trailing stop risk protection.',
    category: 'Crypto',
    price: 29,
    metrics: { sharpe: 1.95, maxDrawdown: 11.2, monthlyReturn: 5.1, liveDays: 110 },
    clones: 340,
    strategyDSL: {
      name: 'Ethereum Donchian Trend Rider',
      description: 'Community turtle trading adaptation for ETH on 1H timeframe with trailing stop risk protection.',
      instruments: [{ symbol: 'ETH/USDT', assetClass: 'CRYPTO' }],
      timeframe: '1h',
      entryConditions: rules('entry', [[price, 'CROSSES_ABOVE', of('DONCHIAN_HIGH', { period: 20 })]]),
      exitConditions: rules('exit', [[price, 'CROSSES_BELOW', of('SMA', { period: 20 })]]),
      action: market(),
      riskParameters: { stopLossPercentage: 2.5, takeProfitPercentage: 7.5, trailingStopPercentage: 1.5 }
    }
  },
  {
    id: 's_5',
    creatorId: 'c_4',
    name: 'Ethereum Ichimoku Cloud Trend',
    description: 'Buys a 4h Tenkan/Kijun cross above the cloud and leaves when price closes below the Kijun.',
    category: 'Crypto',
    price: 0,
    metrics: { sharpe: 2.45, maxDrawdown: 4.2, monthlyReturn: 3.8, liveDays: 165 },
    clones: 920,
    strategyDSL: {
      name: 'Ethereum Ichimoku Cloud Trend',
      description: 'Buys a 4h Tenkan/Kijun cross above the cloud and leaves when price closes below the Kijun.',
      instruments: [{ symbol: 'ETH/USDT', assetClass: 'CRYPTO' }],
      timeframe: '4h',
      entryConditions: rules('entry', [[of('ICHIMOKU_TENKAN'), 'CROSSES_ABOVE', of('ICHIMOKU_KIJUN')], [price, 'GREATER_THAN', of('ICHIMOKU_SENKOU_A')], [price, 'GREATER_THAN', of('ICHIMOKU_SENKOU_B')]]),
      exitConditions: rules('exit', [[price, 'LESS_THAN', of('ICHIMOKU_KIJUN')]]),
      action: market(100),
      riskParameters: { stopLossAtrMultiple: 2, riskPerTradePct: 1.5 }
    }
  }
];

export const useMarketplaceStore = create<MarketplaceState>((set, get) => ({
  creators: mockCreators,
  strategies: mockStrategies,
  getStrategy: (id) => get().strategies.find(s => s.id === id),
  getCreator: (id) => get().creators[id],
  getStrategiesByCreator: (creatorId) => get().strategies.filter(s => s.creatorId === creatorId)
}));
