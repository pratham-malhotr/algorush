import type { Condition, Indicator, RiskParameters, StrategyDSL, Timeframe } from "../types/strategy"

export interface BenchmarkStrategyItem {
  id: string;
  name: string;
  category: "Trend Following" | "Mean Reversion" | "Breakout & Squeeze" | "Order Flow & VWAP" | "Multi-Timeframe" | "Risk-Managed";
  symbol: string;
  timeframe: "1m" | "5m" | "15m" | "1h" | "4h" | "1d";
  description: string;
  leverage: number;
  strategyDSL: StrategyDSL;
}

const SYMBOLS = ["BTC/USDT", "ETH/USDT", "SOL/USDT", "BNB/USDT", "AVAX/USDT", "LINK/USDT", "NEAR/USDT", "ARB/USDT", "DOGE/USDT", "OP/USDT"]

// Helper to quickly build compliant StrategyDSL objects
function makeDsl(
  name: string,
  symbol: string,
  timeframe: string,
  entryConds: any[],
  exitConds: any[],
  leverage: number,
  sl: number,
  tp: number,
  isShort: boolean = false,
  allocation: number = 40
): StrategyDSL {
  return {
    name,
    description: name,
    instruments: [{ symbol, assetClass: "CRYPTO" }],
    timeframe: timeframe as any,
    entryConditions: entryConds.map((c, i) => ({
      id: `entry-${i + 1}`,
      left: typeof c.left === 'string' ? { type: c.left, parameters: c.leftParams } : c.left,
      comparator: c.comp,
      right: typeof c.right === 'string' ? { type: c.right, parameters: c.rightParams } : c.right,
      logicalOperator: "AND",
      label: c.label
    })),
    exitConditions: exitConds.map((c, i) => ({
      id: `exit-${i + 1}`,
      left: typeof c.left === 'string' ? { type: c.left, parameters: c.leftParams } : c.left,
      comparator: c.comp,
      right: typeof c.right === 'string' ? { type: c.right, parameters: c.rightParams } : c.right,
      logicalOperator: "OR",
      label: c.label
    })),
    action: {
      type: isShort ? "SELL" : "BUY",
      orderType: "MARKET",
      quantityType: "PERCENT_OF_ACCOUNT",
      quantityValue: allocation,
      leverage: leverage
    },
    riskParameters: {
      stopLossPercentage: sl,
      takeProfitPercentage: tp,
      leverage: leverage
    }
  }
}

type Rule = [Indicator, Condition["comparator"], Indicator | number]

interface Definition {
  entry: Rule[]
  exit: Rule[]
  risk: RiskParameters
  opposite?: { entry: Rule[]; exit: Rule[] }
  short?: boolean
  leverage?: number
  allocation?: number
  /** Sizes each trade so that the stop loses this share of the account. */
  riskSizedPct?: number
}

const conditions = (rules: Rule[], prefix: string, logicalOperator: "AND" | "OR"): Condition[] =>
  rules.map(([left, comparator, right], index) => ({ id: `${prefix}-${index + 1}`, left, comparator, right, logicalOperator }))

function define(
  id: string, name: string, category: BenchmarkStrategyItem["category"], symbol: string, timeframe: BenchmarkStrategyItem["timeframe"], description: string,
  { entry, exit, risk, opposite, short, leverage = 1, allocation = 40, riskSizedPct }: Definition,
): BenchmarkStrategyItem {
  return {
    id, name, category, symbol, timeframe, description, leverage,
    strategyDSL: {
      name, description, timeframe: timeframe satisfies Timeframe,
      instruments: [{ symbol, assetClass: "CRYPTO" }],
      entryConditions: conditions(entry, "entry", "AND"),
      exitConditions: conditions(exit, "exit", "OR"),
      ...(opposite ? { oppositeSide: { entryConditions: conditions(opposite.entry, "opposite-entry", "AND"), exitConditions: conditions(opposite.exit, "opposite-exit", "OR") } } : {}),
      action: {
        type: short ? "SELL" : "BUY", orderType: "MARKET", leverage,
        ...(riskSizedPct ? { quantityType: "VOLATILITY_RISK_PCT", quantityValue: riskSizedPct } : { quantityType: "PERCENT_OF_ACCOUNT", quantityValue: allocation }),
      },
      riskParameters: risk,
    },
  }
}

