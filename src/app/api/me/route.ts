import { requireUser } from '@/lib/server/auth'
import { limited, limits } from '@/lib/server/rateLimit'
import { getPlan } from '@/lib/server/strategies'

export async function GET(request: Request) {
  const denied = await limited(request, limits.market)
  if (denied) return denied
  const session = await requireUser(request)
  if ('denied' in session) {
    // Being signed out is a normal answer to "who am I?", not an error.
    return session.denied.status === 401 ? Response.json({ user: null }, { headers: { 'Cache-Control': 'no-store' } }) : session.denied
  }
  return Response.json({ user: { ...session.user, plan: await getPlan(session.user.id) } }, { headers: { 'Cache-Control': 'no-store' } })
}
