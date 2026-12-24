import { databaseConfigured } from '@/lib/server/db'
import { checkBearer } from '@/lib/server/secrets'
import { advanceEverything } from '@/lib/server/testnetRuns'

export const maxDuration = 60

/** Runs paper strategies and their testnet copies for about a minute. On Vercel, schedule it every minute. Vercel sends CRON_SECRET itself. */
export async function GET(request: Request) {
  const denied = await checkBearer(request, 'CRON_SECRET')
  if (denied) return denied
  if (!databaseConfigured()) return Response.json({ error: 'The database is not configured.' }, { status: 503 })
  const deadline = Date.now() + 45_000
  let rounds = 0
  let work = { accounts: 0, runs: 0 }
  do {
    if (rounds) await new Promise(resolve => setTimeout(resolve, 10_000))
    work = await advanceEverything(deadline)
    rounds++
  } while ((work.accounts || work.runs) && Date.now() + 10_000 < deadline)
  return Response.json({ ...work, rounds }, { headers: { 'Cache-Control': 'no-store' } })
}
