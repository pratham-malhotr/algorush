import { Pool, type PoolClient } from 'pg'

let pool: Pool | undefined

export function databaseConfigured() {
  return !!process.env.DATABASE_URL
}

export function getPool() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set.')
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 5_000, query_timeout: 10_000 })
    pool.on('error', error => console.error('Idle database connection failed.', error.message))
  }
  return pool
}

export async function closePool() {
  await pool?.end()
  pool = undefined
}

export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect()
  let failure: Error | undefined
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(cause => { failure = cause })
    throw error
  } finally {
    client.release(failure) // A connection that could not roll back is discarded.
  }
}

/** Runs queries as a restricted role. Row-level security then limits them to this user's rows, even if a WHERE is missing. */
export function asUser<T>(userId: string, work: (client: PoolClient) => Promise<T>) {
  return transaction(async client => {
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [userId])
    await client.query('SET LOCAL ROLE algorush_user')
    return work(client)
  })
}

/** Call inside the transaction that makes the change, so neither is saved without the other. */
export async function audit(client: Pick<PoolClient, 'query'>, actor: string, action: string, target?: string, detail: object = {}) {
  await client.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [actor, action, target ?? null, detail])
}
