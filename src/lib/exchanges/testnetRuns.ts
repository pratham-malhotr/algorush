import type { PaperAccount, Trade } from '@/lib/paper/account'
import type { StrategyDSL } from '@/lib/types/strategy'
import type { TestnetResult } from './testnetOrders'
import { decimal, share, subtract, toUnits } from './testnetDecimal'
import { maxTestnetOrderValue, retryDelay } from './testnetLimits'

// A run copies the fills of one paper strategy to Binance Spot Testnet. It lives in this browser's storage, or in the
// database for runs that continue without a browser. It is written before every order, so a restart continues with the same order id instead of sending a second order.

interface RunPosition {
  entryFillId: string
  /** Net quantity bought, in the base asset. */
  bought: string
  held: string
  paperInitial: number
  paperQty: number
}

type PendingOrder = { fillId: string; attempts: number; attemptedAt?: number } & (
  | { side: 'BUY'; quoteQty: string; filledAt: number; paperQty: number }
  | { side: 'SELL'; leg: number; quantity: string; target: string; paperAfter: number }
)

export interface TestnetRun {
  id: string
  accountId: string
  /** The signed-in user, or null for a guest. */
  owner: string | null
  paperStrategyId: string
  name: string
  symbol: string
  baseAsset: string
  quoteAsset: string
  /** Testnet value for each unit of paper value. Fixed when the run starts. */
  ratio: number
  /** The most one entry may spend. */
  budget: string
  startedAt: number
  /** The browser tab that started the run, which gets the first chance to drive it. */
  tab: string
  cursor?: { fillId: string; time: number }
  position?: RunPosition
  order?: PendingOrder
  retryAt?: number
  message?: string
  endedAt?: number
}

export type OrderRequest = { id: string; runId: string; fillId: string; symbol: string } & (
  | { side: 'BUY'; quoteQty: string; filledAt: number; allowNew: boolean }
  | { side: 'SELL'; leg: number; quantity: string; entryFillId: string }
)

export type PaperView = Pick<PaperAccount, 'activeStrategies' | 'positions' | 'trades'>

export interface RunContext {
  paper: () => PaperView
  halted: () => boolean
  send: (request: OrderRequest) => Promise<TestnetResult>
  /** Must finish before the order that depends on it is sent. */
  save: (run: TestnetRun) => void | Promise<void>
  now?: () => number
}

const maxRetryDelay = 5 * 60_000
const noDust = 1e-9
const hasAny = (amount: string) => toUnits(amount) > BigInt(0)

/** Says why a strategy cannot be copied to a spot account, which can only hold what it bought. */
export function testnetStrategyError(strategy: StrategyDSL): string | undefined {
  if (strategy.action.type !== 'BUY' || strategy.oppositeSide) {
    return 'Binance Spot can only buy and then sell what it bought. This strategy opens short positions, so run it in Paper Trading.'
  }
  if (Math.max(strategy.action.leverage ?? 1, strategy.riskParameters.leverage ?? 1) > 1) {
    return 'Binance Spot has no leverage. Set leverage to 1x, or run this strategy in Paper Trading.'
  }
  if (strategy.instruments.length !== 1 || !/^[A-Z0-9]{1,15}\/(?:USDT|USDC|FDUSD)$/.test(strategy.instruments[0].symbol)) {
    return 'Binance Spot Testnet runs need one pair quoted in USDT, USDC or FDUSD.'
  }
}

export function paperEquity({ balance, positions }: Pick<PaperAccount, 'balance' | 'positions'>) {
  return positions.reduce((total, position) => total + (position.margin ?? position.avgPrice * position.qty) + (position.unrealizedPnl ?? 0), balance)
}

/** The chosen share of the testnet balance stands in for the whole paper account. */
export function testnetScale(freeQuote: number, allocation: number, equity: number) {
  const budget = Math.min(freeQuote * Math.min(100, Math.max(0, allocation)) / 100, maxTestnetOrderValue)
  return { budget, ratio: equity > 0 && Number.isFinite(budget) ? Math.max(0, budget) / equity : 0 }
}

