import { randomUUID } from 'node:crypto'
import { BinanceTestnetError } from '@/lib/exchanges/binanceSpot'
import type { ExchangeCredentials } from '@/lib/exchanges/connectionTypes'
import { decimal, fromUnits } from '@/lib/exchanges/testnetDecimal'
import { executeTestnetOrder, minimumEntry, readTestnetPair, testnetClient } from '@/lib/exchanges/testnetOrders'
import { advanceTestnetRun, largestPaperOrder, paperEquity, testnetScale, testnetStrategyError, type PaperView, type TestnetRun } from '@/lib/exchanges/testnetRuns'
import type { PaperAccount } from '@/lib/paper/account'
import { asUser, audit, getPool, transaction } from './db'
import { keyVaultConfigured, openTestnetKey, sealTestnetKey } from './keyVault'
import { advanceAllPaperAccounts } from './paper'
import { tradingHalted } from './strategies'

export const maxTestnetRuns = 5
/** Longer than one order can take, so a crashed worker's run is picked up again but a slow one is not doubled. */
const leaseSeconds = 120

export interface TestnetRunSummary {
  id: string; name: string; symbol: string; startedAt: number; endedAt?: number; message?: string
  holding?: string; baseAsset: string; active: boolean; stopping: boolean
}

interface RunRow { id: string; user_id: string; state: TestnetRun; sealed_key: string; halted: boolean }

const paperState = (userId: string) => asUser(userId, async db =>
  (await db.query<{ state: PaperAccount }>('SELECT state FROM paper_account WHERE user_id = $1', [userId])).rows[0]?.state)

/** Starts copying a running paper strategy. The server works out the size, so the browser cannot change it. */
export async function startServerRun(userId: string, credentials: ExchangeCredentials, { accountId, paperStrategyId, allocation }: { accountId: string; paperStrategyId: string; allocation: number }) {
  if (!keyVaultConfigured()) throw new BinanceTestnetError('Around-the-clock testnet trading is not configured on this server.', 503)
  const paper = await paperState(userId)
  const active = paper?.activeStrategies.find(({ id, status }) => id === paperStrategyId && status === 'RUNNING')
  if (!paper || !active) throw new BinanceTestnetError('Start the strategy in Paper Trading first.', 409)
  const unsupported = testnetStrategyError(active.strategy)
  if (unsupported) throw new BinanceTestnetError(unsupported)

  const symbol = active.strategy.instruments[0].symbol.replace('/', '')
  const pair = await readTestnetPair(symbol)
  const free = Number(await testnetClient(credentials).freeBalance(pair.quoteAsset))
  const equity = paperEquity(paper)
  const { budget, ratio } = testnetScale(free, allocation, equity)
  if (Math.min(largestPaperOrder(active.strategy, equity) * ratio, budget) < Number(fromUnits(minimumEntry(pair)))) {
    throw new BinanceTestnetError('The testnet balance is too small for this strategy at the chosen allocation.')
  }

  const run: TestnetRun = {
    id: randomUUID(), accountId, owner: userId, paperStrategyId, name: active.name, symbol,
    baseAsset: pair.baseAsset, quoteAsset: pair.quoteAsset, ratio, budget: decimal(budget), startedAt: Date.now(), tab: 'server',
    // Fills from before the run belong to nobody here and must not be copied.
    cursor: { fillId: paper.trades.find(trade => trade.strategyId === paperStrategyId)?.id ?? '', time: Date.now() },
  }
  await asUser(userId, async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 2))', [userId])
    const { rows: [{ count }] } = await db.query<{ count: number }>('SELECT count(*)::int AS count FROM testnet_run WHERE active')
    if (count >= maxTestnetRuns) throw new BinanceTestnetError(`You can run up to ${maxTestnetRuns} testnet strategies at once.`, 409)
    await db.query('INSERT INTO testnet_run (id, user_id, state, sealed_key) VALUES ($1, $2, $3, $4)', [run.id, userId, JSON.stringify(run), sealTestnetKey(userId, run.id, credentials)])
    await audit(db, userId, 'testnet_key.stored', run.id)
  }).catch(error => {
    if (error?.code === '23505') throw new BinanceTestnetError('This strategy is already being copied to the testnet.', 409)
    throw error
  })
  return { id: run.id }
}

export const listServerRuns = (userId: string) => asUser(userId, async db => {
  const { rows } = await db.query<{ state: TestnetRun; active: boolean; halted: boolean }>('SELECT state, active, halted FROM testnet_run ORDER BY active DESC, created_at DESC LIMIT 10')
  return rows.map(({ state, active, halted }): TestnetRunSummary => ({
    id: state.id, name: state.name, symbol: state.symbol, startedAt: state.startedAt, endedAt: state.endedAt, message: state.message,
    holding: state.position?.held, baseAsset: state.baseAsset, active, stopping: active && halted,
  }))
})

