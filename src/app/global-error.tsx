'use client'

import { useEffect } from 'react'
import './globals.css'

/** Replaces the whole document when the root layout itself fails. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error) }, [error])
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col items-center justify-center gap-6 bg-bg-base px-6 text-center text-text-primary">
        <title>AlgoText | Something went wrong</title>
        <h1 className="text-[24px] font-semibold">AlgoText could not load</h1>
        <button type="button" onClick={() => retry()} className="rounded-lg bg-accent-blue px-6 py-3 font-semibold text-white">Try Again</button>
      </body>
    </html>
  )
}
