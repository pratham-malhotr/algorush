import { betterAuth } from 'better-auth'
import { audit, databaseConfigured, getPool } from './db'

const production = () => process.env.NODE_ENV === 'production'

export function authConfigured() {
  return databaseConfigured() && (process.env.BETTER_AUTH_SECRET?.length ?? 0) >= 32 && (!production() || !!process.env.BETTER_AUTH_URL?.startsWith('https://'))
}

export function createAuth() {
  return betterAuth({
    appName: 'AlgoRush',
    database: getPool(),
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL: process.env.BETTER_AUTH_URL,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      // No email provider is connected, so an address cannot be proven yet. Production sign-up stays closed until one is.
      disableSignUp: production(),
      requireEmailVerification: production(),
    },
    // Sessions are read from the database each time, so signing out or revoking one takes effect at once.
    session: { expiresIn: 7 * 24 * 60 * 60, updateAge: 24 * 60 * 60, cookieCache: { enabled: false } },
    rateLimit: { enabled: false }, // The route applies the shared limiter.
    advanced: { useSecureCookies: production(), ipAddress: { disableIpTracking: true } },
    telemetry: { enabled: false },
    databaseHooks: {
      user: { create: { after: async user => { await audit(getPool(), user.id, 'account.created') } } },
      session: { create: { after: async session => { await audit(getPool(), session.userId, 'session.created') } } },
    },
  })
}

let current: { pool: ReturnType<typeof getPool>; auth: ReturnType<typeof createAuth> } | undefined

export function getAuth() {
  const pool = getPool()
  if (current?.pool !== pool) current = { pool, auth: createAuth() } // A closed pool cannot be reused.
  return current.auth
}

/** The signed-in user's ID, or null for a guest. Throws when the session cannot be checked. */
export async function currentUserId(request: Request) {
  if (!authConfigured()) return null
  return (await getAuth().api.getSession({ headers: request.headers }))?.user.id ?? null
}

/** Returns the signed-in user, or the response that refuses the request. */
export async function requireUser(request: Request): Promise<{ user: { id: string; email: string; name: string } } | { denied: Response }> {
  const headers = { 'Cache-Control': 'no-store' }
  if (!authConfigured()) return { denied: Response.json({ error: 'Accounts are not configured.' }, { status: 503, headers }) }
  const session = await getAuth().api.getSession({ headers: request.headers })
  if (!session) return { denied: Response.json({ error: 'Sign in to continue.' }, { status: 401, headers }) }
  const { id, email, name } = session.user
  return { user: { id, email, name } }
}