/**
 * Asks a run to sell what it holds and end, which deletes its key.
 * With `forget`, the key is deleted at once and whatever the run holds stays in the testnet account.
 */
export const stopServerRun = (userId: string, id: string, forget: boolean) => asUser(userId, async db => {
  const { rowCount } = forget
    ? await db.query(`UPDATE testnet_run SET active = false, sealed_key = NULL, halted = true, updated_at = now(),
        state = state || jsonb_build_object('endedAt', $2::bigint, 'message', 'Stopped. The key was deleted, and anything still held stays in the testnet account.')
        WHERE id = $1 AND active`, [id, Date.now()])
    : await db.query('UPDATE testnet_run SET halted = true, updated_at = now() WHERE id = $1 AND active', [id])
  if (rowCount) await audit(db, userId, forget ? 'testnet_key.deleted' : 'testnet_run.stopping', id)
  return !!rowCount
})

/** Takes a run for this worker. Returns nothing when another worker has it or it has ended. */
async function claim(id: string, lease: string): Promise<RunRow | undefined> {
  const { rows: [row] } = await getPool().query<RunRow>(
    `UPDATE testnet_run SET lease = $2, lease_until = now() + make_interval(secs => $3)
     WHERE id = $1 AND active AND (lease_until IS NULL OR lease_until < now())
     RETURNING id, user_id, state, sealed_key, halted`, [id, lease, leaseSeconds])
  return row
}

/** Refuses once the lease or the key is gone, which stops the order that depends on this write. */
async function saveRun(run: TestnetRun, userId: string, lease: string) {
  await transaction(async db => {
    const { rowCount } = await db.query(
      `UPDATE testnet_run SET state = $3, active = $4, sealed_key = CASE WHEN $4 THEN sealed_key END, lease_until = now() + make_interval(secs => $5), updated_at = now()
       WHERE id = $1 AND lease = $2 AND active`, [run.id, lease, JSON.stringify(run), !run.endedAt, leaseSeconds])
    if (!rowCount) throw new Error('This run was stopped or taken over by another worker.')
    if (run.endedAt) await audit(db, userId, 'testnet_key.deleted', run.id)
  })
}

async function isHalted(id: string) {
  const { rows: [row] } = await getPool().query<{ halted: boolean }>('SELECT halted FROM testnet_run WHERE id = $1 AND active', [id])
  return row?.halted !== false
}

async function advanceServerRun(id: string) {
  const lease = randomUUID()
  const row = await claim(id, lease)
  if (!row) return
  const { user_id: userId } = row
  try {
    const credentials = openTestnetKey(userId, id, row.sealed_key)
    if (!credentials) {
      await saveRun({ ...row.state, endedAt: Date.now(), message: 'The stored testnet key could not be opened, so it was deleted. Connect it again to continue.' }, userId, lease)
      return
    }
    const paper: PaperView = await paperState(userId) ?? { activeStrategies: [], positions: [], trades: [] }
    await advanceTestnetRun(row.state, {
      paper: () => paper,
      halted: () => row.halted,
      save: run => saveRun(run, userId, lease),
      // Read again just before a purchase, so a stop pressed a moment ago still prevents it.
      send: async request => executeTestnetOrder(credentials, request.side === 'SELL' ? request
        : { ...request, allowNew: request.allowNew && !await isHalted(id) && !await tradingHalted() }),
    })
  } finally {
    await getPool().query('UPDATE testnet_run SET lease = NULL, lease_until = NULL WHERE id = $1 AND lease = $2', [id, lease])
  }
}

/** Advances every active run and returns how many there were. */
export async function advanceAllTestnetRuns(deadline = Infinity) {
  if (!keyVaultConfigured()) return 0
  const { rows } = await getPool().query<{ id: string }>('SELECT id FROM testnet_run WHERE active ORDER BY updated_at')
  const queue = rows.map(({ id }) => id)
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let id = queue.shift(); id && Date.now() < deadline; id = queue.shift()) {
      await advanceServerRun(id).catch(error => console.error('A testnet run could not be advanced.', error instanceof Error ? error.message : error))
    }
  }))
  return rows.length
}

/** One round of background work: paper accounts first, then the runs that copy their fills. */
export async function advanceEverything(deadline = Infinity) {
  const accounts = await advanceAllPaperAccounts(deadline)
  return { accounts, runs: await advanceAllTestnetRuns(deadline) }
}
