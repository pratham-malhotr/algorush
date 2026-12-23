import { advanceAllPaperAccounts } from '@/lib/server/paper'
import { databaseConfigured } from '@/lib/server/db'
import { checkBearer } from '@/lib/server/secrets'

export const maxDuration = 60

/** Runs paper strategies for about a minute. On Vercel, schedule it every minute. Vercel sends CRON_SECRET itself. */
export async function GET(request: Request) {
  const denied = await checkBearer(request, 'CRON_SECRET')
  if (denied) return denied
  if (!databaseConfigured()) return Response.json({ error: 'The database is not configured.' }, { status: 503 })
  const deadline = Date.now() + 45_000
  let rounds = 0
  let accounts = 0
  do {
    if (rounds) await new Promise(resolve => setTimeout(resolve, 10_000))
    accounts = await advanceAllPaperAccounts(deadline)
    rounds++
  } while (accounts && Date.now() + 10_000 < deadline)
  return Response.json({ accounts, rounds }, { headers: { 'Cache-Control': 'no-store' } })
}
