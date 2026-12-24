import { AuthForm } from '@/components/auth/AuthForm'

export const metadata = { title: 'Log in | AlgoText' }

const notices: Record<string, string> = {
  '1': 'Your email is confirmed. Log in with the password you chose.',
  expired: 'This confirmation link is no longer valid. Sign up again to get a new one.',
  reset: 'Your password was changed. Log in with the new one.',
}

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { confirmed, error } = await searchParams
  const notice = error ? notices.expired : typeof confirmed === 'string' ? notices[confirmed] : undefined
  return <AuthForm mode="login" notice={notice} />
}
