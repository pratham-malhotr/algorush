import { after } from 'next/server'
import { betterAuth } from 'better-auth'
import { audit, databaseConfigured, getPool } from './db'
import { emailConfigured, sendEmail } from './email'

const production = () => process.env.NODE_ENV === 'production'

export function authConfigured() {
  return databaseConfigured() && (process.env.BETTER_AUTH_SECRET?.length ?? 0) >= 32 && (!production() || !!process.env.BETTER_AUTH_URL?.startsWith('https://'))
}

/** Email goes out after the answer, so response times do not reveal which addresses have accounts. */
function inBackground(work: Promise<unknown>) {
  const settled = work.catch(error => console.error('An account task failed.', error instanceof Error ? error.message : error))
  try {
    after(() => settled)
  } catch {
    // Outside a request the work simply continues on its own.
  }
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
      // Without email an address cannot be proven, so production sign-up stays closed until it is configured.
      disableSignUp: production() && !emailConfigured(),
      requireEmailVerification: production() || emailConfigured(),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true, // Signing in before confirming sends a fresh link.
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url }) => {
        await sendEmail({
          to: user.email, subject: 'Confirm your AlgoText email', action: 'Confirm email', url,
          intro: 'Confirm this email address to finish creating your AlgoText account.',
          note: 'The link works for one hour. If you did not sign up, ignore this email and no account will be opened.',
        })
      },
    },
    // Sessions are read from the database each time, so signing out or revoking one takes effect at once.
    session: { expiresIn: 7 * 24 * 60 * 60, updateAge: 24 * 60 * 60, cookieCache: { enabled: false } },
    rateLimit: { enabled: false }, // The route applies the shared limiter.
    advanced: { useSecureCookies: production(), ipAddress: { disableIpTracking: true }, backgroundTasks: { handler: inBackground } },
    telemetry: { enabled: false },
    databaseHooks: {
      user: { create: { after: async user => { await audit(getPool(), user.id, 'account.created') } } },
      session: { create: { after: async session => { await audit(getPool(), session.userId, 'session.created') } } },
    },
  })
}

let current: { pool: ReturnType<typeof getPool>; email: boolean; auth: ReturnType<typeof createAuth> } | undefined

export function getAuth() {
  const pool = getPool()
  const email = emailConfigured()
  if (current?.pool !== pool || current.email !== email) current = { pool, email, auth: createAuth() } // A closed pool cannot be reused.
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
