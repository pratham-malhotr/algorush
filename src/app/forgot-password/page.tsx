import { PasswordForm } from '@/components/auth/PasswordForm'

export const metadata = { title: 'Reset password | AlgoText' }

export default function ForgotPasswordPage() {
  return <PasswordForm step="request" />
}