// 1. Trend Following Strategies (20 items: 1 to 20)
const TREND_STRATEGIES: BenchmarkStrategyItem[] = [
  {
    id: "strat-001",
    name: "Golden Cross 50/200 EMA",
    category: "Trend Following",
    symbol: "BTC/USDT",
    timeframe: "1h",
    description: "Captures institutional macro uptrends when 50 EMA crosses above 200 EMA.",
    leverage: 5,
    strategyDSL: makeDsl(
      "Golden Cross 50/200 EMA", "BTC/USDT", "1h",
      [{ left: "EMA", leftParams: { period: 50 }, comp: "CROSSES_ABOVE", right: "EMA", rightParams: { period: 200 }, label: "50 EMA > 200 EMA" }],
      [{ left: "EMA", leftParams: { period: 50 }, comp: "CROSSES_BELOW", right: "EMA", rightParams: { period: 200 }, label: "50 EMA < 200 EMA" }],
      5, 3.0, 8.0
    )
  },
  {
    id: "strat-002",
    name: "Death Cross 50/200 EMA Short",
    category: "Trend Following",
    symbol: "BTC/USDT",
    timeframe: "1h",
    description: "Macro trend short fader when 50 EMA drops below 200 EMA with 3x leverage.",
    leverage: 3,
    strategyDSL: makeDsl(
      "Death Cross 50/200 EMA Short", "BTC/USDT", "1h",
      [{ left: "EMA", leftParams: { period: 50 }, comp: "CROSSES_BELOW", right: "EMA", rightParams: { period: 200 }, label: "50 EMA < 200 EMA" }],
      [{ left: "EMA", leftParams: { period: 50 }, comp: "CROSSES_ABOVE", right: "EMA", rightParams: { period: 200 }, label: "50 EMA > 200 EMA" }],
      3, 3.5, 9.0, true
    )
  },
  {
    id: "strat-003",
    name: "Triple EMA Dynamic Ribbon (9/21/55)",
    category: "Trend Following",
    symbol: "ETH/USDT",
    timeframe: "15m",
    description: "Fast trend alignment across 9, 21, and 55 exponential moving averages.",
    leverage: 7,
    strategyDSL: makeDsl(
      "Triple EMA Dynamic Ribbon", "ETH/USDT", "15m",
      [
        { left: "EMA", leftParams: { period: 9 }, comp: "CROSSES_ABOVE", right: "EMA", rightParams: { period: 21 }, label: "9 EMA > 21 EMA" },
        { left: "EMA", leftParams: { period: 21 }, comp: "GREATER_THAN", right: "EMA", rightParams: { period: 55 }, label: "21 EMA > 55 EMA" }
      ],
      [{ left: "EMA", leftParams: { period: 9 }, comp: "CROSSES_BELOW", right: "EMA", rightParams: { period: 21 }, label: "9 EMA < 21 EMA" }],
      7, 2.2, 5.5
    )
  },
  {
    id: "strat-004",
    name: "MACD Signal Line Crossover",
    category: "Trend Following",
    symbol: "SOL/USDT",
    timeframe: "15m",
    description: "Momentum acceleration trigger when MACD line crosses above 9-period Signal.",
    leverage: 8,
    strategyDSL: makeDsl(
      "MACD Signal Line Crossover", "SOL/USDT", "15m",
      [{ left: "MACD", comp: "CROSSES_ABOVE", right: "MACD_SIGNAL", label: "MACD > Signal" }],
      [{ left: "MACD", comp: "CROSSES_BELOW", right: "MACD_SIGNAL", label: "MACD < Signal" }],
      8, 2.5, 6.0
    )
  },
  {
    id: "strat-005",
    name: "Supertrend 1H Bullish Momentum",
    category: "Trend Following",
    symbol: "BTC/USDT",
    timeframe: "1h",
    description: "Institutional ATR volatility-band trend follower tracking ATR multiplier 3.0.",
    leverage: 6,
    strategyDSL: makeDsl(
      "Supertrend 1H Bullish Momentum", "BTC/USDT", "1h",
      [{ left: "PRICE", comp: "CROSSES_ABOVE", right: "SUPERTREND", label: "Price > Supertrend" }],
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "SUPERTREND", label: "Price < Supertrend" }],
      6, 2.8, 7.0
    )
  },
  {
    id: "strat-006",
    name: "Hull MA Directional Trend Surge",
    category: "Trend Following",
    symbol: "ETH/USDT",
    timeframe: "15m",
    description: "Ultra-low-lag weighted moving average catching sharp intraday directional turns.",
    leverage: 10,
    strategyDSL: makeDsl(
      "Hull MA Directional Trend Surge", "ETH/USDT", "15m",
      [{ left: "HMA", leftParams: { period: 16 }, comp: "CROSSES_ABOVE", right: "HMA", rightParams: { period: 32 }, label: "16 HMA > 32 HMA" }],
      [{ left: "HMA", leftParams: { period: 16 }, comp: "CROSSES_BELOW", right: "HMA", rightParams: { period: 32 }, label: "16 HMA < 32 HMA" }],
      10, 2.0, 5.0
    )
  },
  {
    id: "strat-007",
    name: "SMA 200 Institutional Floor Bounce",
    category: "Trend Following",
    symbol: "BNB/USDT",
    timeframe: "4h",
    description: "Longs major dips when price re-tests and bounces above the 200 SMA on 4h.",
    leverage: 4,
    strategyDSL: makeDsl(
      "SMA 200 Institutional Floor Bounce", "BNB/USDT", "4h",
      [
        { left: "PRICE", comp: "GREATER_THAN", right: "SMA", rightParams: { period: 200 }, label: "Price > 200 SMA" },
        { left: "PRICE", comp: "CROSSES_ABOVE", right: "EMA", rightParams: { period: 21 }, label: "Price > 21 EMA" }
      ],
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "EMA", rightParams: { period: 21 }, label: "Price < 21 EMA" }],
      4, 3.5, 10.0
    )
  },
  {
    id: "strat-008",
    name: "EMA 20 Dynamic Support Scalper",
    category: "Trend Following",
    symbol: "SOL/USDT",
    timeframe: "5m",
    description: "High-frequency trend scalp entering on 20 EMA pullback touches.",
    leverage: 12,
    strategyDSL: makeDsl(
      "EMA 20 Dynamic Support Scalper", "SOL/USDT", "5m",
      [{ left: "PRICE", comp: "CROSSES_ABOVE", right: "EMA", leftParams: {}, rightParams: { period: 20 }, label: "Price > 20 EMA" }],
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "EMA", leftParams: {}, rightParams: { period: 20 }, label: "Price < 20 EMA" }],
      12, 1.5, 3.5
    )
  },
  define("strat-009", "Linear Regression Slope Continuation", "Trend Following", "LINK/USDT", "1h", "Buys when the 50-candle regression slope turns up above the 89 EMA.", {
    entry: [[{ type: 'SLOPE', parameters: { period: 50 } }, 'CROSSES_ABOVE', 0], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 89 } }]],
    exit: [[{ type: 'SLOPE', parameters: { period: 50 } }, 'LESS_THAN', 0]],
    risk: { stopLossPercentage: 3, takeProfitPercentage: 7.5 },
    leverage: 5,
  }),
  define("strat-010", "Parabolic SAR Long", "Trend Following", "AVAX/USDT", "1h", "Buys when price moves above the Parabolic SAR and leaves when it falls back below.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'PSAR' }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'PSAR' }]],
    risk: { stopLossPercentage: 3.2, takeProfitPercentage: 7.2 },
    leverage: 5,
  }),
  define("strat-011", "Guppy Multiple Moving Average (GMMA)", "Trend Following", "BTC/USDT", "4h", "Buys when all six short-term EMAs are stacked above all six long-term EMAs.", {
    entry: [[{ type: 'EMA', parameters: { period: 3 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 5 } }], [{ type: 'EMA', parameters: { period: 5 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 8 } }], [{ type: 'EMA', parameters: { period: 8 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 10 } }], [{ type: 'EMA', parameters: { period: 10 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 12 } }], [{ type: 'EMA', parameters: { period: 12 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 15 } }], [{ type: 'EMA', parameters: { period: 15 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 30 } }], [{ type: 'EMA', parameters: { period: 30 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 35 } }], [{ type: 'EMA', parameters: { period: 35 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 40 } }], [{ type: 'EMA', parameters: { period: 40 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 45 } }], [{ type: 'EMA', parameters: { period: 45 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 50 } }], [{ type: 'EMA', parameters: { period: 50 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 60 } }]],
    exit: [[{ type: 'EMA', parameters: { period: 15 } }, 'LESS_THAN', { type: 'EMA', parameters: { period: 30 } }]],
    risk: { stopLossPercentage: 4, takeProfitPercentage: 10 },
    leverage: 4,
  }),
  {
    id: "strat-012",
    name: "SMA 50 Trend Cross",
    category: "Trend Following",
    symbol: "ETH/USDT",
    timeframe: "1h",
    description: "Follows price as it crosses its 50-candle simple average.",
    leverage: 6,
    strategyDSL: makeDsl(
      "SMA 50 Trend Cross", "ETH/USDT", "1h",
      [{ left: "PRICE", comp: "CROSSES_ABOVE", right: "SMA", rightParams: { period: 50 }, label: "Price > Adaptive Trend" }],
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "SMA", rightParams: { period: 50 }, label: "Price < Adaptive Trend" }],
      6, 2.8, 6.5
    )
  },
  {
    id: "strat-013",
    name: "WMA 20/50 Weighted Trend Cross",
    category: "Trend Following",
    symbol: "NEAR/USDT",
    timeframe: "15m",
    description: "Follows the 20-candle weighted average as it crosses the 50-candle one.",
    leverage: 7,
    strategyDSL: makeDsl(
      "WMA 20/50 Weighted Trend Cross", "NEAR/USDT", "15m",
      [{ left: "WMA", leftParams: { period: 20 }, comp: "CROSSES_ABOVE", right: "WMA", rightParams: { period: 50 }, label: "ALMA Fast > Slow" }],
      [{ left: "WMA", leftParams: { period: 20 }, comp: "CROSSES_BELOW", right: "WMA", rightParams: { period: 50 }, label: "ALMA Fast < Slow" }],
      7, 2.5, 6.0
    )
  },
  define("strat-014", "DEMA Cross (10/30)", "Trend Following", "SOL/USDT", "5m", "Follows the 10-candle double EMA as it crosses the 30-candle one.", {
    entry: [[{ type: 'DEMA', parameters: { period: 10 } }, 'CROSSES_ABOVE', { type: 'DEMA', parameters: { period: 30 } }]],
    exit: [[{ type: 'DEMA', parameters: { period: 10 } }, 'CROSSES_BELOW', { type: 'DEMA', parameters: { period: 30 } }]],
    risk: { stopLossPercentage: 1.8, takeProfitPercentage: 4.5 },
    leverage: 10,
  }),
  define("strat-015", "EMA Ribbon Trend (20 to 100)", "Trend Following", "ARB/USDT", "15m", "Buys when six EMAs from 20 to 100 candles are stacked in order.", {
    entry: [[{ type: 'EMA', parameters: { period: 20 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 30 } }], [{ type: 'EMA', parameters: { period: 30 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 40 } }], [{ type: 'EMA', parameters: { period: 40 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 50 } }], [{ type: 'EMA', parameters: { period: 50 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 70 } }], [{ type: 'EMA', parameters: { period: 70 } }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 100 } }]],
    exit: [[{ type: 'EMA', parameters: { period: 20 } }, 'LESS_THAN', { type: 'EMA', parameters: { period: 50 } }]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 7 },
    leverage: 6,
  }),
  {
    id: "strat-016",
    name: "ADX Strong Trend Momentum Filter",
    category: "Trend Following",
    symbol: "OP/USDT",
    timeframe: "1h",
    description: "Trades EMA crossover only when ADX > 25, guaranteeing strong market regime.",
    leverage: 5,
    strategyDSL: makeDsl(
      "ADX Strong Trend Momentum Filter", "OP/USDT", "1h",
      [
        { left: "ADX", leftParams: { period: 14 }, comp: "GREATER_THAN", right: 25, label: "ADX > 25" },
        { left: "EMA", leftParams: { period: 21 }, comp: "CROSSES_ABOVE", right: "EMA", rightParams: { period: 55 }, label: "21 EMA > 55 EMA" }
      ],
      [{ left: "EMA", leftParams: { period: 21 }, comp: "CROSSES_BELOW", right: "EMA", rightParams: { period: 55 }, label: "21 EMA < 55 EMA" }],
      5, 3.0, 8.0
    )
  },
  define("strat-017", "Triple EMA (TEMA) Reversal Long", "Trend Following", "BTC/USDT", "15m", "Buys when price crosses above its fast-reacting 26-candle triple EMA.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'TEMA', parameters: { period: 26 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'TEMA', parameters: { period: 26 } }]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5.2 },
    leverage: 8,
  }),
  define("strat-018", "Choppiness-Filtered Trend Breakout", "Trend Following", "ETH/USDT", "1h", "Buys a cross above the 60 SMA only when the Choppiness Index shows a trending market.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'SMA', parameters: { period: 60 } }], [{ type: 'CHOPPINESS', parameters: { period: 14 } }, 'LESS_THAN', 50]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'SMA', parameters: { period: 60 } }]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 6.8 },
    leverage: 6,
  }),
  define("strat-019", "Directional Movement (+DI / -DI) Long", "Trend Following", "SOL/USDT", "1h", "Buys when +DI crosses above -DI while ADX confirms a trend.", {
    entry: [[{ type: 'PLUS_DI', parameters: { period: 14 } }, 'CROSSES_ABOVE', { type: 'MINUS_DI', parameters: { period: 14 } }], [{ type: 'ADX', parameters: { period: 14 } }, 'GREATER_THAN', 20]],
    exit: [[{ type: 'PLUS_DI', parameters: { period: 14 } }, 'CROSSES_BELOW', { type: 'MINUS_DI', parameters: { period: 14 } }]],
    risk: { stopLossPercentage: 2.6, takeProfitPercentage: 6.4 },
    leverage: 7,
  }),
  {
    id: "strat-020",
    name: "Stochastic Cross in an EMA Trend",
    category: "Trend Following",
    symbol: "LINK/USDT",
    timeframe: "15m",
    description: "Buys a stochastic cross while the 20 EMA is above the 50 EMA.",
    leverage: 8,
    strategyDSL: makeDsl(
      "Stochastic Cross in an EMA Trend", "LINK/USDT", "15m",
      [
        { left: "EMA", leftParams: { period: 20 }, comp: "GREATER_THAN", right: "EMA", rightParams: { period: 50 }, label: "20 EMA > 50 EMA" },
        { left: "STOCHASTIC_K", comp: "CROSSES_ABOVE", right: "STOCHASTIC_D", label: "Stoch Cross" }
      ],
      [{ left: "STOCHASTIC_K", comp: "CROSSES_BELOW", right: "STOCHASTIC_D", label: "Stoch Exit" }],
      8, 2.2, 5.6
    )
  }
]

