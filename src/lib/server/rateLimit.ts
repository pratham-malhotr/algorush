import { createHash } from 'node:crypto'
import { isIP, isIPv6 } from 'node:net'
import Redis from 'ioredis'

export interface RateLimit { name: string; limit: number; windowMs: number }
export interface RateResult { allowed: boolean; retryAfter: number }

const maxBuckets = 20_000
const overflowSlots = 1_024
const rules = new Map<string, Map<string, { count: number; resetAt: number }>>()
let redis: Redis | undefined
let warned = false
let warnedProxy = false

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

function consumeLocal(name: string, key: string, limit: number, windowMs: number, now: number): RateResult {
  // Each rule has its own map, so a flood against one rule cannot reset another.
  let buckets = rules.get(name)
  if (!buckets) rules.set(name, buckets = new Map())
  let bucket = buckets.get(key)
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= maxBuckets) {
      for (const [other, value] of buckets) if (value.resetAt <= now) buckets.delete(other)
      // A live counter is never dropped, because that would hand its caller a fresh limit.
      // New callers then share a fixed set of overflow counters, so a flood cannot lock everyone out.
      if (buckets.size >= maxBuckets && !key.startsWith('overflow:')) {
        const slot = createHash('sha256').update(key).digest().readUInt16BE() % overflowSlots
        return consumeLocal(name, `overflow:${slot}`, limit, windowMs, now)
      }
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
  return consumeLocal(name, key, limit, windowMs, Date.now())
}

/** One IPv6 customer controls a whole /64, so those addresses count as one caller. */
function subject(address: string) {
  if (!isIPv6(address)) return address
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (mapped) return mapped[1]
  const [head, tail] = address.toLowerCase().split('%')[0].split('::')
  const start = head ? head.split(':') : []
  const end = tail ? tail.split(':') : []
  const groups = tail === undefined ? start : [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end]
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':') + '::/64'
}

/**
 * Callers can forge forwarding headers. Vercel overwrites its own header. Elsewhere, set TRUSTED_PROXY_HOPS to the
 * number of proxies in front of the app. Without it no address is trusted and all callers share one limit.
 */
export function clientAddress(request: Request) {
  let address: string | undefined
  if (process.env.VERCEL) address = request.headers.get('x-vercel-forwarded-for')?.split(',')[0].trim()
  else {
    const hops = Number(process.env.TRUSTED_PROXY_HOPS)
    if (Number.isInteger(hops) && hops > 0) address = request.headers.get('x-forwarded-for')?.split(',').at(-hops)?.trim()
    else if (process.env.NODE_ENV === 'production' && !warnedProxy) {
      warnedProxy = true
      console.warn('TRUSTED_PROXY_HOPS is not set. All callers share one rate limit.')
    }
  }
  return address && isIP(address) ? subject(address) : 'unknown'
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
  write: { name: 'write', limit: 60, windowMs: minute },
  account: { name: 'account', limit: 10, windowMs: 15 * minute },
  accountTotal: { name: 'account-total', limit: 300, windowMs: 60 * minute },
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
  if (process.env.NODE_ENV === 'production' && !process.env.REDIS_URL) {
    // Without shared counters every server instance would allow the full budget again.
    return Response.json({ error: 'Built-in AI is not configured. Add your own provider key or describe exact rules.' }, { status: 503 })
  }
  const caller = clientAddress(request)
  const day = 24 * 60 * minute
  const quotas: [RateLimit, string][] = [
    [{ name: 'ai-minute', limit: setting('AI_REQUESTS_PER_MINUTE', 10), windowMs: minute }, caller],
    [{ name: 'ai-day', limit: setting('AI_REQUESTS_PER_DAY', 100), windowMs: day }, caller],
    [{ name: 'ai-total', limit: setting('AI_REQUESTS_PER_DAY_TOTAL', 2_000), windowMs: day }, 'all'],
  ]
  for (const [rule, subject] of quotas) {
    const { allowed, retryAfter } = await consume(rule, subject)
    if (!allowed) return tooMany(retryAfter, 'The AI request limit was reached. Try again later or add your own provider key.')
  }
}
