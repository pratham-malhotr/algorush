import { create } from 'zustand'

export type PlanType = 'Free' | 'Pro' | 'Enterprise'

export interface UserPaymentReceipt {
  invoiceId: string
  plan: string
  amountUSD: number
  amountBTC: number
  txHash: string
  timestamp: number
  walletAddress: string
}

export interface AccountUser {
  id: string
  email: string
  name: string
  plan: PlanType
  isVipActive: boolean
  lastPaymentReceipt?: UserPaymentReceipt | null
}

interface AuthState {
  /** False until the server has said who is signed in. */
  ready: boolean
  isAuthenticated: boolean
  user: AccountUser | null
  refresh: () => Promise<void>
  signIn: (email: string, password: string) => Promise<void>
  /** Resolves to true when the address has to be confirmed before signing in. */
  signUp: (name: string, email: string, password: string) => Promise<boolean>
  confirmEmail: (token: string, proof: string, password: string) => Promise<void>
  requestPasswordReset: (email: string) => Promise<void>
  resetPassword: (token: string, newPassword: string) => Promise<void>
  signOut: () => Promise<void>
}

async function authRequest(action: string, body: object) {
  const response = await fetch('/api/auth/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  })
  const data = await response.json().catch(() => null)
  if (response.ok) return data
  if (data?.code === 'EMAIL_NOT_VERIFIED') throw new Error('Confirm your email first. If the link has expired, sign up again to get a new one.')
  throw new Error(data?.message ?? data?.error ?? 'The account service is unavailable. Try again shortly.')
}

let latest = 0

/** The session cookie and the plan live on the server. This only mirrors them, so nothing here is persisted. */
export const useAuthStore = create<AuthState>()((set, get) => ({
  ready: false,
  isAuthenticated: false,
  user: null,

  refresh: async () => {
    const request = ++latest
    try {
      const response = await fetch('/api/me', { cache: 'no-store', signal: AbortSignal.timeout(15_000) })
      const signedOut = response.status === 401 || response.status === 503
      if (!response.ok && !signedOut) return
      const user = signedOut ? null : (await response.json()).user as Omit<AccountUser, 'isVipActive'>
      if (request !== latest) return
      set({ ready: true, isAuthenticated: !!user, user: user && { ...user, isVipActive: user.plan !== 'Free' } })
    } catch {
      // A network failure does not sign anyone out.
    }
  },

  signIn: async (email, password) => {
    await authRequest('sign-in/email', { email, password })
    await get().refresh()
  },

  signUp: async (name, email, password) => {
    const answer = await authRequest('sign-up/email', { name, email, password })
    if (!answer?.token) return true
    await get().refresh()
    return false
  },

  confirmEmail: async (token, proof, password) => {
    const { email } = await authRequest('confirm', { token, proof, password })
    await get().signIn(email, password)
  },
  requestPasswordReset: async email => { await authRequest('request-password-reset', { email }) },
  resetPassword: async (token, newPassword) => { await authRequest('reset-password', { token, newPassword }) },

  signOut: async () => {
    await authRequest('sign-out', {})
    latest++
    set({ ready: true, isAuthenticated: false, user: null })
  },
}))
