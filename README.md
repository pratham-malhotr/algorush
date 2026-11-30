# AlgoText.ai

AlgoText.ai is the "ChatGPT of algorithmic trading" — a no-code platform where traders can type their strategies in plain English ("Buy 50 shares of AAPL if RSI(14) drops below 30 and the 50-day moving average is rising, set a 3% stop loss"), and the platform converts, validates, backtests, and executes it.

## Key Features

- **Natural Language Parsing**: Convert free-form English into deterministic, backtestable trading logic.
- **Robust Backtesting Engine**: Test your ideas on historical data with precise slippage, commission, and execution models.
- **Live Broker Execution**: Connect to your preferred broker (e.g., Alpaca, Interactive Brokers) for automated execution.
- **Institutional-Grade Risk Management**: Kill-switches, portfolio-level exposure caps, and pre-trade safety checks.
- **Strategy Marketplace**: Publish, share, and clone strategies with the community.

## Getting Started

This is a Next.js App Router project bootstrapped with `create-next-app`.

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Strategy builder

Specify the market, signal timeframe, entry and exit rules, and position size. The compiler preserves explicit rules, including parenthesized `AND` and `OR` conditions and an indicator's own timeframe. When a connected AI provider drafts a strategy, the builder validates the rules and reports the assumptions. The historical backtest uses closed Binance Spot candles and reports the window actually covered.

The builder remembers recurring validation errors and verified breakout lookbacks in the current browser. It reuses a lookback for the same market, timeframe, and side when the next request delegates that choice. Explicit lookbacks always take precedence, and profit and loss are excluded from what the builder learns.

```text
Buy BTC/USDT on 15m when (4h EMA(20) is above 4h EMA(50) and RSI(14) is below 45) or (volume above 1.3x 20-bar average volume and RSI(14) is below 48).
Exit when RSI(14) is above 62 or after 6 hours. Use $400. Stop loss 2%.
Take 40% off at 1% profit and move the stop to break even. Take 30% off at 2% profit and trail the rest by 0.8%.
```

## Binance Spot Testnet

Generate an HMAC key at [Binance Spot Testnet](https://testnet.binance.vision). Set server-only `BINANCE_TESTNET_API_KEY` and `BINANCE_TESTNET_API_SECRET`, then run `npm run check:binance-testnet`. The script checks public connectivity, reads the signed account endpoint and validates a sample BUY through the non-executing `/api/v3/order/test` endpoint. Use `npm run check:binance-testnet -- ETHUSDT` to select a different pair.

## Builder verification

Use `node --import tsx --test tests/*.test.ts` for the regression tests and `node --import tsx scripts/stress-test-builder.ts` for the 30-strategy stress suite. Add `--live` for closed Binance candles. With `GROQ_API_KEY` configured, add `--live-provider` to also test real provider drafts. Use `--report /path/to/result.json` to save all scenario outcomes.

## Architecture

AlgoText.ai is transitioning towards a microservices architecture to handle the scale and reliability required for a financial application, incorporating Kafka for message queuing, Postgres for metadata, TimescaleDB for market data, and robust Kubernetes orchestration.

## Disclaimer

Nothing in this app constitutes financial advice. All strategies are user-generated. Past performance does not guarantee future results.
