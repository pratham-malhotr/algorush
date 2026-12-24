import type { Metadata } from 'next'
import { PasswordForm } from '@/components/auth/PasswordForm'

export const metadata: Metadata = { title: 'Choose a new password | AlgoText', referrer: 'no-referrer' }

export default function ResetPasswordPage() {
  return <PasswordForm step="choose" />
}