// 2. Mean Reversion Strategies (20 items: 21 to 40)
const MEAN_REVERSION_STRATEGIES: BenchmarkStrategyItem[] = [
  {
    id: "strat-021",
    name: "Bollinger Band Lower 2-Sigma Bounce",
    category: "Mean Reversion",
    symbol: "BTC/USDT",
    timeframe: "15m",
    description: "Longs extreme 2-standard-deviation selloffs returning to the 20 SMA mean.",
    leverage: 6,
    strategyDSL: makeDsl(
      "Bollinger Lower 2-Sigma Bounce", "BTC/USDT", "15m",
      [{ left: "PRICE", comp: "CROSSES_ABOVE", right: "BOLLINGER_LOWER", label: "Price crosses above Lower BB" }],
      [{ left: "PRICE", comp: "CROSSES_ABOVE", right: "BOLLINGER_MIDDLE", label: "Take Profit at BB Middle" }],
      6, 2.5, 5.0
    )
  },
  {
    id: "strat-022",
    name: "Bollinger Band Upper Short Fader",
    category: "Mean Reversion",
    symbol: "ETH/USDT",
    timeframe: "15m",
    description: "Fades overextended upper band exhaustion moves back to equilibrium.",
    leverage: 5,
    strategyDSL: makeDsl(
      "Bollinger Upper Short Fader", "ETH/USDT", "15m",
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "BOLLINGER_UPPER", label: "Price drops below Upper BB" }],
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "BOLLINGER_MIDDLE", label: "Cover at BB Middle" }],
      5, 2.8, 5.5, true
    )
  },
  define("strat-023", "RSI Deep Oversold Reversal (25)", "Mean Reversion", "SOL/USDT", "15m", "Buys when RSI climbs back above 25.", {
    entry: [[{ type: 'RSI', parameters: { period: 14 } }, 'CROSSES_ABOVE', 25]],
    exit: [[{ type: 'RSI', parameters: { period: 14 } }, 'GREATER_THAN', 65]],
    risk: { stopLossPercentage: 2.5, takeProfitPercentage: 6 },
    leverage: 7,
  }),
  define("strat-024", "RSI Overbought Fader (75)", "Mean Reversion", "DOGE/USDT", "15m", "Shorts when RSI falls back below 75.", {
    entry: [[{ type: 'RSI', parameters: { period: 14 } }, 'CROSSES_BELOW', 75]],
    exit: [[{ type: 'RSI', parameters: { period: 14 } }, 'LESS_THAN', 35]],
    risk: { stopLossPercentage: 3.5, takeProfitPercentage: 7 },
    leverage: 5,
  }),
  {
    id: "strat-025",
    name: "Stochastic %K / %D Oversold Cross",
    category: "Mean Reversion",
    symbol: "AVAX/USDT",
    timeframe: "15m",
    description: "Fast oscillator crossover in deep oversold territory (< 20) with target 80.",
    leverage: 8,
    strategyDSL: makeDsl(
      "Stochastic Oversold Cross", "AVAX/USDT", "15m",
      [
        { left: "STOCHASTIC_K", comp: "LESS_THAN", right: 20, label: "Stoch < 20" },
        { left: "STOCHASTIC_K", comp: "CROSSES_ABOVE", right: "STOCHASTIC_D", label: "%K crosses %D" }
      ],
      [{ left: "STOCHASTIC_K", comp: "GREATER_THAN", right: 80, label: "Stoch > 80" }],
      8, 2.2, 5.5
    )
  },
  define("strat-026", "CCI Extreme Oversold Dip Buyer (-150)", "Mean Reversion", "NEAR/USDT", "1h", "Buys when CCI climbs back above -150.", {
    entry: [[{ type: 'CCI', parameters: { period: 20 } }, 'CROSSES_ABOVE', -150]],
    exit: [[{ type: 'CCI', parameters: { period: 20 } }, 'GREATER_THAN', 100]],
    risk: { stopLossPercentage: 3, takeProfitPercentage: 7 },
    leverage: 6,
  }),
  define("strat-027", "Williams %R Oversold (-85)", "Mean Reversion", "LINK/USDT", "15m", "Buys when Williams %R climbs back above -85.", {
    entry: [[{ type: 'WILLIAMS_R', parameters: { period: 14 } }, 'CROSSES_ABOVE', -85]],
    exit: [[{ type: 'WILLIAMS_R', parameters: { period: 14 } }, 'GREATER_THAN', -20]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5 },
    leverage: 8,
  }),
  define("strat-028", "RSI(2) Pullback Above the 200 SMA", "Mean Reversion", "ETH/USDT", "5m", "Buys a two-period RSI below 10 while price is above its 200 SMA.", {
    entry: [[{ type: 'RSI', parameters: { period: 2 } }, 'LESS_THAN', 10], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'SMA', parameters: { period: 200 } }]],
    exit: [[{ type: 'RSI', parameters: { period: 2 } }, 'GREATER_THAN', 75]],
    risk: { stopLossPercentage: 1.5, takeProfitPercentage: 3.8 },
    leverage: 10,
  }),
  define("strat-029", "Money Flow Index (MFI) Reversal", "Mean Reversion", "BTC/USDT", "1h", "Buys when the volume-weighted Money Flow Index climbs back above 20.", {
    entry: [[{ type: 'MFI', parameters: { period: 14 } }, 'CROSSES_ABOVE', 20]],
    exit: [[{ type: 'MFI', parameters: { period: 14 } }, 'GREATER_THAN', 75]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 7.5 },
    leverage: 5,
  }),
  define("strat-030", "Keltner Channel Reversal Long", "Mean Reversion", "BNB/USDT", "15m", "Buys a close back inside the lower Keltner Channel and leaves at its middle.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'KELTNER_LOWER', parameters: { period: 20, multiplier: 2 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'KELTNER_MIDDLE', parameters: { period: 20, multiplier: 2 } }]],
    risk: { stopLossPercentage: 2.2, takeProfitPercentage: 5.5 },
    leverage: 7,
  }),
  define("strat-031", "Rate of Change Exhaustion Rebound", "Mean Reversion", "SOL/USDT", "15m", "Buys when the 12-candle price change recovers above -3%.", {
    entry: [[{ type: 'CHANGE_PCT', parameters: { period: 12 } }, 'CROSSES_ABOVE', -3]],
    exit: [[{ type: 'CHANGE_PCT', parameters: { period: 12 } }, 'GREATER_THAN', 3]],
    risk: { stopLossPercentage: 2.4, takeProfitPercentage: 5.8 },
    leverage: 8,
  }),
  {
    id: "strat-032",
    name: "RSI(13) Cycle Reversal",
    category: "Mean Reversion",
    symbol: "ARB/USDT",
    timeframe: "1h",
    description: "Buys when the 13-period RSI climbs back above 30.",
    leverage: 6,
    strategyDSL: makeDsl(
      "RSI(13) Cycle Reversal", "ARB/USDT", "1h",
      [{ left: "RSI", leftParams: { period: 13 }, comp: "CROSSES_ABOVE", right: 30, label: "DeMarker > 0.30" }],
      [{ left: "RSI", leftParams: { period: 13 }, comp: "GREATER_THAN", right: 70, label: "DeMarker > 0.70" }],
      6, 2.8, 6.8
    )
  },
  define("strat-033", "RSI Bullish Divergence Reversal", "Mean Reversion", "OP/USDT", "1h", "Buys when price makes a lower low but RSI makes a higher low.", {
    entry: [[{ type: 'RSI_DIVERGENCE', parameters: { period: 14, lookback: 30 } }, 'EQUAL', 1]],
    exit: [[{ type: 'RSI', parameters: { period: 14 } }, 'GREATER_THAN', 65]],
    risk: { stopLossPercentage: 3, takeProfitPercentage: 7.2 },
    leverage: 6,
  }),
  define("strat-034", "Envelope Percentage Band Bounce (3%)", "Mean Reversion", "ETH/USDT", "15m", "Buys a recovery from 3% below the 20 SMA and leaves at the average.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'SMA', parameters: { period: 20, factor: 0.97 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'SMA', parameters: { period: 20 } }]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 4.8 },
    leverage: 8,
  }),
  {
    id: "strat-035",
    name: "Fast RSI(10) Reversal",
    category: "Mean Reversion",
    symbol: "BTC/USDT",
    timeframe: "15m",
    description: "Buys when the 10-period RSI climbs back above 30.",
    leverage: 7,
    strategyDSL: makeDsl(
      "Fast RSI(10) Reversal", "BTC/USDT", "15m",
      [{ left: "RSI", leftParams: { period: 10 }, comp: "CROSSES_ABOVE", right: 30, label: "RVI crosses 30" }],
      [{ left: "RSI", leftParams: { period: 10 }, comp: "GREATER_THAN", right: 68, label: "RVI > 68" }],
      7, 2.4, 5.6
    )
  },
  define("strat-036", "MACD Cross Below Zero", "Mean Reversion", "SOL/USDT", "15m", "Buys a MACD signal cross while MACD is still negative.", {
    entry: [[{ type: 'MACD' }, 'CROSSES_ABOVE', { type: 'MACD_SIGNAL' }], [{ type: 'MACD' }, 'LESS_THAN', 0]],
    exit: [[{ type: 'MACD' }, 'CROSSES_BELOW', { type: 'MACD_SIGNAL' }]],
    risk: { stopLossPercentage: 2.2, takeProfitPercentage: 5.4 },
    leverage: 9,
  }),
  {
    id: "strat-037",
    name: "Deep RSI Bounce (25)",
    category: "Mean Reversion",
    symbol: "LINK/USDT",
    timeframe: "1h",
    description: "Buys when the hourly RSI climbs back above 25.",
    leverage: 6,
    strategyDSL: makeDsl(
      "Deep RSI Bounce (25)", "LINK/USDT", "1h",
      [{ left: "RSI", leftParams: { period: 14 }, comp: "CROSSES_ABOVE", right: 25, label: "CMO crosses -50" }],
      [{ left: "RSI", leftParams: { period: 14 }, comp: "GREATER_THAN", right: 65, label: "CMO > +50" }],
      6, 2.8, 7.0
    )
  },
  define("strat-038", "Stochastic RSI Cycle Reversal", "Mean Reversion", "NEAR/USDT", "15m", "Buys when Stochastic RSI climbs back above 15.", {
    entry: [[{ type: 'STOCH_RSI_K' }, 'CROSSES_ABOVE', 15]],
    exit: [[{ type: 'STOCH_RSI_K' }, 'GREATER_THAN', 85]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5 },
    leverage: 8,
  }),
  {
    id: "strat-039",
    name: "SMA 21 Reclaim",
    category: "Mean Reversion",
    symbol: "BNB/USDT",
    timeframe: "1h",
    description: "Buys when price closes back above its 21-candle average.",
    leverage: 5,
    strategyDSL: makeDsl(
      "SMA 21 Reclaim", "BNB/USDT", "1h",
      [{ left: "PRICE", comp: "CROSSES_ABOVE", right: "SMA", rightParams: { period: 21 }, label: "DPO Cycle Bottom" }],
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "SMA", rightParams: { period: 21 }, label: "DPO Cycle Top" }],
      5, 3.0, 6.8
    )
  },
  {
    id: "strat-040",
    name: "RSI 32/68 Band Bounce",
    category: "Mean Reversion",
    symbol: "BTC/USDT",
    timeframe: "15m",
    description: "Buys when RSI climbs back above 32 and leaves above 68.",
    leverage: 7,
    strategyDSL: makeDsl(
      "RSI 32/68 Band Bounce", "BTC/USDT", "15m",
      [{ left: "RSI", leftParams: { period: 14 }, comp: "CROSSES_ABOVE", right: 32, label: "RSI crosses Band Bottom" }],
      [{ left: "RSI", leftParams: { period: 14 }, comp: "GREATER_THAN", right: 68, label: "RSI crosses Band Top" }],
      7, 2.5, 6.0
    )
  }
]

