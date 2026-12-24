"use client"

import * as React from "react"
import { X, Play, ShieldCheck, AlertCircle, CheckCircle2, RefreshCw, Cpu, Layers, Zap } from "lucide-react"
import { useBuilderStore } from "@/store/useBuilderStore"
import { useExchangeStore } from "@/store/useExchangeStore"
import { decimal } from '@/lib/exchanges/testnetDecimal'
import { maxTestnetOrderValue } from '@/lib/exchanges/testnetLimits'
import { startTestnetRun, testnetRuns } from '@/lib/exchanges/testnetRunStorage'
import { largestPaperOrder, paperEquity, testnetScale, testnetStrategyError } from '@/lib/exchanges/testnetRuns'
import { paperStrategyError } from '@/lib/paper/strategy'
import type { StrategyDSL } from '@/lib/types/strategy'
import type { TestnetRunSummary } from '@/lib/server/testnetRuns'
import { usePaperTradingStore } from "@/store/usePaperTradingStore"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

interface DeployStrategyModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type Target = "binance_futures" | "binance_spot" | "paper"
interface TestnetFunds { baseAsset: string; quoteAsset: string; freeQuote: string; minimumEntry: string }

async function askTestnet<T>(path: string, body: object): Promise<T> {
  const response = await fetch('/api/exchange-connections/binance-testnet' + path, {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  }).catch(() => undefined)
  const data = await response?.json().catch(() => undefined)
  if (!response?.ok) throw new Error(data?.error ?? 'AlgoText could not be reached. Try again shortly.')
  return data
}

const serverRunsPath = '/api/exchange-connections/binance-testnet/runs'
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Try again shortly.'
const usd = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 })

/** Remounts on every opening, so checks and choices never carry over to another strategy. */
export function DeployStrategyModal({ isOpen, onClose }: DeployStrategyModalProps) {
  return isOpen ? <DeployDialog onClose={onClose} /> : null
}

