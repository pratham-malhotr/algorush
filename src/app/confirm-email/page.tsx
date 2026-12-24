import type { Metadata } from 'next'
import { PasswordForm } from '@/components/auth/PasswordForm'

export const metadata: Metadata = { title: 'Confirm your email | AlgoText', referrer: 'no-referrer' }

export default function ConfirmEmailPage() {
  return <PasswordForm step="confirm" />
}
