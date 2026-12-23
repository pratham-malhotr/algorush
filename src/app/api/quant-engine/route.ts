import { z } from 'zod'
import { runLocalBacktest } from '@/lib/backtester/engine'
import { latestCloseTime } from '@/lib/paper/market'
import { getClosedSpotCandles, isSpotSymbol } from '@/lib/prices/binanceSpot'
import { readJson } from '@/lib/server/body'
import { limited, limits } from '@/lib/server/rateLimit'
import { StrategyDSLSchema } from '@/lib/types/strategy'

const maxConditions = 160 // The compiler emits at most 80 per side.

const input = z.object({
  pair: z.string().max(25).default('BTC/USDT').refine(isSpotSymbol),
  strategy: StrategyDSLSchema.refine(strategy =>
    strategy.entryConditions.length + (strategy.exitConditions?.length ?? 0) <= maxConditions &&
    strategy.instruments.length <= 20 && (strategy.filters?.length ?? 0) <= 20 && (strategy.logicGates?.length ?? 0) <= 20 &&
    (strategy.riskParameters.takeProfitLadder?.length ?? 0) <= 20 &&
    [...strategy.entryConditions, ...(strategy.exitConditions ?? [])].every(({ left, right }) =>
      [left, right].every(side => typeof side !== 'object' || Object.values(side.parameters ?? {}).every(value => Math.abs(value) <= 1_000) && Object.keys(side.parameters ?? {}).length <= 10)),
  ).nullish(),
  capital: z.coerce.number().positive().max(1e9).optional(),
  initialCapital: z.coerce.number().positive().max(1e9).optional(),
  leverage: z.coerce.number().min(1).max(125).default(1),
})

async function run(request: Request, read: () => unknown) {
  const denied = await limited(request, limits.compute)
  if (denied) return denied
  const parsed = input.safeParse(await read())
  if (!parsed.success) return Response.json({ error: 'Provide a valid Binance Spot pair, strategy, capital and leverage.' }, { status: 400 })
  const { pair, strategy, leverage, capital, initialCapital } = parsed.data
  const symbol = strategy?.instruments[0]?.symbol ?? pair
  if (!isSpotSymbol(symbol)) return Response.json({ error: 'Backtests require a Binance Spot pair.' }, { status: 400 })
  const timeframe = strategy?.timeframe ?? '15m'
  try {
    const candles = await getClosedSpotCandles(symbol, timeframe, 1_000, latestCloseTime(timeframe, Date.now()))
    if (candles.length < 2) throw new Error('No candles')
    const result = runLocalBacktest(strategy ?? null, candles, capital ?? initialCapital ?? 10_000, leverage, 0.05, 0.03, 'Binance Spot history')
    return Response.json({
      source: 'binance_spot',
      strategy: strategy ? strategy.name : 'Periodic sample entries. Supply a strategy to test your own rules.',
      symbol, timeframe, candleCount: candles.length, result, timestamp: new Date().toISOString(),
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return Response.json({ error: 'Binance Spot candles are unavailable for this backtest.' }, { status: 503 })
  }
}

export const GET = (request: Request) => run(request, () => Object.fromEntries(new URL(request.url).searchParams))
export const POST = (request: Request) => run(request, () => readJson(request))