function DeployDialog({ onClose }: Pick<DeployStrategyModalProps, 'onClose'>) {
  const router = useRouter()
  const { strategyDSL, strategyName, validateGraph } = useBuilderStore()
  const { accounts, activeAccountId, setIsConnectModalOpen, testConnection } = useExchangeStore()
  const { deployStrategy } = usePaperTradingStore()

  const testnetAccounts = accounts.filter(account => account.exchangeId === 'binance' && account.isTestnet)
  const account = testnetAccounts.find(({ id }) => id === activeAccountId) ?? testnetAccounts[0]

  const [deploymentTarget, setDeploymentTarget] = React.useState<Target>("paper")
  const [paperAllocation, setPaperAllocation] = React.useState<number>()
  const [testnetAllocation, setTestnetAllocation] = React.useState(50)
  const [funds, setFunds] = React.useState<TestnetFunds>()
  const [isDeploying, setIsDeploying] = React.useState(false)
  const signedIn = usePaperTradingStore(state => state.remoteUser !== null)
  const [serverRuns, setServerRuns] = React.useState<{ available: boolean; runs: TestnetRunSummary[] }>()
  const [keepRunning, setKeepRunning] = React.useState(false)
  const [preflightStatus, setPreflightStatus] = React.useState<{ status: "idle" | "running" | "passed" | "failed"; checks: { label: string; passed: boolean }[] }>({
    status: "idle",
    checks: [],
  })

  const testnet = deploymentTarget === 'binance_spot'
  const action = strategyDSL?.action
  const sizedByShare = (action?.quantityType ?? 'PERCENT_OF_ACCOUNT') === 'PERCENT_OF_ACCOUNT'
  const strategyShare = action?.quantityValue ?? 10
  const capitalAllocation = testnet ? testnetAllocation : paperAllocation ?? strategyShare
  const equity = usePaperTradingStore(paperEquity)
  const scale = funds && testnetScale(Number(funds.freeQuote), testnetAllocation, equity)
  const [lastRun] = testnetRuns().sort((a, b) => b.startedAt - a.startedAt)

  const allocationNote = deploymentTarget === 'binance_futures' ? 'Futures trading is unavailable, so these settings have no effect.'
    : !testnet ? sizedByShare
      ? 'Share of the paper account used for each entry in this run.'
      : 'This strategy sets its own order size, so there is nothing to adjust here.'
    : scale
      ? `Every $1,000 the paper account trades becomes about ${usd(scale.ratio * 1_000)} ${funds.quoteAsset} on the testnet. This ratio stays fixed for the run. No entry spends more than ${usd(scale.budget)} ${funds.quoteAsset}.`
      : `This share of your free testnet balance stands in for the whole paper account. No order spends more than $${usd(maxTestnetOrderValue)}.`

  const loadServerRuns = React.useCallback(async () => {
    const response = await fetch(serverRunsPath, { cache: 'no-store', signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
    if (response?.ok) setServerRuns(await response.json())
  }, [])
  React.useEffect(() => {
    if (signedIn && testnet) void loadServerRuns()
  }, [signedIn, testnet, loadServerRuns])

  const onServer = keepRunning && signedIn && !!serverRuns?.available
  const activeServerRun = serverRuns?.runs.find(({ active }) => active)

  const stopServerRun = async (run: TestnetRunSummary) => {
    // The second press gives up on selling and deletes the key at once.
    const query = new URLSearchParams({ id: run.id, ...(run.stopping ? { forget: '1' } : {}) })
    const response = await fetch(`${serverRunsPath}?${query}`, { method: 'DELETE', signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
    if (response?.ok) toast.success(run.stopping ? 'The run ended and its key was deleted.' : 'Stopping. The run sells what it holds, then its key is deleted.')
    else toast.error('The run could not be stopped. Try again shortly.')
    await loadServerRuns()
  }

  const chooseTarget = (target: Target) => {
    setDeploymentTarget(target)
    setPreflightStatus({ status: "idle", checks: [] })
  }

  const setCapitalAllocation = (value: number) => {
    if (testnet) setTestnetAllocation(value)
    else setPaperAllocation(value)
    setPreflightStatus({ status: "idle", checks: [] })
  }

  /** Only a moved slider changes the strategy's own order size, and only for this run. */
  const paperStrategy = () => strategyDSL && sizedByShare && paperAllocation !== undefined
    ? { ...strategyDSL, action: { ...strategyDSL.action, quantityValue: paperAllocation } }
    : strategyDSL

  const runChecks = async (): Promise<TestnetFunds | boolean> => {
    setPreflightStatus({ status: "running", checks: [] })
    const checks: { label: string; passed: boolean }[] = []
    let firstError: string | undefined
    let latestFunds: TestnetFunds | undefined
    const check = (label: string, error?: string) => {
      checks.push({ label, passed: !error })
      firstError ??= error
      return !error
    }

    check('Graph Connectivity & Logic Compile', validateGraph().isValid ? undefined : 'Fix the strategy graph before deploying.')
    if (deploymentTarget === 'binance_futures') {
      check('Futures trading is unavailable', 'Futures trading is unavailable. Use Binance Spot Testnet or Paper Trading.')
    } else {
      const strategy = testnet ? strategyDSL : paperStrategy()
      const rules = check('Paper strategy rules', strategy ? paperStrategyError(strategy) : 'Build a strategy first!')
      if (strategy && rules) {
        const symbol = strategy.instruments[0].symbol
        const fresh = await fetch('/api/paper-market?' + new URLSearchParams({ symbol }), {
          signal: AbortSignal.timeout(7_000),
        }).then(result => result.ok).catch(() => false)
        check('Fresh Binance Spot trade', fresh ? undefined : 'No fresh Binance Spot price is available for this pair.')
        if (testnet) latestFunds = await checkTestnet(strategy, symbol.replace('/', ''), check)
      }
    }

    const passed = checks.every(c => c.passed)
    setPreflightStatus({ status: passed ? "passed" : "failed", checks })
    if (firstError) toast.error(firstError)
    return passed && (latestFunds ?? true)
  }

  const checkTestnet = async (strategy: StrategyDSL, symbol: string, check: (label: string, error?: string) => boolean) => {
    const compatible = check('Works on spot: buys only, no leverage', testnetStrategyError(strategy))
    if (!onServer) check('Browser can keep one copy per order', navigator.locks ? undefined : 'This browser cannot stop two tabs from sending the same order. Use a current browser over HTTPS.')
    if (!check('Binance Testnet account connected', account ? undefined : 'Connect a Binance Spot Testnet account first.') || !account || !compatible) return
    try {
      await testConnection(account.id)
      const latest = await askTestnet<TestnetFunds>('/account', { id: account.id, symbol })
      setFunds(latest)
      check('Pair and balance on the testnet')
      const { budget, ratio } = testnetScale(Number(latest.freeQuote), testnetAllocation, equity)
      const largest = Math.min(largestPaperOrder(strategy, equity) * ratio, budget)
      check('Order size meets the Binance minimum', largest >= Number(latest.minimumEntry) ? undefined
        : `The largest entry would be ${usd(largest)} ${latest.quoteAsset} and needs at least ${usd(Number(latest.minimumEntry))}. Raise the allocation or the strategy's order size.`)
      await askTestnet('', { id: account.id, symbol }).then(
        () => check('Testnet order validation (no order placed)'),
        error => check('Testnet order validation (no order placed)', errorText(error)))
      return latest
    } catch (error) {
      check('Pair and balance on the testnet', errorText(error))
    }
  }

  const handleRunPreflight = async () => {
    if (await runChecks()) toast.success(testnet ? 'Pre-flight passed. Ready for Binance Spot Testnet.' : 'Pre-flight passed. Ready for Paper Sandbox.')
  }

  const startOnTestnet = async (strategy: StrategyDSL) => {
    // Checked again, because the balance sets the ratio for the whole run.
    const latest = await runChecks()
    if (typeof latest === 'boolean' || !account) return false
    const { budget, ratio } = testnetScale(Number(latest.freeQuote), testnetAllocation, equity)
    const paperStrategyId = await deployStrategy(strategy, { validate: true })
    if (!paperStrategyId) return false // The store has already said why.
    if (onServer) {
      await askTestnet('/runs', { id: account.id, paperStrategyId, allocation: testnetAllocation, storeKey: true })
      toast.success(`Strategy '${strategyName}' started in Paper Sandbox. Its trades are copied to Binance Spot Testnet around the clock.`)
      return true
    }
    startTestnetRun({
      accountId: account.id, owner: usePaperTradingStore.getState().remoteUser, paperStrategyId, name: strategyName,
      symbol: strategy.instruments[0].symbol.replace('/', ''), baseAsset: latest.baseAsset, quoteAsset: latest.quoteAsset,
      ratio, budget: decimal(budget),
    })
    toast.success(`Strategy '${strategyName}' started in Paper Sandbox. Its trades are copied to Binance Spot Testnet while AlgoText is open in this browser.`)
    return true
  }

  const handleDeploy = async () => {
    const strategy = testnet ? strategyDSL : paperStrategy()
    if (!strategy) {
      toast.error("Build a strategy first!")
      return
    }
    if (deploymentTarget === 'binance_futures') return

    setIsDeploying(true)
    try {
      if (testnet) {
        if (!await startOnTestnet(strategy)) return
      } else {
        void deployStrategy(strategy, { validate: true })
        toast.success(`Strategy '${strategyName}' started in Paper Sandbox.`)
      }

      onClose()
      router.push("/dashboard")
    } catch (error) {
      toast.error("Failed to deploy strategy: " + errorText(error))
    } finally {
      setIsDeploying(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="flex h-[600px] w-full max-w-[700px] flex-col overflow-hidden rounded-2xl border border-bg-border bg-bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-bg-border px-6 py-4">
          <div>
            <h2 className="text-[18px] font-bold text-text-primary flex items-center gap-2">
              <span>Deploy Strategy</span>
              <span className="rounded bg-accent-blue/10 px-2 py-0.5 text-[11px] font-bold text-accent-blue border border-accent-blue/20">
                Paper & Testnet
              </span>
            </h2>
            <p className="text-[12px] text-text-secondary mt-0.5">
              Run <strong className="text-text-primary">{strategyName}</strong> in Paper Sandbox or on Binance Spot Testnet. Neither uses real money.
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-2 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 scrollbar-thin scrollbar-thumb-bg-border">
          {/* Target Selection */}
          <div className="space-y-2">
            <label className="text-[12px] font-bold uppercase tracking-wider text-text-secondary">Execution Venue Target</label>
            <div className="grid grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => chooseTarget("binance_futures")}
                className={`flex flex-col rounded-xl border p-3 text-left transition-all ${
                  deploymentTarget === "binance_futures"
                    ? "border-[#F3BA2F] bg-[#F3BA2F]/10 text-text-primary shadow-[0_0_15px_rgba(243,186,47,0.15)]"
                    : "border-bg-border bg-bg-base hover:border-text-tertiary text-text-secondary"
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-[14px] text-text-primary">Binance Futures</span>
                  <Zap className="h-4 w-4 text-[#F3BA2F]" />
                </div>
                <span className="text-[11px] text-text-tertiary">Unavailable. No futures orders are sent.</span>
              </button>

              <button
                type="button"
                onClick={() => chooseTarget("binance_spot")}
                className={`flex flex-col rounded-xl border p-3 text-left transition-all ${
                  deploymentTarget === "binance_spot"
                    ? "border-accent-blue bg-accent-blue/10 text-text-primary shadow-[0_0_15px_rgba(59,130,246,0.15)]"
                    : "border-bg-border bg-bg-base hover:border-text-tertiary text-text-secondary"
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-[14px] text-text-primary">Binance Spot</span>
                  <Layers className="h-4 w-4 text-accent-blue" />
                </div>
                <span className="text-[11px] text-text-tertiary">Spot Testnet with test funds</span>
              </button>

              <button
                type="button"
                onClick={() => chooseTarget("paper")}
                className={`flex flex-col rounded-xl border p-3 text-left transition-all ${
                  deploymentTarget === "paper"
                    ? "border-accent-green bg-accent-green/10 text-text-primary shadow-[0_0_15px_rgba(34,197,94,0.15)]"
                    : "border-bg-border bg-bg-base hover:border-text-tertiary text-text-secondary"
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-[14px] text-text-primary">Paper Trading</span>
                  <Cpu className="h-4 w-4 text-accent-green" />
                </div>
                <span className="text-[11px] text-text-tertiary">$100k simulated balance, real market prices</span>
              </button>
            </div>
          </div>

          {/* Active Account Banner */}
          {testnet && (
            <div className="flex items-center justify-between rounded-xl bg-bg-base border border-bg-border p-4">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#F3BA2F] text-black font-extrabold text-sm">
                  B
                </div>
                <div>
                  <span className="text-[11px] text-text-tertiary block">Connected Account Profile</span>
                  <span className="text-[13px] font-bold text-text-primary">
                    {account ? account.name : "No Binance Testnet Account Linked"}
                  </span>
                </div>
              </div>
              {account ? (
                <div className="text-right">
                  <span className="text-[11px] text-text-tertiary block">Testnet Balance</span>
                  <span className="font-mono text-[14px] font-bold text-accent-green">
                    {account.balanceUsdt.toLocaleString()} USDT
                  </span>
                </div>
              ) : (
                <button
                  onClick={() => setIsConnectModalOpen(true, "binance")}
                  className="rounded-lg bg-accent-blue px-3 py-1.5 text-[12px] font-bold text-white hover:bg-blue-600 transition-colors"
                >
                  Connect Testnet API
                </button>
              )}
            </div>
          )}

          {/* Futures Leverage & Parameters */}
          {deploymentTarget === "binance_futures" && (
            <div className="grid grid-cols-2 gap-4 rounded-xl bg-bg-base border border-bg-border p-4">
              <div className="space-y-2">
                <div className="flex justify-between">
                  <label className="text-[12px] font-semibold text-text-secondary">Leverage Multiple</label>
                  <span className="font-mono text-[12px] font-bold text-[#F3BA2F]">1x</span>
                </div>
                <input
                  type="range"
                  min="1"
                  max="50"
                  value={1}
                  disabled
                  readOnly
                  className="w-full accent-[#F3BA2F]"
                />
                <div className="flex justify-between text-[10px] text-text-tertiary font-mono">
                  <span>1x (Spot equivalent)</span>
                  <span>25x</span>
                  <span>50x (High Risk)</span>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-[12px] font-semibold text-text-secondary">Margin Mode</label>
                <div className="flex h-9 rounded-lg bg-bg-elevated border border-bg-border p-1">
                  <button
                    type="button"
                    disabled
                    className="flex-1 rounded text-[12px] font-semibold text-text-secondary"
                  >
                    Cross Margin
                  </button>
                  <button
                    type="button"
                    disabled
                    className="flex-1 rounded text-[12px] font-semibold text-text-secondary"
                  >
                    Isolated Margin
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Capital Allocation */}
          <div className="space-y-2">
            <div className="flex justify-between">
              <label className="text-[12px] font-semibold text-text-secondary">Capital Allocation</label>
              <span className="font-mono text-[12px] font-bold text-accent-blue">{!testnet && !sizedByShare ? "Set by strategy" : `${capitalAllocation}% of ${testnet ? "Testnet Balance" : "Wallet"}`}</span>
            </div>
            <input
              type="range"
              min={Math.min(5, capitalAllocation)}
              max="100"
              value={capitalAllocation}
              disabled={deploymentTarget === "binance_futures" || (!testnet && !sizedByShare)}
              onChange={(e) => setCapitalAllocation(Number(e.target.value))}
              className="w-full accent-accent-blue"
            />
            <p className="text-[11px] text-text-tertiary">{allocationNote}</p>
            {testnet && (
              <p className="text-[11px] text-text-tertiary">
                The paper strategy decides and each of its fills is copied to the testnet, {onServer ? "even when AlgoText is closed" : "only while AlgoText is open in this browser"}. Entries older than two minutes are skipped. Exits sell only what this run bought. Stopping all trading also sells it and ends the run.
                {lastRun && ` Latest run: ${lastRun.name}${lastRun.endedAt ? " (ended)" : ""}. ${lastRun.message ?? "No testnet orders yet."}`}
              </p>
            )}
            {testnet && signedIn && serverRuns?.available && (
              <label className="flex items-start gap-2 text-[11px] text-text-secondary">
                <input type="checkbox" checked={keepRunning} onChange={event => setKeepRunning(event.target.checked)} className="mt-0.5 accent-accent-blue" />
                <span>Keep trading when I close AlgoText. This stores my testnet key, encrypted, until the run ends.</span>
              </label>
            )}
            {testnet && activeServerRun && (
              <p className="text-[11px] text-text-tertiary">
                Running around the clock: {activeServerRun.name}. {activeServerRun.message ?? "No testnet orders yet."}{" "}
                <button type="button" onClick={() => void stopServerRun(activeServerRun)} className="font-semibold text-accent-blue hover:underline">
                  {activeServerRun.stopping ? "Delete key now" : "Stop run"}
                </button>
              </p>
            )}
          </div>

          {/* Pre-flight Check Section */}
          <div className="space-y-3 rounded-xl border border-bg-border bg-bg-base p-4">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-bold uppercase tracking-wider text-text-secondary flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-accent-blue" />
                Pre-Flight System Check
              </span>
              <button
                type="button"
                onClick={handleRunPreflight}
                className="flex items-center gap-1 text-[12px] font-semibold text-accent-blue hover:underline"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${preflightStatus.status === "running" ? "animate-spin" : ""}`} />
                Run Pre-Flight
              </button>
            </div>

            {preflightStatus.checks.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-bg-border">
                {preflightStatus.checks.map((chk, i) => (
                  <div key={i} className="flex items-center justify-between text-[12px]">
                    <span className="text-text-secondary">{chk.label}</span>
                    {chk.passed ? (
                      <span className="flex items-center gap-1 text-accent-green font-semibold">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Passed
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 text-accent-red font-semibold">
                        <AlertCircle className="h-3.5 w-3.5" /> Action Required
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between border-t border-bg-border bg-bg-base px-6 py-4">
          <div className="flex items-center gap-2 text-[12px] text-text-tertiary">
            <ShieldCheck className="h-4 w-4 text-accent-green" />
            <span>{testnet ? "Testnet keys only. Real funds cannot be used." : "Simulated trading. No real orders."}</span>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="rounded-xl border border-bg-border bg-bg-surface px-4 py-2.5 text-[13px] font-semibold text-text-secondary hover:bg-bg-elevated transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleDeploy}
              disabled={isDeploying || deploymentTarget === "binance_futures"}
              className="flex items-center gap-2 rounded-xl bg-accent-green px-6 py-2.5 text-[13px] font-bold text-white hover:bg-green-600 shadow-lg shadow-green-500/20 disabled:opacity-50 transition-all cursor-pointer"
            >
              {isDeploying ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" /> Starting...
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" /> {deploymentTarget === "paper" ? "Deploy to Paper Sandbox" : testnet ? "Deploy to Testnet" : "Unavailable"}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
