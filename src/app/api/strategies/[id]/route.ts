import { z } from 'zod'
import { isSameOriginRequest } from '@/lib/exchanges/sameOrigin'
import { requireUser } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { limited, limits } from '@/lib/server/rateLimit'
import { deleteStrategy, getStrategy, updateStrategy } from '@/lib/server/strategies'
import { boundedStrategy } from '@/lib/server/strategyInput'

interface Context { params: Promise<{ id: string }> }

const headers = { 'Cache-Control': 'no-store' }
const input = z.strictObject({ version: z.int().positive(), strategy: boundedStrategy })
const missing = () => Response.json({ error: 'Strategy not found.' }, { status: 404, headers })

async function authorize(request: Request, { params }: Context, write: boolean) {
  const denied = await limited(request, write ? limits.write : limits.market)
  if (denied) return { denied }
  if (write && !isSameOriginRequest(request)) return { denied: Response.json({ error: 'Forbidden' }, { status: 403, headers }) }
  const session = await requireUser(request)
  if ('denied' in session) return session
  const id = z.uuid().safeParse((await params).id)
  return id.success ? { userId: session.user.id, id: id.data } : { denied: missing() }
}

export async function GET(request: Request, context: Context) {
  const access = await authorize(request, context, false)
  if ('denied' in access) return access.denied
  const strategy = await getStrategy(access.userId, access.id)
  return strategy ? Response.json({ strategy }, { headers }) : missing()
}

export async function PUT(request: Request, context: Context) {
  const access = await authorize(request, context, true)
  if ('denied' in access) return access.denied
  const parsed = input.safeParse(await readJson(request))
  if (!parsed.success) return Response.json({ error: 'Provide a valid strategy and its version.' }, { status: 400, headers })
  const strategy = await updateStrategy(access.userId, access.id, parsed.data.version, parsed.data.strategy)
  if (strategy) return Response.json({ strategy }, { headers })
  if (!await getStrategy(access.userId, access.id)) return missing()
  return Response.json({ error: 'This strategy was changed elsewhere. Reload it first.' }, { status: 409, headers })
}

export async function DELETE(request: Request, context: Context) {
  const access = await authorize(request, context, true)
  if ('denied' in access) return access.denied
  return await deleteStrategy(access.userId, access.id) ? Response.json({ success: true }, { headers }) : missing()
}
