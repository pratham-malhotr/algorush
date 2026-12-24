"use client"

import * as React from "react"
import { usePathname } from "next/navigation"

/**
 * Fades each page in. The page is visible by default and the fade is plain CSS, so nothing can leave it hidden.
 * Waiting for the previous page to fade out first used to get stuck on pages with animations of their own.
 */
export function PageTransition({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  return <div key={pathname} className="page-enter flex min-h-full w-full flex-col flex-1">{children}</div>
}
