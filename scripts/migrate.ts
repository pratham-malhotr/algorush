import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { Client } from 'pg'

/** Applies db/migrations in order, once each. Refuses to run if an applied file was edited afterwards. */
export async function migrate(connectionString: string, directory = path.resolve('db/migrations')) {
  const client = new Client({ connectionString })
  await client.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(727001)') // Two deploys cannot migrate at once.
    await client.query('CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())')
    const applied = new Map((await client.query('SELECT name, checksum FROM schema_migration')).rows.map(row => [row.name, row.checksum]))
    const ran: string[] = []
    for (const name of (await readdir(directory)).filter(file => file.endsWith('.sql')).sort()) {
      const sql = await readFile(path.join(directory, name), 'utf8')
      const checksum = createHash('sha256').update(sql).digest('hex')
      if (applied.has(name)) {
        if (applied.get(name) !== checksum) throw new Error(`${name} changed after it was applied. Add a new migration instead.`)
        continue
      }
      await client.query(sql)
      await client.query('INSERT INTO schema_migration (name, checksum) VALUES ($1, $2)', [name, checksum])
      ran.push(name)
    }
    await client.query('COMMIT')
    return ran
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    await client.end()
  }
}

if (process.argv[1]?.endsWith('migrate.ts')) {
  // Migrations need a direct connection, because poolers do not keep session state.
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
  if (!url) throw new Error('Set DATABASE_URL_UNPOOLED or DATABASE_URL.')
  migrate(url).then(ran => console.log(ran.length ? `Applied ${ran.join(', ')}` : 'Already up to date'))
}
