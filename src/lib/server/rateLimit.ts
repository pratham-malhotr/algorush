import { createHash } from 'node:crypto'
import Redis from 'ioredis'

export interface RateLimit { name: string; limit: number; windowMs: number }
export interface RateResult { allowed: boolean; retryAfter: number }

const maxBuckets = 20_000
const buckets = new Map<string, { count: number; resetAt: number }>()
let redis: Redis | undefined
let warned = false

function sharedStore() {
  if (!process.env.REDIS_URL) {
    if (process.env.NODE_ENV === 'production' && !warned) {
      warned = true
      console.warn('REDIS_URL is not set. Rate limits apply per server instance only.')
    }
    return
  }
  if (!redis) {
    redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, commandTimeout: 500, connectTimeout: 1_000 })
    redis.on('error', () => undefined) // Each failed command falls back to the local limiter below.
  }
  return redis
}

function consumeLocal(key: string, limit: number, windowMs: number, now: number): RateResult {
  let bucket = buckets.get(key)
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= maxBuckets) {
      for (const [name, value] of buckets) if (value.resetAt <= now) buckets.delete(name)
      if (buckets.size >= maxBuckets) buckets.delete(buckets.keys().next().value!)
    }
    bucket = { count: 0, resetAt: now + windowMs }
    buckets.set(key, bucket)
  }
  bucket.count++
  return { allowed: bucket.count <= limit, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1_000)) }
}

// INCR and PEXPIRE run atomically so a crash cannot leave a counter without an expiry.
const consumeScript = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('PTTL', KEYS[1])}`

export async function consume({ name, limit, windowMs }: RateLimit, subject: string): Promise<RateResult> {
  const key = `rl:${name}:${createHash('sha256').update(subject).digest('base64url')}`
  const store = sharedStore()
  if (store) {
    try {
      const [count, ttl] = await store.eval(consumeScript, 1, key, windowMs) as [number, number]
      return { allowed: count <= limit, retryAfter: Math.max(1, Math.ceil(ttl / 1_000)) }
    } catch {
      // A Redis outage keeps the per-instance limit in force.
    }
  }
  return consumeLocal(key, limit, windowMs, Date.now())
}

/**
 * Callers can forge forwarding headers, so only the hop written by our own proxy counts.
 * Vercel overwrites its header. Elsewhere the nearest proxy appends the address it saw last.
 */
export function clientAddress(request: Request) {
  if (process.env.VERCEL) {
    const address = request.headers.get('x-vercel-forwarded-for')?.split(',')[0].trim()
    if (address) return address
  }
  return request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown'
}

export function tooMany(retryAfter: number, error = 'Too many requests. Try again shortly.') {
  return Response.json({ error }, { status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' } })
}

const minute = 60_000
export const limits = {
  market: { name: 'market', limit: 900, windowMs: minute },
  compute: { name: 'compute', limit: 30, windowMs: minute },
  parse: { name: 'parse', limit: 120, windowMs: minute },
  credentials: { name: 'credentials', limit: 15, windowMs: minute },
  admin: { name: 'admin', limit: 10, windowMs: minute },
} satisfies Record<string, RateLimit>

/** Returns a 429 response when the caller is over the limit. */
export async function limited(request: Request, rule: RateLimit): Promise<Response | undefined> {
  const { allowed, retryAfter } = await consume(rule, clientAddress(request))
  if (!allowed) return tooMany(retryAfter)
}

function setting(name: string, fallback: number) {
  const value = Number(process.env[name])
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

/** Caps spending on the platform's own AI keys, per caller and in total. */
export async function consumeAiQuota(request: Request): Promise<Response | undefined> {
  const caller = clientAddress(request)
  const day = 24 * 60 * minute
  const rules: [RateLimit, string][] = [
    [{ name: 'ai-minute', limit: setting('AI_REQUESTS_PER_MINUTE', 10), windowMs: minute }, caller],
    [{ name: 'ai-day', limit: setting('AI_REQUESTS_PER_DAY', 100), windowMs: day }, caller],
    [{ name: 'ai-total', limit: setting('AI_REQUESTS_PER_DAY_TOTAL', 2_000), windowMs: day }, 'all'],
  ]
  for (const [rule, subject] of rules) {
    const { allowed, retryAfter } = await consume(rule, subject)
    if (!allowed) return tooMany(retryAfter, 'The AI request limit was reached. Try again later or add your own provider key.')
  }
}
