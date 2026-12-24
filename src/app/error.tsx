'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { Blocks } from 'lucide-react'
import { Button } from '@/components/ui/button'

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error) }, [error])
  const digest = error instanceof Error && 'digest' in error ? String(error.digest) : undefined

  return (
    <div className="flex min-h-[calc(100vh-64px)] w-full flex-col items-center justify-center bg-bg-base px-6 text-center">
      <div className="relative mb-8 flex h-32 w-32 items-center justify-center rounded-full border border-bg-border bg-bg-surface">
        <Blocks className="h-12 w-12 text-accent-blue" />
      </div>
      <h1 className="mb-6 text-[24px] font-semibold text-text-secondary">This page stopped working</h1>
      <p className="mb-10 max-w-[400px] text-[16px] leading-[1.6] text-text-tertiary">
        Try again. If it keeps happening, contact support{digest ? ` and mention code ${digest}` : ''}.
      </p>
      <div className="flex items-center gap-4">
        <Link href="/"><Button variant="ghost" className="px-6 py-3">Return Home</Button></Link>
        <Button variant="primary" className="px-6 py-3" onClick={() => retry()}>Try Again</Button>
      </div>
    </div>
  )
}
