'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAuthStore } from '@/store/useAuthStore'

const copy = {
  confirm: { title: 'Confirm your email', text: 'Enter the password you chose when you signed up.', button: 'Confirm' },
  request: { title: 'Reset your password', text: 'Enter your email and we will send you a link.', button: 'Send link' },
  choose: { title: 'Choose a new password', text: 'This signs you out on every device.', button: 'Save password' },
}

export function PasswordForm({ step }: { step: 'request' | 'choose' | 'confirm' }) {
  const router = useRouter()
  const { confirmEmail, requestPasswordReset, resetPassword } = useAuthStore()
  const [busy, setBusy] = React.useState(false)
  const [sent, setSent] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const { title, text, button } = copy[step]

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const value = String(new FormData(event.currentTarget).get(step === 'request' ? 'email' : 'password') ?? '')
    setBusy(true)
    setError(null)
    try {
      if (step === 'request') {
        await requestPasswordReset(value.trim())
        setSent(true)
      } else if (step === 'confirm') {
        const link = new URLSearchParams(window.location.hash.slice(1))
        await confirmEmail(link.get('token') ?? '', link.get('proof') ?? '', value)
        router.replace('/dashboard')
      } else {
        const token = window.location.hash.slice(1)
        if (!token) throw new Error('Open this page from the link in your email.')
        await resetPassword(token, value)
        router.replace('/login?confirmed=reset')
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : ''
      setError(/invalid token/i.test(message) ? 'This link has expired or was already used. Ask for a new one.' : message || 'Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-[calc(100vh-64px)] w-full flex-col items-center justify-center bg-white p-6 relative overflow-hidden">
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] bg-accent-blue/10 rounded-full blur-[120px] pointer-events-none" />
      <div className="z-10 w-full max-w-[500px] rounded-[var(--radius-xl)] border border-bg-border bg-bg-surface p-8 shadow-[var(--shadow-card)]">
        {sent ? (
          <div role="status">
            <h1 className="mb-2 text-[24px] font-bold text-text-primary">Check your email</h1>
            <p className="mb-8 text-[15px] text-text-secondary">If this address has an account, a link is on its way. It works for 30 minutes. Check spam if you do not see it.</p>
            <Link href="/login" className="text-[14px] font-semibold text-text-secondary hover:text-text-primary transition-colors">Back to log in</Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <h1 className="mb-2 text-[24px] font-bold text-text-primary">{title}</h1>
            <p className="mb-8 text-[15px] text-text-secondary">{text}</p>
            <div className="flex flex-col gap-4">
              {step === 'request'
                ? <Input name="email" type="email" aria-label="Email" placeholder="Email" autoComplete="email" required maxLength={254} className="h-12" />
                : <Input name="password" type="password" aria-label={step === 'confirm' ? 'Password' : 'New password'} placeholder={step === 'confirm' ? 'Password' : 'New password (at least 12 characters)'}
                    autoComplete={step === 'confirm' ? 'current-password' : 'new-password'} required minLength={step === 'confirm' ? 1 : 12} maxLength={128} className="h-12" />}
              {error && <p role="alert" className="text-[13px] text-accent-red">{error}</p>}
            </div>
            <div className="mt-8 flex items-center justify-between">
              <Link href={step === 'request' ? '/login' : step === 'confirm' ? '/signup' : '/forgot-password'} className="text-[14px] font-semibold text-text-secondary hover:text-text-primary transition-colors">
                {step === 'request' ? 'Back to log in' : step === 'confirm' ? 'Sign up again' : 'Ask for a new link'}
              </Link>
              <Button type="submit" disabled={busy} className="px-8 shadow-[var(--shadow-glow-blue)]">{busy ? 'Please wait...' : button}</Button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
