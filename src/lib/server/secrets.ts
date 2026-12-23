import { createHash, timingSafeEqual } from 'node:crypto'
import { limited, limits } from './rateLimit'

const digest = (value: string) => createHash('sha256').update(value).digest()

/**
 * Compares a bearer token with a server secret. There is no default: a missing or short secret disables the route.
 * Only failed attempts are rate limited, so a flood cannot lock an administrator out of the kill switch.
 */
export async function checkBearer(request: Request, secretName: string): Promise<Response | undefined> {
  const secret = process.env[secretName]
  if (!secret || secret.length < 32) return Response.json({ error: 'This endpoint is not configured.' }, { status: 503 })
  const token = request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1] ?? ''
  if (!timingSafeEqual(digest(token), digest(secret))) return await limited(request, limits.admin) ?? Response.json({ error: 'Unauthorized' }, { status: 401 })
}