// 3. Breakout & Volatility Squeeze Strategies (15 items: 41 to 55)
const BREAKOUT_STRATEGIES: BenchmarkStrategyItem[] = [
  define("strat-041", "Donchian 20-Day Turtle Breakout", "Breakout & Squeeze", "BTC/USDT", "1d", "Buys a new 20-day high and leaves at a 10-day low, with a stop two ATRs away.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'DONCHIAN_HIGH', parameters: { period: 20 } }]],
    exit: [[{ type: 'PRICE' }, 'LESS_THAN', { type: 'DONCHIAN_LOW', parameters: { period: 10 } }]],
    risk: { stopLossAtrMultiple: 2 },
    allocation: 100,
  }),
  define("strat-042", "Bollinger-Keltner Volatility Squeeze", "Breakout & Squeeze", "ETH/USDT", "1h", "Waits for the Bollinger Bands to sit inside the Keltner Channel, then buys the upward break.", {
    entry: [[{ type: 'BOLLINGER_UPPER', offset: 1, parameters: { period: 20, multiplier: 2 } }, 'LESS_THAN', { type: 'KELTNER_UPPER', offset: 1, parameters: { period: 20, multiplier: 1.5 } }], [{ type: 'BOLLINGER_LOWER', offset: 1, parameters: { period: 20, multiplier: 2 } }, 'GREATER_THAN', { type: 'KELTNER_LOWER', offset: 1, parameters: { period: 20, multiplier: 1.5 } }], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'BOLLINGER_UPPER', parameters: { period: 20, multiplier: 2 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'BOLLINGER_MIDDLE', parameters: { period: 20, multiplier: 2 } }]],
    risk: { stopLossPercentage: 2.6, takeProfitPercentage: 7 },
    leverage: 7,
  }),
  define("strat-043", "ATR Expansion Volatility Breakout", "Breakout & Squeeze", "SOL/USDT", "15m", "Buys a cross above the 20 EMA when ATR is 30% larger than ten candles ago.", {
    entry: [[{ type: 'ATR', parameters: { period: 14 } }, 'GREATER_THAN', { type: 'ATR', offset: 10, parameters: { period: 14, factor: 1.3 } }], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 20 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 20 } }]],
    risk: { stopLossPercentage: 2.2, takeProfitPercentage: 6 },
    leverage: 8,
  }),
  {
    id: "strat-044",
    name: "15m Upper Band Breakout",
    category: "Breakout & Squeeze",
    symbol: "BTC/USDT",
    timeframe: "15m",
    description: "Buys a close above the upper Bollinger Band on 15m candles.",
    leverage: 6,
    strategyDSL: makeDsl(
      "15m Upper Band Breakout", "BTC/USDT", "15m",
      [{ left: "PRICE", comp: "CROSSES_ABOVE", right: "BOLLINGER_UPPER", label: "Breakout of Session High" }],
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "BOLLINGER_MIDDLE", label: "Session Midpoint Exit" }],
      6, 2.5, 6.5
    )
  },
  define("strat-045", "Volume Spike 2.5x Breakout", "Breakout & Squeeze", "DOGE/USDT", "15m", "Buys a cross above the 20 EMA when volume is 2.5 times its average.", {
    entry: [[{ type: 'VOLUME' }, 'GREATER_THAN', { type: 'VOLUME_SMA', parameters: { period: 20, factor: 2.5 } }], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 20 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 20 } }]],
    risk: { stopLossPercentage: 3, takeProfitPercentage: 8 },
    leverage: 7,
  }),
  define("strat-046", "Bollinger Bandwidth Expansion Surge", "Breakout & Squeeze", "LINK/USDT", "1h", "Buys a break of the upper band when band width has grown 20% in five candles.", {
    entry: [[{ type: 'BOLLINGER_WIDTH', parameters: { period: 20, multiplier: 2 } }, 'GREATER_THAN', { type: 'BOLLINGER_WIDTH', offset: 5, parameters: { period: 20, multiplier: 2, factor: 1.2 } }], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'BOLLINGER_UPPER', parameters: { period: 20, multiplier: 2 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'BOLLINGER_MIDDLE', parameters: { period: 20, multiplier: 2 } }]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 7.2 },
    leverage: 6,
  }),
  define("strat-047", "52-Week High Breakout", "Breakout & Squeeze", "SOL/USDT", "4h", "Buys a 4h close above the highest daily price of the past 52 weeks.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'DONCHIAN_HIGH', timeframe: '1d', parameters: { period: 364 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'SMA', parameters: { period: 100 } }]],
    risk: { stopLossPercentage: 3.5, takeProfitPercentage: 12 },
    leverage: 5,
  }),
  define("strat-048", "Consolidating Range Breakout", "Breakout & Squeeze", "AVAX/USDT", "1h", "Buys a 20-candle high after the Choppiness Index showed a sideways market.", {
    entry: [[{ type: 'CHOPPINESS', offset: 1, parameters: { period: 14 } }, 'GREATER_THAN', 55], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'DONCHIAN_HIGH', parameters: { period: 20 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 30 } }]],
    risk: { stopLossPercentage: 2.5, takeProfitPercentage: 6.5 },
    leverage: 7,
  }),
  define("strat-049", "24-Hour High Breakout", "Breakout & Squeeze", "BTC/USDT", "1h", "Buys an hourly close above the high of the previous 24 hours.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'DONCHIAN_HIGH', parameters: { period: 24 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 24 } }]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 7 },
    leverage: 5,
  }),
  define("strat-050", "16-Candle High Breakout with Volume", "Breakout & Squeeze", "ETH/USDT", "15m", "Buys a new 16-candle high on above-average volume.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'DONCHIAN_HIGH', parameters: { period: 16 } }], [{ type: 'VOLUME' }, 'GREATER_THAN', { type: 'VOLUME_SMA', parameters: { period: 20, factor: 1.5 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 16 } }]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5.5 },
    leverage: 8,
  }),
  define("strat-051", "Standard Deviation 3-Sigma Surge Long", "Breakout & Squeeze", "NEAR/USDT", "15m", "Buys a close more than three standard deviations above the 20-candle average.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'BOLLINGER_UPPER', parameters: { period: 20, multiplier: 3 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'BOLLINGER_MIDDLE', parameters: { period: 20 } }]],
    risk: { stopLossPercentage: 2.2, takeProfitPercentage: 6.2 },
    leverage: 8,
  }),
  define("strat-052", "Low-Volatility 7-Candle Breakout", "Breakout & Squeeze", "OP/USDT", "1h", "Buys a 7-candle high when ATR was in the lowest quarter of its recent range.", {
    entry: [[{ type: 'ATR_PERCENTILE', offset: 1, parameters: { period: 7, lookback: 100 } }, 'LESS_THAN', 25], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'DONCHIAN_HIGH', parameters: { period: 7 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 20 } }]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 7.5 },
    leverage: 6,
  }),
  define("strat-053", "Inside Bar Breakout Momentum", "Breakout & Squeeze", "ARB/USDT", "15m", "Buys a close above the candle that contained the previous inside bar.", {
    entry: [[{ type: 'INSIDE_BAR', offset: 1 }, 'EQUAL', 1], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'PRICE', source: 'high', offset: 2 }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 15 } }]],
    risk: { stopLossPercentage: 2.5, takeProfitPercentage: 6 },
    leverage: 7,
  }),
  define("strat-054", "Keltner Upper Channel Runner", "Breakout & Squeeze", "BTC/USDT", "1h", "Buys a close above the upper Keltner Channel and holds until it falls below the middle.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'KELTNER_UPPER', parameters: { period: 20, multiplier: 2 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'KELTNER_MIDDLE', parameters: { period: 20, multiplier: 2 } }]],
    risk: { stopLossPercentage: 3, takeProfitPercentage: 8.5 },
    leverage: 5,
  }),
  define("strat-055", "ATR Percentile Breakout", "Breakout & Squeeze", "SOL/USDT", "15m", "Buys above the 25 EMA when ATR rises into the top 30% of its recent range.", {
    entry: [[{ type: 'ATR_PERCENTILE', parameters: { period: 14, lookback: 100 } }, 'CROSSES_ABOVE', 70], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 25 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 25 } }]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5.5 },
    leverage: 9,
  })
]

