import type { Condition, Indicator, IndicatorType, StrategyDSL, Timeframe } from '@/lib/types/strategy'

const series = (type: IndicatorType, parameters?: Record<string, number>, timeframe?: Timeframe, offset?: number): Indicator => ({
  type, ...(timeframe ? { timeframe } : {}), ...(offset ? { offset } : {}), ...(parameters ? { parameters } : {}),
})

const rule = (id: string, left: Indicator, comparator: Condition['comparator'], right: Condition['right'], extra: Partial<Condition> = {}): Condition =>
  ({ id, left, comparator, right, logicalOperator: 'AND', ...extra })

const price = series('PRICE')

/** Starting points that the backtester and the paper engine can run as written. */
export const builderPresets = {
  triple_ema: {
    name: 'Three-Timeframe Trend Pullback',
    description: 'Buys a 15m RSI pullback while the 4h EMA trend is up and the 1h close is above its VWAP.',
    instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }],
    timeframe: '15m',
    entryConditions: [
      rule('trend-4h', series('EMA', { period: 50 }, '4h'), 'GREATER_THAN', series('EMA', { period: 200 }, '4h')),
      rule('vwap-1h', series('PRICE', undefined, '1h'), 'GREATER_THAN', series('SESSION_VWAP', undefined, '1h')),
      rule('pullback', series('RSI', { period: 14 }), 'CROSSES_ABOVE', 38),
    ],
    exitConditions: [rule('trend-break', series('EMA', { period: 50 }, '1h'), 'CROSSES_BELOW', series('EMA', { period: 200 }, '1h'))],
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 35 },
    riskParameters: {
      stopLossPercentage: 2.2, maxDailyDrawdownPct: 5,
      takeProfitLadder: [
        { targetPercentage: 2.5, allocationPercentage: 50, moveToBreakEven: true },
        { targetPercentage: 5, allocationPercentage: 30 },
        { targetPercentage: 8.5, allocationPercentage: 20 },
      ],
    },
    filters: [{ sessions: ['LONDON', 'NEW_YORK'], daysOfWeek: [1, 2, 3, 4, 5] }],
  },
  bollinger_squeeze: {
    name: 'Two-Sided Squeeze Breakout',
    description: 'Waits for the Bollinger Bands to sit inside the Keltner Channel, then trades the break in either direction.',
    instruments: [{ symbol: 'ETH/USDT', assetClass: 'CRYPTO' }],
    timeframe: '1h',
    entryConditions: [
      rule('squeeze-top', series('BOLLINGER_UPPER', { period: 20, multiplier: 2 }, undefined, 1), 'LESS_THAN', series('KELTNER_UPPER', { period: 20, multiplier: 1.5 }, undefined, 1)),
      rule('squeeze-bottom', series('BOLLINGER_LOWER', { period: 20, multiplier: 2 }, undefined, 1), 'GREATER_THAN', series('KELTNER_LOWER', { period: 20, multiplier: 1.5 }, undefined, 1)),
      rule('break-up', price, 'GREATER_THAN', series('BOLLINGER_UPPER', { period: 20, multiplier: 2 })),
    ],
    exitConditions: [rule('middle', price, 'CROSSES_BELOW', series('BOLLINGER_MIDDLE', { period: 20 }))],
    oppositeSide: {
      entryConditions: [
        rule('short-squeeze-top', series('BOLLINGER_UPPER', { period: 20, multiplier: 2 }, undefined, 1), 'LESS_THAN', series('KELTNER_UPPER', { period: 20, multiplier: 1.5 }, undefined, 1)),
        rule('short-squeeze-bottom', series('BOLLINGER_LOWER', { period: 20, multiplier: 2 }, undefined, 1), 'GREATER_THAN', series('KELTNER_LOWER', { period: 20, multiplier: 1.5 }, undefined, 1)),
        rule('break-down', price, 'LESS_THAN', series('BOLLINGER_LOWER', { period: 20, multiplier: 2 })),
      ],
      exitConditions: [rule('short-middle', price, 'CROSSES_ABOVE', series('BOLLINGER_MIDDLE', { period: 20 }))],
    },
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'VOLATILITY_RISK_PCT', quantityValue: 1 },
    riskParameters: { stopLossAtrMultiple: 1.5, takeProfitRMultiple: 3 },
  },
  supertrend_reversal: {
    name: 'Always-In Supertrend with ADX',
    description: 'Follows Supertrend flips in both directions when ADX shows a trend, with a trailing ATR stop.',
    instruments: [{ symbol: 'SOL/USDT', assetClass: 'CRYPTO' }],
    timeframe: '1h',
    entryConditions: [
      rule('flip-up', price, 'CROSSES_ABOVE', series('SUPERTREND', { period: 10, multiplier: 3 })),
      rule('trend', series('ADX', { period: 14 }), 'GREATER_THAN', 20),
    ],
    oppositeSide: {
      entryConditions: [
        rule('flip-down', price, 'CROSSES_BELOW', series('SUPERTREND', { period: 10, multiplier: 3 })),
        rule('short-trend', series('ADX', { period: 14 }), 'GREATER_THAN', 20),
      ],
    },
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 40 },
    riskParameters: { stopLossAtrMultiple: 2.5, trailingStopAtrMultiple: 3 },
  },
  zscore_reversion: {
    name: 'Z-Score Mean Reversion',
    description: 'Buys a close more than two standard deviations below its average while the market is ranging.',
    instruments: [{ symbol: 'ETH/USDT', assetClass: 'CRYPTO' }],
    timeframe: '15m',
    entryConditions: [
      rule('stretched', series('ZSCORE', { period: 50 }), 'LESS_THAN', -2.1),
      rule('ranging', series('CHOPPINESS', { period: 14 }), 'GREATER_THAN', 50),
    ],
    exitConditions: [rule('mean', series('ZSCORE', { period: 50 }), 'GREATER_THAN_OR_EQUAL', 0)],
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 30 },
    riskParameters: { stopLossPercentage: 2.5 },
  },
  volatility_breakout: {
    name: 'Volatility Expansion Breakout',
    description: 'Buys a 20-bar high when the bands were unusually narrow, with a chandelier exit.',
    instruments: [{ symbol: 'SOL/USDT', assetClass: 'CRYPTO' }],
    timeframe: '1h',
    entryConditions: [
      rule('quiet', series('BOLLINGER_WIDTH_PERCENTILE', { period: 20, multiplier: 2, lookback: 100 }, undefined, 1), 'LESS_THAN', 30),
      rule('breakout', price, 'CROSSES_ABOVE', series('DONCHIAN_HIGH', { period: 20 })),
    ],
    exitConditions: [rule('chandelier', price, 'CROSSES_BELOW', series('CHANDELIER_LONG', { period: 22, multiplier: 3 }))],
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'VOLATILITY_RISK_PCT', quantityValue: 1 },
    riskParameters: { stopLossAtrMultiple: 2 },
  },
  scored_momentum: {
    name: 'Scored Momentum Entry',
    description: 'Needs the EMA trend and any two of three confirmations before it buys.',
    instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }],
    timeframe: '15m',
    entryConditions: [
      rule('trend', series('EMA', { period: 20 }), 'GREATER_THAN', series('EMA', { period: 100 }), { required: true }),
      rule('money-flow', series('MFI', { period: 14 }), 'GREATER_THAN', 55),
      rule('volume', series('VOLUME'), 'GREATER_THAN', series('VOLUME_SMA', { period: 20, factor: 1.5 })),
      rule('macd', series('MACD_HISTOGRAM', { fast: 12, slow: 26, signal: 9 }), 'CROSSES_ABOVE', 0),
    ],
    exitConditions: [rule('lost-trend', series('EMA', { period: 20 }), 'CROSSES_BELOW', series('EMA', { period: 100 }))],
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 25 },
    riskParameters: { stopLossAtrMultiple: 2, takeProfitRMultiple: 2 },
    logicGates: [{ id: 'score', operator: 'WEIGHTED_SCORE', threshold: 2 }],
  },
  golden_cross: {
    name: '50/200 EMA Golden Cross',
    description: 'Buys when the 50 EMA crosses above the 200 EMA and leaves on an RSI extreme.',
    instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }],
    timeframe: '1h',
    entryConditions: [rule('cross', series('EMA', { period: 50 }), 'CROSSES_ABOVE', series('EMA', { period: 200 }))],
    exitConditions: [rule('overbought', series('RSI', { period: 14 }), 'GREATER_THAN', 75)],
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 50 },
    riskParameters: { stopLossPercentage: 3, takeProfitPercentage: 6, trailingStopPercentage: 1.5 },
  },
  rsi_oversold: {
    name: 'RSI Oversold Scalper',
    description: 'Buys a 5m RSI recovery from below 28.',
    instruments: [{ symbol: 'ETH/USDT', assetClass: 'CRYPTO' }],
    timeframe: '5m',
    entryConditions: [rule('oversold', series('RSI', { period: 14 }), 'CROSSES_ABOVE', 28)],
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 25 },
    riskParameters: { stopLossPercentage: 1.5, takeProfitPercentage: 4 },
  },
} satisfies Record<string, StrategyDSL>

export type BuilderPresetId = keyof typeof builderPresets

export function builderPreset(id: string): StrategyDSL | undefined {
  return Object.hasOwn(builderPresets, id) ? builderPresets[id as BuilderPresetId] : undefined
}
