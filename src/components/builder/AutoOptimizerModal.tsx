"use client"

import * as React from "react"
import { X, Sparkles, Sliders, RefreshCw, CheckCircle2, TrendingUp, ShieldCheck, Flame, ArrowRight, Dna } from "lucide-react"
import { useBuilderStore } from "@/store/useBuilderStore"
import { describeGenes, inSampleShare, optimizeStrategy, tunableGenes, type CandidateChromosome, type OptimizationResult, type PeriodMetrics } from "@/lib/optimizer/geneticEngine"
import { signedPercent } from "@/lib/builder/monteCarlo"
import { toast } from "sonner"

interface AutoOptimizerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const day = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10)

function PeriodComparison({ early, late }: { early: PeriodMetrics; late: PeriodMetrics }) {
  const rows = [
    { label: 'Sharpe Ratio', value: (metrics: PeriodMetrics) => metrics.sharpeRatio.toFixed(2), color: () => 'text-text-primary' },
    { label: 'Total Return', value: (metrics: PeriodMetrics) => signedPercent(metrics.totalReturnPct), color: (metrics: PeriodMetrics) => metrics.totalReturnPct >= 0 ? 'text-accent-green' : 'text-accent-red' },
    { label: 'Max Drawdown', value: (metrics: PeriodMetrics) => `-${metrics.maxDrawdownPct.toFixed(1)}%`, color: () => 'text-accent-red' },
    { label: 'Trades', value: (metrics: PeriodMetrics) => String(metrics.trades), color: () => 'text-text-primary' },
  ]
  return (
    <>
      <div className="flex justify-between text-[11px] text-text-tertiary">
        <span />
        <span className="flex gap-4"><span className="w-20 text-right">Tuned on</span><span className="w-20 text-right">Held back</span></span>
      </div>
      {rows.map(({ label, value, color }) => (
        <div key={label} className="flex justify-between text-[13px]">
          <span className="text-text-secondary">{label}:</span>
          <span className="flex gap-4">
            <strong className={`w-20 text-right font-mono ${color(early)}`}>{value(early)}</strong>
            <strong className={`w-20 text-right font-mono ${color(late)}`}>{value(late)}</strong>
          </span>
        </div>
      ))}
    </>
  )
}