// 4. Order Flow, Microstructure & VWAP Strategies (15 items: 56 to 70)
const ORDER_FLOW_STRATEGIES: BenchmarkStrategyItem[] = [
  define("strat-056", "VWAP Deviation Bounce (1%)", "Order Flow & VWAP", "BTC/USDT", "15m", "Buys a recovery from 1% below the daily VWAP and leaves at the VWAP.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'VWAP', parameters: { factor: 0.99 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'VWAP' }]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5 },
    leverage: 8,
  }),
  define("strat-057", "On-Balance Volume (OBV) Trend Confirmation", "Order Flow & VWAP", "ETH/USDT", "1h", "Buys a cross above the 30 EMA while OBV is higher than 20 candles ago.", {
    entry: [[{ type: 'OBV' }, 'GREATER_THAN', { type: 'OBV', offset: 20 }], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 30 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 30 } }]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 7.2 },
    leverage: 6,
  }),
  define("strat-058", "Chaikin Money Flow (CMF > 0.15) Accumulation", "Order Flow & VWAP", "SOL/USDT", "1h", "Buys a cross above the 20 EMA when Chaikin Money Flow is above 0.15.", {
    entry: [[{ type: 'CMF', parameters: { period: 20 } }, 'GREATER_THAN', 0.15], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 20 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 20 } }]],
    risk: { stopLossPercentage: 2.5, takeProfitPercentage: 6.5 },
    leverage: 7,
  }),
  define("strat-059", "VWAP Reclaim with Volume", "Order Flow & VWAP", "LINK/USDT", "15m", "Buys a close back above the daily VWAP on 1.5 times average volume.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'VWAP' }], [{ type: 'VOLUME' }, 'GREATER_THAN', { type: 'VOLUME_SMA', parameters: { period: 20, factor: 1.5 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'VWAP' }]],
    risk: { stopLossPercentage: 2.2, takeProfitPercentage: 5.8 },
    leverage: 8,
  }),
  define("strat-060", "MACD Cross with Volume", "Order Flow & VWAP", "AVAX/USDT", "15m", "Buys a MACD signal cross on above-average volume.", {
    entry: [[{ type: 'MACD' }, 'CROSSES_ABOVE', { type: 'MACD_SIGNAL' }], [{ type: 'VOLUME' }, 'GREATER_THAN', { type: 'VOLUME_SMA', parameters: { period: 20 } }]],
    exit: [[{ type: 'MACD' }, 'CROSSES_BELOW', { type: 'MACD_SIGNAL' }]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5.2 },
    leverage: 9,
  }),
  define("strat-061", "EMA 13 Impulse with Volume", "Order Flow & VWAP", "BTC/USDT", "15m", "Buys a cross above the 13 EMA on 1.5 times average volume.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 13 } }], [{ type: 'VOLUME' }, 'GREATER_THAN', { type: 'VOLUME_SMA', parameters: { period: 20, factor: 1.5 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 13 } }]],
    risk: { stopLossPercentage: 2.4, takeProfitPercentage: 6 },
    leverage: 7,
  }),
  define("strat-062", "Low-Volatility EMA Advance", "Order Flow & VWAP", "ETH/USDT", "1h", "Buys a cross above the 20 EMA while ATR is in the lower part of its recent range.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 20 } }], [{ type: 'ATR_PERCENTILE', parameters: { period: 14, lookback: 100 } }, 'LESS_THAN', 40]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 20 } }]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 7 },
    leverage: 6,
  }),
  define("strat-063", "Volume Rate of Change (VROC) Surge", "Order Flow & VWAP", "NEAR/USDT", "15m", "Buys a cross above the 14 EMA when volume has doubled from 14 candles ago.", {
    entry: [[{ type: 'VOLUME' }, 'GREATER_THAN', { type: 'VOLUME', offset: 14, parameters: { factor: 2 } }], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 14 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 14 } }]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5.5 },
    leverage: 8,
  }),
  define("strat-064", "Quiet-Volume SMA 50 Trend", "Order Flow & VWAP", "BTC/USDT", "4h", "Buys a cross above the 50 SMA on below-average volume.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'SMA', parameters: { period: 50 } }], [{ type: 'VOLUME' }, 'LESS_THAN', { type: 'VOLUME_SMA', parameters: { period: 20 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'SMA', parameters: { period: 50 } }]],
    risk: { stopLossPercentage: 3.5, takeProfitPercentage: 10 },
    leverage: 4,
  }),
  define("strat-065", "High-Volume EMA Reclaim", "Order Flow & VWAP", "DOGE/USDT", "15m", "Buys a cross above the 20 EMA on above-average volume.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 20 } }], [{ type: 'VOLUME' }, 'GREATER_THAN', { type: 'VOLUME_SMA', parameters: { period: 20 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 20 } }]],
    risk: { stopLossPercentage: 3, takeProfitPercentage: 8 },
    leverage: 6,
  }),
  define("strat-066", "OBV and VWAP Confirmation", "Order Flow & VWAP", "SOL/USDT", "1h", "Buys a close above the daily VWAP while OBV is rising.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'VWAP' }], [{ type: 'OBV' }, 'GREATER_THAN', { type: 'OBV', offset: 10 }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'VWAP' }]],
    risk: { stopLossPercentage: 2.6, takeProfitPercentage: 6.8 },
    leverage: 7,
  }),
  define("strat-067", "Rising EMA 13 with RSI Strength", "Order Flow & VWAP", "ETH/USDT", "15m", "Buys when the 13 EMA is rising, price crosses above it and RSI is above 50.", {
    entry: [[{ type: 'EMA', parameters: { period: 13 } }, 'GREATER_THAN', { type: 'EMA', offset: 3, parameters: { period: 13 } }], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 13 } }], [{ type: 'RSI', parameters: { period: 14 } }, 'GREATER_THAN', 50]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 13 } }]],
    risk: { stopLossPercentage: 2.2, takeProfitPercentage: 5.6 },
    leverage: 8,
  }),
  define("strat-068", "UTC Session VWAP Rebound", "Order Flow & VWAP", "BTC/USDT", "5m", "Buys a 5m close back above the VWAP that restarts each UTC day.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'SESSION_VWAP' }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'SESSION_VWAP' }]],
    risk: { stopLossPercentage: 1.6, takeProfitPercentage: 4.2 },
    leverage: 10,
  }),
  {
    id: "strat-069",
    name: "Upper Band Rejection Short to VWAP",
    category: "Order Flow & VWAP",
    symbol: "SOL/USDT",
    timeframe: "15m",
    description: "Shorts a close back below the upper Bollinger Band and leaves below the daily VWAP.",
    leverage: 7,
    strategyDSL: makeDsl(
      "Upper Band Rejection Short to VWAP", "SOL/USDT", "15m",
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "BOLLINGER_UPPER", label: "Upper VWAP Band Exhaustion" }],
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "VWAP", label: "Cover at VWAP Baseline" }],
      7, 2.5, 5.5, true
    )
  },
  define("strat-070", "OBV Accumulation Surge", "Order Flow & VWAP", "BNB/USDT", "1h", "Buys a cross above the 40 EMA while OBV is higher than ten candles ago.", {
    entry: [[{ type: 'OBV' }, 'GREATER_THAN', { type: 'OBV', offset: 10 }], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 40 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 40 } }]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 7.2 },
    leverage: 5,
  })
]

