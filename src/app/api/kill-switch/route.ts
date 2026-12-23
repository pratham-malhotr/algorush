import { z } from 'zod'
import { disengageKillSwitch, engageKillSwitch } from '@/lib/risk/engine'
import { readJson } from '@/lib/server/body'
import { limited, limits } from '@/lib/server/rateLimit'
import { checkBearer } from '@/lib/server/secrets'

const input = z.strictObject({ action: z.enum(['engage', 'disengage']) })

export async function POST(request: Request) {
  const denied = await limited(request, limits.admin) ?? checkBearer(request, 'ADMIN_API_KEY')
  if (denied) return denied
  const parsed = input.safeParse(await readJson(request))
  if (!parsed.success) return Response.json({ error: 'Invalid action' }, { status: 400 })
  if (parsed.data.action === 'engage') engageKillSwitch()
  else disengageKillSwitch()
  return Response.json({ status: parsed.data.action === 'engage' ? 'ENGAGED' : 'DISENGAGED' })
}