/** The largest value the strategy's own sizing can give one paper order, when that is known before a signal. */
export function largestPaperOrder({ action, riskParameters }: StrategyDSL, equity: number) {
  const { quantityType = 'PERCENT_OF_ACCOUNT', quantityValue = 10 } = action
  const value = quantityType === 'PERCENT_OF_ACCOUNT' ? equity * quantityValue / 100
    : quantityType === 'FIXED_USD' || quantityType === 'USD_VALUE' ? quantityValue
    : Infinity
  return Math.min(value, riskParameters.maxPositionSizeUSD ?? Infinity, equity)
}

const isEntry = (trade: Trade) => trade.type === 'BUY'

/** Fills the run has not dealt with, oldest first. */
function newFills({ paperStrategyId, cursor }: TestnetRun, trades: Trade[]) {
  const fills = trades.filter(trade => trade.strategyId === paperStrategyId).reverse()
  if (!cursor) return fills
  const index = fills.findIndex(({ id }) => id === cursor.fillId)
  // The paper history is limited, so the last fill may no longer be listed.
  return index >= 0 ? fills.slice(index + 1) : fills.filter(({ time }) => Date.parse(time) > cursor.time)
}

function planEntry(run: TestnetRun, fill: Trade, later: Trade[]): Partial<TestnetRun> {
  if (run.position) {
    // Another tab recorded the same guest entry under its own id. The purchase already exists.
    return { position: { ...run.position, bought: run.position.held, paperInitial: fill.qty, paperQty: fill.qty } }
  }
  const next = later.findIndex(isEntry)
  const sold = later.slice(0, next < 0 ? undefined : next).reduce((total, { qty }) => total + qty, 0)
  if (sold >= fill.qty * (1 - noDust)) return { message: 'A paper trade opened and closed before it could be copied, so it was skipped.' }
  const quoteQty = decimal(Math.min(fill.qty * fill.price * run.ratio, Number(run.budget)))
  if (!hasAny(quoteQty)) return { message: 'The scaled order is too small to send.' }
  return { order: { side: 'BUY', fillId: fill.id, attempts: 0, quoteQty, filledAt: Date.parse(fill.time), paperQty: fill.qty } }
}

/** Sells down to the share of the purchase that the paper position still has. */
function planExit({ position }: TestnetRun, fillId: string, qty: number): Partial<TestnetRun> {
  if (!position) return {}
  const remaining = position.paperQty - qty
  const paperAfter = remaining > position.paperInitial * noDust ? remaining : 0
  const target = share(position.bought, paperAfter, position.paperInitial)
  const quantity = subtract(position.held, target)
  if (!hasAny(quantity)) return { position: paperAfter ? { ...position, paperQty: paperAfter } : undefined }
  return { order: { side: 'SELL', fillId, attempts: 0, leg: 0, quantity, target, paperAfter } }
}

/** Decides the next step without contacting the exchange. Returns nothing when there is nothing to do. */
function plan(run: TestnetRun, paper: PaperView, halted: boolean, now: number): Partial<TestnetRun> | undefined {
  const active = paper.activeStrategies.find(({ id }) => id === run.paperStrategyId)
  const { position } = run
  if (halted || active?.status !== 'RUNNING') {
    if (position) return planExit(run, `close:${position.entryFillId}`, position.paperQty)
    return { endedAt: now }
  }
  const [fill, ...later] = newFills(run, paper.trades)
  if (fill) {
    return { cursor: { fillId: fill.id, time: Date.parse(fill.time) }, ...(isEntry(fill) ? planEntry(run, fill, later) : planExit(run, fill.id, fill.qty)) }
  }
  // The paper position is gone and its exit is no longer listed.
  if (position && !paper.positions.some(({ strategyId }) => strategyId === run.paperStrategyId)) {
    return planExit(run, `close:${position.entryFillId}`, position.paperQty)
  }
}

