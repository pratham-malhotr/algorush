"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useAuthStore } from "@/store/useAuthStore"

export function AuthForm({ mode, notice }: { mode: 'login' | 'signup'; notice?: string }) {
  const router = useRouter()
  const { user, signIn, signUp, signOut } = useAuthStore()
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [confirming, setConfirming] = React.useState<string | null>(null)
  const creating = mode === 'signup'

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: string) => String(form.get(name) ?? '')
    void run(async () => {
      if (creating) {
        if (await signUp(value('name').trim(), value('email').trim(), value('password'))) {
          setConfirming(value('email').trim())
          return
        }
      } else await signIn(value('email').trim(), value('password'))
      if (!useAuthStore.getState().user) throw new Error('Could not load your account. Try again shortly.')
      router.push('/dashboard')
    })
  }

  return (
    <div className="flex min-h-[calc(100vh-64px)] w-full flex-col items-center justify-center bg-white p-6 relative overflow-hidden">
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] bg-accent-blue/10 rounded-full blur-[120px] pointer-events-none" />
      <div className="z-10 w-full max-w-[500px]">
        <div className="rounded-[var(--radius-xl)] border border-bg-border bg-bg-surface p-8 shadow-[var(--shadow-card)] relative overflow-hidden">
          {user ? (
            <>
              <h1 className="mb-2 text-[24px] font-bold text-text-primary">Your account</h1>
              <p className="mb-8 text-[15px] text-text-secondary">Signed in as {user.email}</p>
              {error && <p role="alert" className="mb-4 text-[13px] text-accent-red">{error}</p>}
              <div className="flex items-center justify-between">
                <Button variant="ghost" disabled={busy} onClick={() => void run(async () => { await signOut(); toast.success('Signed out.') })}>Sign out</Button>
                <Button className="px-8 shadow-[var(--shadow-glow-blue)]" onClick={() => router.push('/dashboard')}>Go to Dashboard</Button>
              </div>
            </>
          ) : confirming ? (
            <div role="status">
              <h1 className="mb-2 text-[24px] font-bold text-text-primary">Check your email</h1>
              <p className="mb-8 text-[15px] text-text-secondary">
                If {confirming} can be used for a new account, a confirmation link is on its way. It works for one hour. Check spam if you do not see it.
              </p>
              <Link href="/login" className="text-[14px] font-semibold text-text-secondary hover:text-text-primary transition-colors">Back to log in</Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit}>
              <h1 className="mb-2 text-[24px] font-bold text-text-primary">{creating ? 'Create your account' : 'Log in to AlgoText.ai'}</h1>
              <p className="mb-8 text-[15px] text-text-secondary">
                {creating ? 'Save your strategies and use them on any device.' : 'Welcome back. Enter your details to continue.'}
              </p>
              {notice && <p role="status" className="mb-4 text-[13px] text-text-secondary">{notice}</p>}
              <div className="flex flex-col gap-4">
                {creating && <Input name="name" aria-label="Name" placeholder="Name" autoComplete="name" required maxLength={80} className="h-12" />}
                <Input name="email" type="email" aria-label="Email" placeholder="Email" autoComplete="email" required maxLength={254} className="h-12" />
                <Input name="password" type="password" aria-label="Password" required minLength={creating ? 12 : 1} maxLength={128} className="h-12"
                  placeholder={creating ? 'Password (at least 12 characters)' : 'Password'} autoComplete={creating ? 'new-password' : 'current-password'} />
                {!creating && <Link href="/forgot-password" className="self-end text-[13px] font-semibold text-text-secondary hover:text-text-primary transition-colors">Forgot password?</Link>}
                {error && <p role="alert" className="text-[13px] text-accent-red">{error}</p>}
              </div>
              <div className="mt-8 flex items-center justify-between">
                <Link href={creating ? '/login' : '/signup'} className="text-[14px] font-semibold text-text-secondary hover:text-text-primary transition-colors">
                  {creating ? 'I have an account' : 'Create an account'}
                </Link>
                <Button type="submit" disabled={busy} className="px-8 shadow-[var(--shadow-glow-blue)]">
                  {busy ? 'Please wait...' : creating ? 'Sign up' : 'Log in'}
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
