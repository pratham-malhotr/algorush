'use client'

import { useEffect } from 'react'
import { toast } from 'sonner'
import type { TestnetResult } from '@/lib/exchanges/testnetOrders'
import { openTestnetRuns, readTestnetRun, saveTestnetRun, testnetRunHalted, testnetRunStarted, testnetTab } from '@/lib/exchanges/testnetRunStorage'
import { advanceTestnetRun, type OrderRequest, type TestnetRun } from '@/lib/exchanges/testnetRuns'
import { useAuthStore } from '@/store/useAuthStore'
import { useExchangeStore } from '@/store/useExchangeStore'
import { guestHasStrategy, usePaperTradingStore } from '@/store/usePaperTradingStore'

const interval = 2_000

async function sendOrder(request: OrderRequest): Promise<TestnetResult> {
  const response = await fetch('/api/exchange-connections/binance-testnet/orders', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request), signal: AbortSignal.timeout(45_000),
  }).catch(() => undefined)
  if (response?.status === 404) void useExchangeStore.getState().loadAccounts() // The connection expired.
  const data = await response?.json().catch(() => undefined) as (TestnetResult & { error?: string }) | undefined
  if (!response?.ok || !data?.status) throw new Error(data?.error ?? 'AlgoText could not be reached. The order will be looked up before anything else is sent.')
  return data
}

/** The run's own account, or another connected testnet account after its session expired. */
function testnetAccount(run: TestnetRun) {
  const accounts = useExchangeStore.getState().accounts.filter(({ exchangeId, isTestnet }) => exchangeId === 'binance' && isTestnet)
  return accounts.find(({ id }) => id === run.accountId) ?? accounts[0]
}

const pause = (signal: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(done, interval)
  function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
  signal.addEventListener('abort', done)
})

function announce(run: TestnetRun) {
  toast.message(`Binance Testnet: ${run.name}`, { id: `testnet-${run.id}`, description: run.message })
}

/** Copies one run until it ends. Only the tab holding the run's lock gets here. */
async function drive(id: string, signal: AbortSignal) {
  let missing = 0
  let message = readTestnetRun(id)?.message
  while (!signal.aborted) {
    const run = readTestnetRun(id)
    if (!run || run.endedAt) return
    const paper = usePaperTradingStore.getState()
    const signedInSince = run.owner === null && paper.remoteUser !== null // The guest's paper account is no longer trading.
    const ready = useAuthStore.getState().ready && (signedInSince || (run.owner === paper.remoteUser && (run.owner === null || paper.version > 0)))
    if (ready) {
      // Another tab holds the guest account this run belongs to.
      if (run.owner === null && !signedInSince && !paper.activeStrategies.some(active => active.id === run.paperStrategyId) && guestHasStrategy(run.paperStrategyId)) return
      const account = testnetAccount(run)
      const halted = () => signedInSince || testnetRunHalted(id)
      if (!account && !(halted() && !run.position && !run.order)) {
        if (missing % 15 === 0) await useExchangeStore.getState().loadAccounts()
        if (missing++ === 1) toast.error(`Testnet copying of ${run.name} is paused. Connect your Binance Testnet account again to continue.`)
      } else {
        missing = 0
        const next = await advanceTestnetRun(account ? { ...run, accountId: account.id } : run, {
          paper: () => {
            const current = usePaperTradingStore.getState()
            if (current.remoteUser !== paper.remoteUser) throw new Error('The paper account changed.')
            return current
          },
          halted,
          send: sendOrder, save: saveTestnetRun,
        }).catch(() => undefined)
        if (next?.message && next.message !== message) announce(next)
        message = next?.message ?? message
      }
    }
    await pause(signal)
  }
}

/** Copies paper fills to Binance Spot Testnet while AlgoText is open. Renders nothing. */
export function TestnetMirror() {
  useEffect(() => {
    if (!navigator.locks) return
    const controller = new AbortController()
    const { signal } = controller
    const claimed = new Set<string>()

    function claim() {
      for (const { id, tab, startedAt } of openTestnetRuns()) {
        if (claimed.has(id) || (tab !== testnetTab && Date.now() - startedAt < 10_000)) continue
        claimed.add(id)
        // One tab at a time, so a fill is never copied twice.
        navigator.locks.request(`algotext-testnet-run:${id}`, { signal }, () => drive(id, signal))
          .catch(() => undefined)
          .finally(() => setTimeout(() => claimed.delete(id), 10_000))
      }
    }

    if (openTestnetRuns().length) void useExchangeStore.getState().loadAccounts()
    claim()
    const timer = setInterval(claim, interval)
    window.addEventListener(testnetRunStarted, claim)
    return () => {
      controller.abort()
      clearInterval(timer)
      window.removeEventListener(testnetRunStarted, claim)
    }
  }, [])

  return null
}