function applyResult(run: TestnetRun, order: PendingOrder, result: TestnetResult, now: number): Partial<TestnetRun> {
  const finished = { order: undefined, retryAt: undefined }
  if (order.side === 'BUY') {
    if (result.status === 'skipped') return { ...finished, message: result.reason }
    if (!hasAny(result.netQty)) return { ...finished, message: 'The testnet had no sellers for this entry, so nothing was bought.' }
    const { netQty } = result
    return {
      ...finished,
      position: { entryFillId: order.fillId, bought: netQty, held: netQty, paperInitial: order.paperQty, paperQty: order.paperQty },
      message: `Bought ${result.executedQty} ${result.baseAsset} for ${result.quoteQty} ${result.quoteAsset}.`,
    }
  }

  const position = run.position
  if (!position) return finished
  if (result.status === 'skipped' && result.kind === 'lost') return { ...finished, position: undefined, message: result.reason, endedAt: now }
  const held = result.status === 'done' ? subtract(position.held, result.netQty) : position.held
  const sold = result.status === 'done' ? `Sold ${result.executedQty} ${result.baseAsset} for ${result.quoteQty} ${result.quoteAsset}.` : result.reason
  const missing = subtract(held, order.target)
  if (result.status === 'done' && !result.complete && hasAny(missing)) {
    // Only part of the sale found a buyer. The rest needs an order of its own.
    return {
      position: { ...position, held }, message: sold,
      order: { ...order, leg: order.leg + 1, quantity: missing, attempts: 0, attemptedAt: undefined },
      retryAt: now + Math.min(maxRetryDelay, retryDelay * 2 ** Math.min(order.leg, 4)),
    }
  }
  if (order.paperAfter) return { ...finished, position: { ...position, held, paperQty: order.paperAfter }, message: sold }
  const left = hasAny(held) && result.status === 'done' ? ` ${held} ${run.baseAsset} is too small to sell and stays in the testnet account.` : ''
  return { ...finished, position: undefined, message: sold + left }
}

function toRequest(run: TestnetRun, order: PendingOrder, halted: boolean): OrderRequest {
  const shared = { id: run.accountId, runId: run.id, fillId: order.fillId, symbol: run.symbol }
  return order.side === 'BUY'
    ? { ...shared, side: 'BUY', quoteQty: order.quoteQty, filledAt: order.filledAt, allowNew: !halted }
    : { ...shared, side: 'SELL', leg: order.leg, quantity: order.quantity, entryFillId: run.position?.entryFillId ?? '' }
}

/** Brings a run up to date with its paper strategy, one order at a time. */
export async function advanceTestnetRun(initial: TestnetRun, { paper, halted, send, save, now = Date.now }: RunContext): Promise<TestnetRun> {
  let run = initial
  const update = async (changes: Partial<TestnetRun>) => { run = { ...run, ...changes }; await save(run) }

  while (!run.endedAt) {
    if (!run.order) {
      const changes = plan(run, paper(), halted(), now())
      if (!changes) return run
      await update(changes)
      continue
    }
    const { order } = run
    // After a reload the last request may still be on its way.
    if (now() < Math.max(run.retryAt ?? 0, (order.attemptedAt ?? -Infinity) + retryDelay)) return run
    const attempted = { ...order, attempts: order.attempts + 1, attemptedAt: now() }
    const active = paper().activeStrategies.find(({ id }) => id === run.paperStrategyId)
    const request = toRequest(run, order, halted() || active?.status !== 'RUNNING')
    await update({ order: attempted, retryAt: undefined })
    let result: TestnetResult
    try {
      result = await send(request)
    } catch (error) {
      await update({
        retryAt: now() + Math.min(maxRetryDelay, retryDelay * 2 ** Math.min(order.attempts, 4)),
        message: error instanceof Error ? error.message : 'The testnet order could not be confirmed yet.',
      })
      return run
    }
    await update(applyResult(run, attempted, result, now()))
  }
  return run
}
