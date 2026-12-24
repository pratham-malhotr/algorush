import type { StrategyDSL } from '@/lib/types/strategy'
import type { PoolClient } from 'pg'
import { asUser, audit, transaction } from './db'

export const maxStrategies = 200

export interface SavedStrategy { id: string; name: string; definition: StrategyDSL; version: number; createdAt: Date; updatedAt: Date }

const columns = 'id, name, definition, version, created_at AS "createdAt", updated_at AS "updatedAt"'

export const listStrategies = (userId: string) => asUser(userId, async db =>
  (await db.query<SavedStrategy>(`SELECT ${columns} FROM strategy ORDER BY updated_at DESC LIMIT ${maxStrategies}`)).rows)

export const getStrategy = (userId: string, id: string) => asUser(userId, async db =>
  (await db.query<SavedStrategy>(`SELECT ${columns} FROM strategy WHERE id = $1`, [id])).rows[0])

/** Returns undefined when the account is full. */
export const createStrategy = (userId: string, definition: StrategyDSL) => asUser(userId, db => insertStrategy(db, userId, definition))

/** Must run inside asUser. */
export async function insertStrategy(db: PoolClient, userId: string, definition: StrategyDSL) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [userId]) // Parallel requests cannot pass the cap together.
  const { rows: [{ count }] } = await db.query<{ count: number }>('SELECT count(*)::int AS count FROM strategy')
  if (count >= maxStrategies) return
  const { rows: [saved] } = await db.query<SavedStrategy>(
    `INSERT INTO strategy (user_id, name, definition) VALUES ($1, $2, $3) RETURNING ${columns}`, [userId, definition.name, definition])
  await audit(db, userId, 'strategy.created', saved.id)
  return saved
}

/** Returns undefined when the strategy is missing or another tab saved a newer version. */
export const updateStrategy = (userId: string, id: string, version: number, definition: StrategyDSL) => asUser(userId, async db => {
  const { rows: [saved] } = await db.query<SavedStrategy>(
    `UPDATE strategy SET name = $3, definition = $4, version = version + 1, updated_at = now()
     WHERE id = $1 AND version = $2 RETURNING ${columns}`, [id, version, definition.name, definition])
  if (saved) await audit(db, userId, 'strategy.updated', id, { version: saved.version })
  return saved
})

export const deleteStrategy = (userId: string, id: string) => asUser(userId, async db => {
  const { rowCount } = await db.query('DELETE FROM strategy WHERE id = $1', [id])
  if (rowCount) await audit(db, userId, 'strategy.deleted', id)
  return !!rowCount
})

/** The plan is decided here, never by the browser. Only trusted server code can write an entitlement. */
export const getPlan = (userId: string) => asUser(userId, async db =>
  (await db.query<{ plan: string }>('SELECT plan FROM entitlement WHERE expires_at IS NULL OR expires_at > now()')).rows[0]?.plan ?? 'Free')

export const setTradingHalted = (halted: boolean) => transaction(async db => {
  await db.query('UPDATE trading_control SET halted = $1, updated_at = now()', [halted])
  await audit(db, 'admin', halted ? 'trading.halted' : 'trading.resumed')
})

/** Any order path must call this. An unreadable control counts as halted. */
export async function tradingHalted() {
  try {
    return await transaction(async db => (await db.query<{ halted: boolean }>('SELECT halted FROM trading_control')).rows[0]?.halted !== false)
  } catch {
    return true
  }
}
