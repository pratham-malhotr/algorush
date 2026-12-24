import { z } from 'zod'
import { readJson } from '@/lib/server/body'
import { databaseConfigured } from '@/lib/server/db'
import { checkBearer } from '@/lib/server/secrets'
import { setTradingHalted, tradingHalted } from '@/lib/server/strategies'

const headers = { 'Cache-Control': 'no-store' }
const input = z.strictObject({ action: z.enum(['engage', 'disengage']) })

export async function GET(request: Request) {
  const denied = await checkBearer(request, 'ADMIN_API_KEY')
  if (denied) return denied
  return Response.json({ status: await tradingHalted() ? 'ENGAGED' : 'DISENGAGED' }, { headers })
}

export async function POST(request: Request) {
  const denied = await checkBearer(request, 'ADMIN_API_KEY')
  if (denied) return denied
  const parsed = input.safeParse(await readJson(request))
  if (!parsed.success) return Response.json({ error: 'Invalid action' }, { status: 400, headers })
  const halted = parsed.data.action === 'engage'
  try {
    if (!databaseConfigured()) throw new Error('DATABASE_URL is not set.')
    await setTradingHalted(halted)
  } catch (error) {
    console.error('Kill switch change failed.', error)
    return Response.json({ error: 'The kill switch state could not be saved. It has not changed.' }, { status: 503, headers })
  }
  return Response.json({ status: halted ? 'ENGAGED' : 'DISENGAGED' }, { headers })
}