// 5. Multi-Timeframe & Regime Filtered Strategies (15 items: 71 to 85)
const MULTI_TIMEFRAME_STRATEGIES: BenchmarkStrategyItem[] = [
  define("strat-071", "4H Macro Trend + 15M RSI Pullback", "Multi-Timeframe", "BTC/USDT", "15m", "Buys a 15m RSI recovery while the 4h close is above its 200 EMA.", {
    entry: [[{ type: 'PRICE', timeframe: '4h' }, 'GREATER_THAN', { type: 'EMA', timeframe: '4h', parameters: { period: 200 } }], [{ type: 'RSI', parameters: { period: 14 } }, 'CROSSES_ABOVE', 35]],
    exit: [[{ type: 'RSI', parameters: { period: 14 } }, 'GREATER_THAN', 70]],
    risk: { stopLossPercentage: 2.2, takeProfitPercentage: 6 },
    leverage: 8,
  }),
  define("strat-072", "Daily Regime (ADX > 25) + 1H MACD Trigger", "Multi-Timeframe", "ETH/USDT", "1h", "Buys an hourly MACD cross while the daily ADX is above 25.", {
    entry: [[{ type: 'ADX', timeframe: '1d', parameters: { period: 14 } }, 'GREATER_THAN', 25], [{ type: 'MACD' }, 'CROSSES_ABOVE', { type: 'MACD_SIGNAL' }]],
    exit: [[{ type: 'MACD' }, 'CROSSES_BELOW', { type: 'MACD_SIGNAL' }]],
    risk: { stopLossPercentage: 2.8, takeProfitPercentage: 7.5 },
    leverage: 6,
  }),
  define("strat-073", "Triple Screen (4h, 1h, 15m)", "Multi-Timeframe", "SOL/USDT", "15m", "Needs a rising 4h MACD histogram, a 1h stochastic dip and a 15m close above the prior high.", {
    entry: [[{ type: 'MACD_HISTOGRAM', timeframe: '4h' }, 'GREATER_THAN', { type: 'MACD_HISTOGRAM', timeframe: '4h', offset: 1 }], [{ type: 'STOCHASTIC_K', timeframe: '1h', parameters: { period: 14 } }, 'LESS_THAN', 40], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'PRICE', source: 'high', offset: 1 }]],
    exit: [[{ type: 'STOCHASTIC_K', timeframe: '1h', parameters: { period: 14 } }, 'GREATER_THAN', 80]],
    risk: { stopLossPercentage: 2.4, takeProfitPercentage: 6.8 },
    leverage: 7,
  }),
  define("strat-074", "Dual Timeframe Supertrend Alignment", "Multi-Timeframe", "AVAX/USDT", "15m", "Buys a 15m Supertrend flip while the 4h Supertrend is also bullish.", {
    entry: [[{ type: 'PRICE', timeframe: '4h' }, 'GREATER_THAN', { type: 'SUPERTREND', timeframe: '4h', parameters: { period: 10, multiplier: 3 } }], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'SUPERTREND', parameters: { period: 10, multiplier: 3 } }]],
    exit: [[{ type: 'PRICE' }, 'LESS_THAN', { type: 'SUPERTREND', parameters: { period: 10, multiplier: 3 } }]],
    risk: { stopLossPercentage: 2.5, takeProfitPercentage: 6.2 },
    leverage: 7,
  }),
  define("strat-075", "Multi-Timeframe Stochastic Confluence", "Multi-Timeframe", "LINK/USDT", "15m", "Buys a 15m stochastic cross while the 4h stochastic is also rising.", {
    entry: [[{ type: 'STOCHASTIC_K', timeframe: '4h', parameters: { period: 14 } }, 'GREATER_THAN', { type: 'STOCHASTIC_D', timeframe: '4h', parameters: { period: 14 } }], [{ type: 'STOCHASTIC_K', parameters: { period: 14 } }, 'CROSSES_ABOVE', { type: 'STOCHASTIC_D', parameters: { period: 14 } }]],
    exit: [[{ type: 'STOCHASTIC_K', parameters: { period: 14 } }, 'GREATER_THAN', 80]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5.4 },
    leverage: 8,
  }),
  define("strat-076", "Daily Trend + 15M VWAP Reclaim", "Multi-Timeframe", "BTC/USDT", "15m", "Buys a 15m close above the VWAP while the daily close is above its 20 EMA.", {
    entry: [[{ type: 'PRICE', timeframe: '1d' }, 'GREATER_THAN', { type: 'EMA', timeframe: '1d', parameters: { period: 20 } }], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'VWAP' }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'VWAP' }]],
    risk: { stopLossPercentage: 2, takeProfitPercentage: 5.5 },
    leverage: 8,
  }),
  {
    id: "strat-077",
    name: "Multi-Period Moving Average Matrix",
    category: "Multi-Timeframe",
    symbol: "ETH/USDT",
    timeframe: "1h",
    description: "Requires 10, 20, 50, 100, and 200 moving averages to be in strict bull order.",
    leverage: 5,
    strategyDSL: makeDsl(
      "MA Matrix Alignment", "ETH/USDT", "1h",
      [
        { left: "EMA", leftParams: { period: 10 }, comp: "GREATER_THAN", right: "EMA", rightParams: { period: 50 }, label: "10 EMA > 50 EMA" },
        { left: "EMA", leftParams: { period: 50 }, comp: "GREATER_THAN", right: "EMA", rightParams: { period: 200 }, label: "50 EMA > 200 EMA" }
      ],
      [{ left: "EMA", leftParams: { period: 10 }, comp: "LESS_THAN", right: "EMA", rightParams: { period: 50 }, label: "Trend Disruption" }],
      5, 3.2, 9.0
    )
  },
  define("strat-078", "Volatility-Filtered Trend Capture", "Multi-Timeframe", "SOL/USDT", "1h", "Buys a 20/50 EMA cross while ATR is below 2% of price.", {
    entry: [[{ type: 'ATR_PERCENT', parameters: { period: 14 } }, 'LESS_THAN', 2], [{ type: 'EMA', parameters: { period: 20 } }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 50 } }]],
    exit: [[{ type: 'EMA', parameters: { period: 20 } }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 50 } }]],
    risk: { stopLossPercentage: 2.6, takeProfitPercentage: 6.8 },
    leverage: 7,
  }),
  {
    id: "strat-079",
    name: "Bull Market Dip Accumulator (BTC)",
    category: "Multi-Timeframe",
    symbol: "BTC/USDT",
    timeframe: "4h",
    description: "Buys an RSI recovery while price is above its 200 SMA.",
    leverage: 3,
    strategyDSL: makeDsl(
      "Bull Market Dip Accumulator (BTC)", "BTC/USDT", "4h",
      [
        { left: "PRICE", comp: "GREATER_THAN", right: "SMA", rightParams: { period: 200 }, label: "Macro Bull State" },
        { left: "RSI", leftParams: { period: 14 }, comp: "CROSSES_ABOVE", right: 38, label: "Dip Reversal" }
      ],
      [{ left: "RSI", leftParams: { period: 14 }, comp: "GREATER_THAN", right: 75, label: "Overbought Target" }],
      3, 4.0, 12.0
    )
  },
  {
    id: "strat-080",
    name: "Bear Market Relief Rally Fader (Short)",
    category: "Multi-Timeframe",
    symbol: "ETH/USDT",
    timeframe: "4h",
    description: "Shorts overextended bear market bounces when price fails at the declining 50 EMA.",
    leverage: 4,
    strategyDSL: makeDsl(
      "Bear Market Relief Rally Fader", "ETH/USDT", "4h",
      [
        { left: "PRICE", comp: "LESS_THAN", right: "SMA", rightParams: { period: 200 }, label: "Macro Bear State" },
        { left: "PRICE", comp: "CROSSES_BELOW", right: "EMA", rightParams: { period: 50 }, label: "Resistance Rejection" }
      ],
      [{ left: "PRICE", comp: "CROSSES_ABOVE", right: "EMA", rightParams: { period: 50 }, label: "Breakout Stop" }],
      4, 3.5, 9.5, true
    )
  },
  {
    id: "strat-081",
    name: "Choppy Market Range Fader",
    category: "Multi-Timeframe",
    symbol: "BNB/USDT",
    timeframe: "15m",
    description: "Operates exclusively when ADX < 20, alternating between range top and bottom.",
    leverage: 6,
    strategyDSL: makeDsl(
      "Choppy Market Range Fader", "BNB/USDT", "15m",
      [
        { left: "ADX", leftParams: { period: 14 }, comp: "LESS_THAN", right: 20, label: "Range Bound Regime" },
        { left: "PRICE", comp: "CROSSES_ABOVE", right: "BOLLINGER_LOWER", label: "Range Bottom Bounce" }
      ],
      [{ left: "PRICE", comp: "CROSSES_ABOVE", right: "BOLLINGER_MIDDLE", label: "Range Mid Exit" }],
      6, 2.2, 4.8
    )
  },
  {
    id: "strat-082",
    name: "High-Beta Altcoin Momentum",
    category: "Multi-Timeframe",
    symbol: "SOL/USDT",
    timeframe: "1h",
    description: "Buys a 12/26 EMA cross when RSI is above 55.",
    leverage: 6,
    strategyDSL: makeDsl(
      "High-Beta Altcoin Momentum", "SOL/USDT", "1h",
      [
        { left: "EMA", leftParams: { period: 12 }, comp: "CROSSES_ABOVE", right: "EMA", rightParams: { period: 26 }, label: "Fast MACD Surge" },
        { left: "RSI", leftParams: { period: 14 }, comp: "GREATER_THAN", right: 55, label: "Bull Strength" }
      ],
      [{ left: "EMA", leftParams: { period: 12 }, comp: "CROSSES_BELOW", right: "EMA", rightParams: { period: 26 }, label: "Momentum Exit" }],
      6, 3.0, 8.5
    )
  },
  {
    id: "strat-083",
    name: "RSI 50-Line Momentum",
    category: "Multi-Timeframe",
    symbol: "NEAR/USDT",
    timeframe: "15m",
    description: "Buys when RSI crosses above 50 and leaves when it falls below 45.",
    leverage: 7,
    strategyDSL: makeDsl(
      "RSI 50-Line Momentum", "NEAR/USDT", "15m",
      [{ left: "RSI", leftParams: { period: 14 }, comp: "CROSSES_ABOVE", right: 50, label: "RSI Crosses 50 Centerline" }],
      [{ left: "RSI", leftParams: { period: 14 }, comp: "CROSSES_BELOW", right: 45, label: "Strength Weakens" }],
      7, 2.5, 6.2
    )
  },
  define("strat-084", "EMA 20 Breakout with ADX", "Multi-Timeframe", "ARB/USDT", "15m", "Buys a cross above the 20 EMA while ADX is above 25.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 20 } }], [{ type: 'ADX', parameters: { period: 14 } }, 'GREATER_THAN', 25]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 20 } }]],
    risk: { stopLossPercentage: 2.2, takeProfitPercentage: 5.8 },
    leverage: 8,
  }),
  {
    id: "strat-085",
    name: "Macro Trend Re-accumulation Wave",
    category: "Multi-Timeframe",
    symbol: "BTC/USDT",
    timeframe: "4h",
    description: "Trades the 3rd wave of Wyckoff re-accumulation confirmed by moving average slope.",
    leverage: 4,
    strategyDSL: makeDsl(
      "Wyckoff Re-accumulation Wave", "BTC/USDT", "4h",
      [
        { left: "SMA", leftParams: { period: 50 }, comp: "GREATER_THAN", right: "SMA", rightParams: { period: 200 }, label: "Macro Stage 2" },
        { left: "PRICE", comp: "CROSSES_ABOVE", right: "EMA", rightParams: { period: 21 }, label: "Spring Test Confirmation" }
      ],
      [{ left: "PRICE", comp: "CROSSES_BELOW", right: "EMA", rightParams: { period: 21 }, label: "Wave Completion" }],
      4, 3.5, 11.0
    )
  }
]

