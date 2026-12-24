import { createHmac, timingSafeEqual } from 'node:crypto'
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

const proofFor = (userId: string) => createHmac('sha256', process.env.BETTER_AUTH_SECRET!).update('confirm-email:' + userId).digest('base64url')

/**
 * Removes a sign-up that was never confirmed, so a new one for the same address starts over with its own password.
 * Otherwise a stranger could sign up first and wait for the real owner to confirm the stranger's password.
 */
export async function discardUnconfirmedAccount(email: string) {
  if (emailConfigured()) await getPool().query('DELETE FROM "user" WHERE email = $1 AND NOT "emailVerified"', [email])
}

/** A confirmation link belongs to one sign-up. Links from a replaced sign-up stop working. */
export async function confirmationIsCurrent(url: URL) {
  try {
    const claims = JSON.parse(Buffer.from(url.searchParams.get('token')!.split('.')[1], 'base64url').toString('utf8'))
    const { rows: [user] } = await getPool().query<{ id: string }>('SELECT id FROM "user" WHERE email = $1', [String(claims.email).toLowerCase()])
    const given = Buffer.from(url.searchParams.get('proof') ?? '')
    const expected = Buffer.from(user ? proofFor(user.id) : '')
    return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected)
  } catch {
    return false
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
      resetPasswordTokenExpiresIn: 30 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        await sendEmail({
          to: user.email, subject: 'Reset your AlgoText password', action: 'Choose a new password',
          url: `${process.env.BETTER_AUTH_URL}/reset-password#${token}`, // After the #, so it never reaches server logs.
          intro: 'Someone asked to reset the password of your AlgoText account.',
          note: 'The link works for 30 minutes and only once. If this was not you, ignore this email and your password stays the same.',
        })
      },
      // Opening the emailed link proves the address as well.
      onPasswordReset: async ({ user }) => {
        await getPool().query('UPDATE "user" SET "emailVerified" = true WHERE id = $1', [user.id])
        await audit(getPool(), user.id, 'password.reset')
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      // Whoever confirms still has to know the password, so a link alone never opens an account.
      autoSignInAfterVerification: false,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url }) => {
        await sendEmail({
          to: user.email, subject: 'Confirm your AlgoText email', action: 'Confirm email',
          url: `${url}&proof=${proofFor(user.id)}`,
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
