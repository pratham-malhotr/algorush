import { useAuthStore } from '@/store/useAuthStore'
import type { StrategyDSL } from '@/lib/types/strategy'

export interface AccountStrategy { id: string; name: string; definition: StrategyDSL }

/** Saves to the signed-in account. Guests keep their strategies in this browser only. */
export async function saveToAccount(strategy: StrategyDSL): Promise<string | undefined> {
  if (!useAuthStore.getState().user) return
  const response = await fetch('/api/strategies', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ strategy }), signal: AbortSignal.timeout(15_000),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error)
  return data.strategy.id
}

export async function loadFromAccount(): Promise<AccountStrategy[]> {
  const response = await fetch('/api/strategies', { cache: 'no-store', signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error('Saved strategies are unavailable.')
  return (await response.json()).strategies
}