export function AutoOptimizerModal({ isOpen, onClose }: AutoOptimizerModalProps) {
  const { strategyDSL, strategyName, updateStrategy, backtestCapital, backtestDays, backtestFeeRate, backtestSlippage } = useBuilderStore()

  const [targetMetric, setTargetMetric] = React.useState<"SHARPE" | "WIN_RATE" | "MIN_DRAWDOWN">("SHARPE")
  const [generations, setGenerations] = React.useState<number>(30)
  const [isOptimizing, setIsOptimizing] = React.useState(false)
  const [results, setResults] = React.useState<OptimizationResult | null>(null)
  const [selectedCandidate, setSelectedCandidate] = React.useState<CandidateChromosome | null>(null)

  const [progress, setProgress] = React.useState(0)
  // The result belongs to one strategy, so an edit on the canvas makes it stale.
  const [tunedStrategy, setTunedStrategy] = React.useState(strategyDSL)
  const requestRef = React.useRef<AbortController | null>(null)
  React.useEffect(() => {
    if (isOpen) return
    requestRef.current?.abort()
  }, [isOpen])
  React.useEffect(() => () => requestRef.current?.abort(), [])

  if (!isOpen) return null

  const currentResults = tunedStrategy === strategyDSL ? results : null
  const genes = strategyDSL ? tunableGenes(strategyDSL) : []

  const handleRunOptimizer = async () => {
    if (!strategyDSL) return
    requestRef.current?.abort()
    const request = new AbortController()
    requestRef.current = request
    setIsOptimizing(true)
    setResults(null)
    setSelectedCandidate(null)
    setProgress(0)
    try {
      const optimized = await optimizeStrategy(strategyDSL, {
        config: { capital: backtestCapital, days: backtestDays, feeRate: backtestFeeRate, slippage: backtestSlippage, benchmark: '' },
        target: targetMetric, generations, signal: request.signal, onProgress: setProgress,
      })
      setResults(optimized)
      setTunedStrategy(strategyDSL)
      setSelectedCandidate(optimized.bestChromosome)
      toast.success(`Tested ${optimized.evaluated} parameter combinations on real candles.`)
    } catch (error: unknown) {
      if (!request.signal.aborted) toast.error(error instanceof Error ? error.message : 'The optimizer could not run.')
    } finally {
      if (requestRef.current === request) setIsOptimizing(false)
    }
  }

  const handleApplyParameters = () => {
    if (!selectedCandidate || !currentResults) return
    updateStrategy({ ...selectedCandidate.strategy, name: strategyName.endsWith('(Tuned)') ? strategyName : `${strategyName} (Tuned)` })
    toast.success('Applied the selected parameters to the canvas.')
    onClose()
  }

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md animate-in fade-in duration-200">
      <div className="flex h-[660px] w-full max-w-[840px] flex-col overflow-hidden rounded-2xl border border-bg-border bg-bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-bg-border px-6 py-4">
          <div>
            <h2 className="text-[18px] font-bold text-text-primary flex items-center gap-2">
              <Dna className="h-5 w-5 text-accent-blue" />
              <span>AI Genetic Parameter Auto-Optimizer</span>
              <span className="rounded bg-accent-blue/10 px-2 py-0.5 text-[11px] font-bold text-accent-blue border border-accent-blue/20">
                Held-Back Test
              </span>
            </h2>
            <p className="text-[12px] text-text-secondary mt-0.5">
              Tunes the numbers in the rules of <strong className="text-text-primary">{strategyName}</strong> on the first {inSampleShare * 100}% of {backtestDays} days, then tests them on the rest.
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-2 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 scrollbar-thin scrollbar-thumb-bg-border">
          {/* Controls Row */}
          <div className="grid grid-cols-2 gap-4 rounded-xl border border-bg-border bg-bg-base p-4">
            <div className="space-y-1.5">
              <label className="text-[12px] font-bold uppercase tracking-wider text-text-secondary">Optimization Fitness Goal</label>
              <select
                value={targetMetric}
                onChange={(e) => setTargetMetric(e.target.value as any)}
                className="h-10 w-full rounded-xl border border-bg-border bg-bg-surface px-3 text-[13px] font-semibold text-text-primary outline-none focus:border-accent-blue cursor-pointer"
              >
                <option value="SHARPE">Maximize Sharpe Ratio (Best Risk-Adjusted)</option>
                <option value="WIN_RATE">Maximize Win Rate (%)</option>
                <option value="MIN_DRAWDOWN">Minimize Max Drawdown (%)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-bold uppercase tracking-wider text-text-secondary">Evolution Generations</label>
              <div className="flex items-center gap-3">
                <input
                  type="range"
                  min="10"
                  max="100"
                  step="10"
                  value={generations}
                  onChange={(e) => setGenerations(Number(e.target.value))}
                  disabled={isOptimizing}
                  className="flex-1 accent-accent-blue"
                />
                <span className="font-mono text-[13px] font-bold text-accent-blue w-12 text-right">{generations} Gen</span>
              </div>
            </div>
          </div>

          {/* Action Trigger */}
          {!currentResults && (
            <div className="flex flex-col items-center justify-center p-12 text-center rounded-2xl border border-dashed border-bg-border bg-bg-base">
              <Sparkles className="h-10 w-10 text-accent-blue mb-3 animate-pulse" />
              <h3 className="text-[16px] font-bold text-text-primary mb-1">Ready to Evolve Parameters</h3>
              <p className="text-[13px] text-text-secondary max-w-[480px] mb-6">
                {genes.length
                  ? `The search tries up to ${generations * 10} combinations of ${genes.map(gene => gene.label).join(', ')}. The rules themselves stay the same.`
                  : 'This strategy has no numbers to tune.'}
              </p>
              <button
                onClick={handleRunOptimizer}
                disabled={isOptimizing || !genes.length}
                className="flex items-center gap-2 rounded-xl bg-accent-blue px-6 py-2.5 text-[13px] font-bold text-white hover:bg-blue-600 shadow-lg shadow-blue-500/20 disabled:opacity-50 transition-all"
              >
                {isOptimizing ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" /> {progress ? `Generation ${progress} of ${generations}...` : 'Loading candles...'}
                  </>
                ) : (
                  <>
                    <Flame className="h-4 w-4 text-amber-300" /> Run Genetic Auto-Optimizer
                  </>
                )}
              </button>
            </div>
          )}

          {/* Results Display */}
          {currentResults && (
            <div className="space-y-4">
              <p className="text-[12px] text-text-secondary">
                Tuned on {day(currentResults.period.from)} to {day(currentResults.period.splitAt)}. Held back {day(currentResults.period.splitAt)} to {day(currentResults.period.through)}, which the search never saw. A candidate that is good on the left and poor on the right is fitted to the past.
              </p>
              {/* Baseline vs selected candidate */}
              <div className="grid grid-cols-2 gap-4">
                <div className="rounded-xl border border-bg-border bg-bg-base p-4 space-y-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-text-tertiary">Current Strategy</span>
                  <PeriodComparison early={currentResults.baselineMetrics} late={currentResults.baselineOutOfSample} />
                </div>

                <div className="rounded-xl border border-accent-green/30 bg-accent-green/10 p-4 space-y-2 shadow-sm">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-accent-green flex items-center gap-1">
                    <Sparkles className="h-3.5 w-3.5" /> Selected Candidate (Gen {(selectedCandidate ?? currentResults.bestChromosome).generation})
                  </span>
                  <PeriodComparison early={(selectedCandidate ?? currentResults.bestChromosome).metrics} late={(selectedCandidate ?? currentResults.bestChromosome).outOfSample} />
                </div>
              </div>

              {/* Top 5 Candidates List */}
              <div className="space-y-2">
                <span className="text-[12px] font-bold uppercase tracking-wider text-text-secondary">Best Candidates, Ranked Without the Held-Back Period</span>
                <div className="space-y-2">
                  {currentResults.topCandidates.map((cand) => {
                    const isSelected = selectedCandidate?.id === cand.id
                    return (
                      <button
                        key={cand.id}
                        onClick={() => setSelectedCandidate(cand)}
                        className={`flex w-full items-center justify-between rounded-xl border p-3.5 text-left transition-all ${
                          isSelected
                            ? "border-accent-blue bg-accent-blue/10 shadow-sm"
                            : "border-bg-border bg-bg-base hover:border-text-tertiary"
                        }`}
                      >
                        <div className="flex items-center gap-4">
                          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-bg-elevated font-mono font-bold text-xs text-accent-blue">
                            G{cand.generation}
                          </div>
                          <div>
                            <div className="font-mono text-[12.5px] font-bold text-text-primary">
                              {describeGenes(currentResults.genes, cand.genes)}
                            </div>
                            <span className="text-[11px] text-text-tertiary">
                              Fitness Score: <strong className="text-accent-blue">{cand.metrics.score}</strong> | Win Rate: {cand.metrics.winRatePct}% | {cand.metrics.trades} trades
                            </span>
                          </div>
                        </div>

                        <div className="text-right font-mono text-[13px]">
                          <span className={`block font-bold ${cand.outOfSample.totalReturnPct >= 0 ? 'text-accent-green' : 'text-accent-red'}`}>{signedPercent(cand.outOfSample.totalReturnPct)}</span>
                          <span className="text-[11px] text-text-tertiary">Held back ({signedPercent(cand.metrics.totalReturnPct)} tuned)</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between border-t border-bg-border bg-bg-base px-6 py-4">
          <div className="flex items-center gap-2 text-[12px] text-text-tertiary">
            <ShieldCheck className="h-4 w-4 text-accent-green" />
            <span>Closed Binance Spot candles • Past results do not predict future ones</span>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="rounded-xl border border-bg-border bg-bg-surface px-4 py-2.5 text-[13px] font-semibold text-text-secondary hover:bg-bg-elevated transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleApplyParameters}
              disabled={!selectedCandidate || !currentResults}
              className="flex items-center gap-2 rounded-xl bg-accent-green px-6 py-2.5 text-[13px] font-bold text-white hover:bg-green-600 shadow-lg shadow-green-500/20 disabled:opacity-50 transition-all"
            >
              <CheckCircle2 className="h-4 w-4" /> Apply Parameters to Canvas
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
