import { isDeepStrictEqual } from 'node:util'
import type { PoolClient } from 'pg'
import type { CandleSeries } from '@/lib/backtester/engine'
import { applyMarketTrade, fillManualTrade, haltTrading, newPaperAccount, requiredMarkets, startStrategy, type PaperAccount, type Trade } from '@/lib/paper/account'
import type { MarketTrade } from '@/lib/paper/market'
import { getClosedSpotCandles, getLatestSpotTrade, isSpotSymbol } from '@/lib/prices/binanceSpot'
import type { StrategyDSL, Timeframe } from '@/lib/types/strategy'
import { asUser, audit, getPool } from './db'
import { insertStrategy, maxStrategies, type SavedStrategy } from './strategies'

export const maxRunning = 20
const maxPriceGap = 0.01

/** A request the user can fix. Its message is safe to show. */
export class PaperError extends Error {}

type Markets = Map<string, { trade: MarketTrade; candles: CandleSeries }>
type StoredAccount = Omit<PaperAccount, 'currentPrices' | 'candleSnapshots'>
export interface PaperSnapshot { userId: string; version: number; created: boolean; account: StoredAccount }

// Candles are shared by every account and prices are derived, so neither is stored.
function stored({ balance, positions, trades, equityHistory, activeStrategies, pendingHalt, haltRequestedAt, lastMarketTrades }: PaperAccount): StoredAccount {
  return { balance, positions, trades, equityHistory, activeStrategies, pendingHalt, haltRequestedAt, lastMarketTrades }
}

async function readMarkets(needed: Map<string, Set<Timeframe>>): Promise<Markets> {
  const markets: Markets = new Map()
  await Promise.allSettled([...needed].map(async ([symbol, frames]) => {
    if (!isSpotSymbol(symbol)) return
    const candles: CandleSeries = {}
    // Without candles no signal fires, but stop losses still follow the price.
    await Promise.allSettled([...frames].map(async frame => { candles[frame] = await getClosedSpotCandles(symbol, frame, 1_000) }))
    markets.set(symbol, { trade: await getLatestSpotTrade(symbol), candles })
  }))
  return markets
}

/** Locks the account, creating it on first use with the strategies the user saved earlier, all stopped. */
async function lockAccount(db: PoolClient, userId: string) {
  const { rowCount } = await db.query('INSERT INTO paper_account (user_id, state) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, JSON.stringify(stored(newPaperAccount()))])
  const { rows: [row] } = await db.query<{ state: StoredAccount; version: string }>('SELECT state, version FROM paper_account WHERE user_id = $1 FOR UPDATE', [userId])
  const account: PaperAccount = { ...newPaperAccount(), ...row.state }
  if (rowCount) {
    const { rows } = await db.query<SavedStrategy>('SELECT id, name, definition FROM strategy ORDER BY created_at')
    account.activeStrategies = rows.map(({ id, name, definition }) => ({ id, savedId: id, name, strategy: definition, status: 'STOPPED', pnl: 0 }))
  }
  return { account, version: Number(row.version), created: !!rowCount }
}

async function change(userId: string, work: (account: PaperAccount, db: PoolClient) => PaperAccount | Promise<PaperAccount>): Promise<PaperSnapshot> {
  return asUser(userId, async db => {
    const { account, version, created } = await lockAccount(db, userId)
    const next = await work(account, db)
    if (next === account && !created) return { userId, version, created, account: stored(account) }
    const active = next.positions.length > 0 || next.activeStrategies.some(({ status }) => status === 'RUNNING')
    await db.query('UPDATE paper_account SET state = $2, active = $3, version = version + 1, updated_at = now() WHERE user_id = $1',
      [userId, JSON.stringify(stored(next)), active])
    return { userId, version: version + 1, created, account: stored(next) }
  })
}

const applyAll = (account: PaperAccount, markets: Markets) => [...markets].reduce<PaperAccount>((state, [symbol, { trade, candles }]) => {
  const next = applyMarketTrade(state, symbol, trade, candles)
  return next === state ? state : { ...state, ...next }
}, account)

/**
 * Brings one account up to the latest market trade and returns it.
 * Safe to run from many places at once: the row is locked, and a trade that was already applied changes nothing.
 */
export async function advancePaperAccount(userId: string): Promise<PaperSnapshot> {
  const { rows: [row] } = await asUser(userId, db => db.query<{ state: StoredAccount; version: string }>('SELECT state, version FROM paper_account WHERE user_id = $1', [userId]))
  if (!row) return change(userId, account => account)
  const markets = await readMarkets(requiredMarkets({ ...newPaperAccount(), ...row.state })) // Never fetched while holding the lock.
  if (!markets.size) return { userId, version: Number(row.version), created: false, account: row.state }
  return change(userId, account => applyAll(account, markets))
}

export const deployPaperStrategy = (userId: string, input: StrategyDSL) => change(userId, async (account, db) => {
  const strategy: StrategyDSL = JSON.parse(JSON.stringify(input)) // The database drops empty fields, so compare without them.
  let savedId = account.activeStrategies.find(active => active.savedId && isDeepStrictEqual(active.strategy, strategy))?.savedId
  if (!savedId) {
    const saved = await insertStrategy(db, userId, strategy)
    if (!saved) throw new PaperError(`You can save up to ${maxStrategies} strategies.`)
    savedId = saved.id
  }
  const next = { ...account, ...startStrategy(account, strategy, crypto.randomUUID(), savedId) }
  if (next.activeStrategies.filter(({ status }) => status === 'RUNNING').length > maxRunning) {
    throw new PaperError(`You can run up to ${maxRunning} paper strategies at once. Stop them before starting more.`)
  }
  // The oldest stopped entries make room. Their saved strategies are kept.
  while (next.activeStrategies.length > maxStrategies) {
    const index = next.activeStrategies.findIndex(({ id, status }) => status === 'STOPPED' && !next.positions.some(position => position.strategyId === id))
    if (index < 0) break
    next.activeStrategies.splice(index, 1)
  }
  await audit(db, userId, 'paper.started', savedId)
  return next
})

export const haltPaperTrading = (userId: string) => change(userId, async (account, db) => {
  await audit(db, userId, 'paper.halted')
  return { ...account, ...haltTrading(account) }
})

/** Fills at the requested price only when it is close to the real market. Otherwise the market price is used. */
export async function tradePaper(userId: string, type: Trade['type'], symbol: string, qty: number, price: number) {
  const market = isSpotSymbol(symbol) ? await getLatestSpotTrade(symbol).catch(() => undefined) : undefined
  if (!market) throw new PaperError('No fresh price is available for this pair, so the paper order was not filled.')
  const filled = Math.abs(price / market.price - 1) <= maxPriceGap ? price : market.price
  return change(userId, account => {
    const next = fillManualTrade(account, type, symbol, qty, filled)
    if (next === account) throw new PaperError('The paper order was not filled. Check your available balance.')
    return { ...account, ...next }
  })
}

/** Advances every account that has something running. Returns how many there were. */
export async function advanceAllPaperAccounts(deadline = Infinity) {
  // Runs as the table owner, because the worker has no user. Each account is then opened as its own user.
  const { rows } = await getPool().query<{ user_id: string }>('SELECT user_id FROM paper_account WHERE active ORDER BY updated_at')
  const queue = rows.map(row => row.user_id)
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let userId = queue.shift(); userId && Date.now() < deadline; userId = queue.shift()) {
      await advancePaperAccount(userId).catch(error => console.error('A paper account could not be advanced.', error instanceof Error ? error.message : error))
    }
  }))
  return rows.length
}
