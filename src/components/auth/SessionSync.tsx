'use client'

import { useEffect } from 'react'
import { claimBrowserData } from '@/lib/account/browserData'
import { loadFromAccount } from '@/lib/account/savedStrategies'
import { useAuthStore } from '@/store/useAuthStore'
import { switchPaperAccount, usePaperTradingStore } from '@/store/usePaperTradingStore'

/** Keeps the page in step with the server session. Renders nothing. */
export function SessionSync() {
  const refresh = useAuthStore(state => state.refresh)
  const ready = useAuthStore(state => state.ready)
  const userId = useAuthStore(state => state.user?.id ?? null)

  useEffect(() => {
    try {
      localStorage.removeItem('algotext_auth_store') // The old demo account, which could hold a plan nobody paid for.
    } catch {
      // Storage is blocked, so there is nothing to remove.
    }
    void refresh()
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  useEffect(() => {
    if (!ready) return
    claimBrowserData(userId)
    switchPaperAccount(userId)
    if (!userId) return
    let current = true
    loadFromAccount()
      .then(saved => { if (current) usePaperTradingStore.getState().restoreStrategies(saved) })
      .catch(() => undefined)
    return () => { current = false }
  }, [ready, userId])

  return null
}
