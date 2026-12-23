import { createHash, timingSafeEqual } from 'node:crypto'

const digest = (value: string) => createHash('sha256').update(value).digest()

/** Compares a bearer token with a server secret. There is no default: a missing or short secret disables the route. */
export function checkBearer(request: Request, secretName: string): Response | undefined {
  const secret = process.env[secretName]
  if (!secret || secret.length < 32) return Response.json({ error: 'This endpoint is not configured.' }, { status: 503 })
  const token = request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1] ?? ''
  if (!timingSafeEqual(digest(token), digest(secret))) return Response.json({ error: 'Unauthorized' }, { status: 401 })
}