// 6. Statistical Arbitrage, Grid & Risk Managed Strategies (15 items: 86 to 100)
const RISK_MANAGED_STRATEGIES: BenchmarkStrategyItem[] = [
  {
    id: "strat-086",
    name: "EMA 50 Trend Hold",
    category: "Risk-Managed",
    symbol: "BTC/USDT",
    timeframe: "1h",
    description: "Holds a long position while price is above its 50 EMA. It is not hedged.",
    leverage: 1,
    strategyDSL: makeDsl(
      "EMA 50 Trend Hold", "BTC/USDT", "1h",
      [{ left: "PRICE", comp: "GREATER_THAN", right: "EMA", rightParams: { period: 50 }, label: "Positive Basis Spread" }],
      [{ left: "PRICE", comp: "LESS_THAN", right: "EMA", rightParams: { period: 50 }, label: "Basis Normalization" }],
      1, 2.0, 6.0, false, 50
    )
  },
  define("strat-087", "Choppy Range Band Buyer (ETH)", "Risk-Managed", "ETH/USDT", "15m", "Buys a close back inside the lower Bollinger Band in a sideways market. One position at a time.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'BOLLINGER_LOWER', parameters: { period: 20, multiplier: 2 } }], [{ type: 'CHOPPINESS', parameters: { period: 14 } }, 'GREATER_THAN', 55]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'BOLLINGER_MIDDLE', parameters: { period: 20, multiplier: 2 } }]],
    risk: { stopLossPercentage: 4, takeProfitPercentage: 8 },
    leverage: 3,
  }),
  define("strat-088", "Volatility-Sized EMA Breakout", "Risk-Managed", "BTC/USDT", "1h", "Risks 1% of the account on a 20/50 EMA cross, with a stop two ATRs away.", {
    entry: [[{ type: 'EMA', parameters: { period: 20 } }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 50 } }]],
    exit: [[{ type: 'EMA', parameters: { period: 20 } }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 50 } }]],
    risk: { stopLossAtrMultiple: 2 },
    riskSizedPct: 1,
  }),
  define("strat-089", "1% Risk Trend with 3R Target", "Risk-Managed", "SOL/USDT", "1h", "Risks 1% of the account per trade and targets three times that risk.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 25 } }], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'EMA', parameters: { period: 200 } }]],
    exit: [],
    risk: { stopLossAtrMultiple: 2, takeProfitRMultiple: 3 },
    riskSizedPct: 1,
  }),
  define("strat-090", "ATR Chandelier Exit Strategy", "Risk-Managed", "BTC/USDT", "1h", "Buys a cross above the 21 EMA and leaves below the 22-candle Chandelier line.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 21 } }], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'CHANDELIER_LONG' }]],
    exit: [[{ type: 'PRICE' }, 'LESS_THAN', { type: 'CHANDELIER_LONG' }]],
    risk: { stopLossAtrMultiple: 3 },
  }),
  define("strat-091", "Supertrend Long and Short (4h)", "Risk-Managed", "ETH/USDT", "4h", "Follows 4h Supertrend(20, 4) in both directions, risking 1.5% of the account per trade.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'SUPERTREND', parameters: { period: 20, multiplier: 4 } }]],
    exit: [[{ type: 'PRICE' }, 'LESS_THAN', { type: 'SUPERTREND', parameters: { period: 20, multiplier: 4 } }]],
    risk: { stopLossAtrMultiple: 3, riskPerTradePct: 1.5 },
    opposite: { entry: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'SUPERTREND', parameters: { period: 20, multiplier: 4 } }]], exit: [[{ type: 'PRICE' }, 'GREATER_THAN', { type: 'SUPERTREND', parameters: { period: 20, multiplier: 4 } }]] },
    allocation: 100,
  }),
  define("strat-092", "Low-ADX Range Trader (BNB)", "Risk-Managed", "BNB/USDT", "15m", "Buys a close back inside the lower band while ADX is below 20. One position at a time.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'BOLLINGER_LOWER', parameters: { period: 20, multiplier: 2 } }], [{ type: 'ADX', parameters: { period: 14 } }, 'LESS_THAN', 20]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'BOLLINGER_MIDDLE', parameters: { period: 20, multiplier: 2 } }]],
    risk: { stopLossPercentage: 4.5, takeProfitPercentage: 9 },
    leverage: 2,
  }),
  define("strat-093", "Trend with Three Scale-Out Targets", "Risk-Managed", "BTC/USDT", "4h", "Buys a 20/50 EMA cross and sells in three parts, moving the stop to break-even after the first.", {
    entry: [[{ type: 'EMA', parameters: { period: 20 } }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 50 } }]],
    exit: [[{ type: 'EMA', parameters: { period: 20 } }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 50 } }]],
    risk: { stopLossPercentage: 3, takeProfitLadder: [{ targetPercentage: 4, allocationPercentage: 40, moveToBreakEven: true }, { targetPercentage: 8, allocationPercentage: 30 }, { targetPercentage: 14, allocationPercentage: 30 }] },
  }),
  define("strat-094", "RSI Rebound with a Three-Loss Limit", "Risk-Managed", "SOL/USDT", "15m", "Buys an RSI recovery above 28 and stops trading after three losses in a row.", {
    entry: [[{ type: 'RSI', parameters: { period: 14 } }, 'CROSSES_ABOVE', 28]],
    exit: [[{ type: 'RSI', parameters: { period: 14 } }, 'GREATER_THAN', 60]],
    risk: { stopLossPercentage: 2.5, takeProfitPercentage: 5, maxConsecutiveLosses: 3 },
  }),
  define("strat-095", "Fixed 1% Risk EMA Scalper", "Risk-Managed", "ETH/USDT", "15m", "Risks 1% of the account on each cross above the 20 EMA.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 20 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 20 } }]],
    risk: { stopLossAtrMultiple: 1.5, takeProfitRMultiple: 2 },
    riskSizedPct: 1,
  }),
  define("strat-096", "Trend with Drawdown Circuit Breakers", "Risk-Managed", "BTC/USDT", "1h", "Buys a 50/100 EMA cross, pauses after a 3% daily loss and stops for good after 10%.", {
    entry: [[{ type: 'EMA', parameters: { period: 50 } }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 100 } }]],
    exit: [[{ type: 'EMA', parameters: { period: 50 } }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 100 } }]],
    risk: { stopLossPercentage: 3, takeProfitPercentage: 8, maxDailyDrawdownPct: 3, maxPortfolioLossPct: 10 },
  }),
  define("strat-097", "Timed Momentum Scalper (120 min max)", "Risk-Managed", "SOL/USDT", "5m", "Buys a cross above the 12 EMA and leaves after two hours at the latest.", {
    entry: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 12 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 12 } }], [{ type: 'TIME_SINCE_ENTRY' }, 'GREATER_THAN_OR_EQUAL', 7200]],
    risk: { stopLossPercentage: 1.8, takeProfitPercentage: 4.5 },
    leverage: 10,
  }),
  define("strat-098", "Z-Score Mean Reversion", "Risk-Managed", "ETH/USDT", "1h", "Buys when price recovers from two standard deviations below its 50-candle average.", {
    entry: [[{ type: 'ZSCORE', parameters: { period: 50 } }, 'CROSSES_ABOVE', -2]],
    exit: [[{ type: 'ZSCORE', parameters: { period: 50 } }, 'GREATER_THAN_OR_EQUAL', 0]],
    risk: { stopLossPercentage: 3, takeProfitPercentage: 6.5 },
    leverage: 4,
  }),
  define("strat-099", "Ichimoku Cloud Trend", "Risk-Managed", "AVAX/USDT", "4h", "Buys a Tenkan/Kijun cross above the cloud and leaves below the Kijun.", {
    entry: [[{ type: 'ICHIMOKU_TENKAN' }, 'CROSSES_ABOVE', { type: 'ICHIMOKU_KIJUN' }], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'ICHIMOKU_SENKOU_A' }], [{ type: 'PRICE' }, 'GREATER_THAN', { type: 'ICHIMOKU_SENKOU_B' }]],
    exit: [[{ type: 'PRICE' }, 'LESS_THAN', { type: 'ICHIMOKU_KIJUN' }]],
    risk: { stopLossAtrMultiple: 2 },
    allocation: 100,
  }),
  define("strat-100", "Two-Sided Volatility Breakout", "Risk-Managed", "BTC/USDT", "15m", "Trades a 20-candle breakout in either direction when ATR is in the top 40% of its range.", {
    entry: [[{ type: 'ATR_PERCENTILE', parameters: { period: 14, lookback: 100 } }, 'GREATER_THAN', 60], [{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'DONCHIAN_HIGH', parameters: { period: 20 } }]],
    exit: [[{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'EMA', parameters: { period: 20 } }]],
    risk: { stopLossAtrMultiple: 2, riskPerTradePct: 1 },
    opposite: { entry: [[{ type: 'ATR_PERCENTILE', parameters: { period: 14, lookback: 100 } }, 'GREATER_THAN', 60], [{ type: 'PRICE' }, 'CROSSES_BELOW', { type: 'DONCHIAN_LOW', parameters: { period: 20 } }]], exit: [[{ type: 'PRICE' }, 'CROSSES_ABOVE', { type: 'EMA', parameters: { period: 20 } }]] },
    allocation: 100,
  })
]

// Concatenate to exactly 100 strategies
export const HUNDRED_QUANT_STRATEGIES: BenchmarkStrategyItem[] = [
  ...TREND_STRATEGIES,
  ...MEAN_REVERSION_STRATEGIES,
  ...BREAKOUT_STRATEGIES,
  ...ORDER_FLOW_STRATEGIES,
  ...MULTI_TIMEFRAME_STRATEGIES,
  ...RISK_MANAGED_STRATEGIES
]
