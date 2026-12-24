import { databaseConfigured, getPool } from '@/lib/server/db'
import { limited, limits } from '@/lib/server/rateLimit'

export const dynamic = 'force-dynamic'

/** Answers 200 only when the app can reach its database, so a monitor or load balancer can act on it. */
export async function GET(request: Request) {
  const denied = await limited(request, limits.compute)
  if (denied) return denied
  const ready = databaseConfigured() && await getPool().query('SELECT 1').then(() => true, () => false)
  return Response.json({ status: ready ? 'ready' : 'unavailable' }, { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } })
}
