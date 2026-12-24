"use client"

import * as React from "react"
import { 
  X, ShieldCheck, AlertTriangle, CheckCircle2, RefreshCw, FileText, 
  Lock, ArrowRight, Download, Copy, ExternalLink, Sliders, ShieldAlert, Cpu
} from "lucide-react"
import { useBuilderStore, type GraphValidationResult } from "@/store/useBuilderStore"
import { riskDistances } from "@/lib/builder/strategyGraph"
import type { StrategyDSL } from "@/lib/types/strategy"
import { paperStrategyError } from "@/lib/paper/strategy"
import { toast } from "sonner"

interface ComplianceAuditModalProps {
  isOpen: boolean
  onClose: () => void
  onProceedToDeploy?: () => void
}

interface ComplianceCheck {
  id: string
  title: string
  category: "RISK" | "COMPLIANCE" | "EXECUTION" | "LATENCY"
  description: string
  status: "PASS" | "WARN" | "FAIL"
  details: string
  metric: string
}

function sizeCheck(strategy: StrategyDSL | null): Pick<ComplianceCheck, 'status' | 'details' | 'metric'> {
  if (!strategy) return { status: 'FAIL', details: 'Build a strategy first.', metric: '—' }
  const { quantityType = 'PERCENT_OF_ACCOUNT', quantityValue = 10, leverage: actionLeverage } = strategy.action
  const leverage = actionLeverage ?? strategy.riskParameters.leverage ?? 1
  if (quantityType === 'PERCENT_OF_ACCOUNT') {
    const exposure = quantityValue * leverage
    return {
      status: exposure <= 50 ? 'PASS' : 'WARN',
      details: `Each entry uses ${quantityValue}% of the account${leverage > 1 ? ` at ${leverage}x, an exposure of ${exposure}%` : ''}. The guideline is 50% or less.`,
      metric: `${exposure}% exposure`,
    }
  }
  if (quantityType === 'VOLATILITY_RISK_PCT') {
    return {
      status: quantityValue <= 2 ? 'PASS' : 'WARN',
      details: `Each entry risks ${quantityValue}% of the account between the entry and the stop. The guideline is 2% or less.`,
      metric: `${quantityValue}% at risk`,
    }
  }
  const amount = quantityType === 'SHARES' ? `${quantityValue} units` : quantityType === 'KELLY_CRITERION' ? `Kelly ${quantityValue}` : `$${quantityValue}`
  return { status: 'PASS', details: `Each entry uses ${amount}, whatever the account size is.`, metric: amount }
}

export function strategyChecks(strategy: StrategyDSL | null, graph: GraphValidationResult): ComplianceCheck[] {
  const paperError = strategy ? paperStrategyError(strategy) : undefined
  const risk = strategy?.riskParameters
  const { stop, trailing } = riskDistances(risk)
  const limits = [stop && `stop loss at ${stop}`, trailing && `trailing stop at ${trailing}`].filter(Boolean).join(' and ')
  return [
    {
      id: "chk-1", title: "Position Size", category: "RISK",
      description: "Compares the size of one entry with a common guideline.",
      ...sizeCheck(strategy),
    },
    {
      id: "chk-2", title: "Stop Loss", category: "RISK",
      description: "Requires a stop loss or a trailing stop, as a percentage or an ATR distance.",
      status: limits ? "PASS" : "FAIL",
      details: limits
        ? `The strategy has a ${limits}.${stop?.includes('ATR') || trailing?.includes('ATR') ? ' ATR distances are read at entry and stay fixed for the position.' : ''}`
        : "No stop loss is defined. Add one so that losses are limited.",
      metric: stop ?? (trailing ? `Trail ${trailing}` : "MISSING"),
    },
    {
      id: "chk-3", title: "Canvas Connections", category: "EXECUTION",
      description: "Checks that the canvas has a start, an entry rule and an order, and that its settings agree.",
      status: !graph.isValid ? "FAIL" : graph.warnings.length ? "WARN" : "PASS",
      details: graph.errors[0] ?? graph.warnings[0] ?? "Every block is connected and no settings conflict.",
      metric: graph.isValid ? graph.warnings.length ? `${graph.warnings.length} warnings` : "Connected" : `${graph.errors.length} errors`,
    },
    {
      id: "chk-4", title: "Paper Trading Rules", category: "EXECUTION",
      description: "Checks that the paper trading engine supports the pair, indicators, position size and risk rules.",
      status: strategy && !paperError ? "PASS" : "FAIL",
      details: !strategy ? "Build a strategy first." : paperError ?? "The paper trading engine can run every rule in this strategy.",
      metric: strategy && !paperError ? "Supported" : "Not supported",
    },
  ]
}

export function ComplianceAuditModal({ isOpen, onClose, onProceedToDeploy }: ComplianceAuditModalProps) {
  const { strategyDSL, strategyName, tradingPair, validateGraph } = useBuilderStore()
  const [isAuditing, setIsAuditing] = React.useState(false)
  const [auditTimestamp, setAuditTimestamp] = React.useState<string>("")
  const [activeTab, setActiveTab] = React.useState<"ALL" | "PASS" | "WARN">("ALL")

  const graphValidation = validateGraph()

  const checks = strategyChecks(strategyDSL, graphValidation)

  // Run full compliance audit
  const handleRunAudit = React.useCallback(async () => {
    setIsAuditing(true)
    await new Promise(r => setTimeout(r, 650))
    const now = new Date()
    setAuditTimestamp(now.toUTCString())
    setIsAuditing(false)
    toast.success("Strategy checks complete.")
  }, [])

  React.useEffect(() => {
    if (isOpen && !auditTimestamp) {
      handleRunAudit()
    }
  }, [isOpen, auditTimestamp, handleRunAudit])

  if (!isOpen) return null

  const filteredChecks = activeTab === "ALL" 
    ? checks 
    : checks.filter(c => c.status === activeTab)

  const passCount = checks.filter(c => c.status === "PASS").length
  const warnCount = checks.filter(c => c.status === "WARN").length
  const failCount = checks.filter(c => c.status === "FAIL").length
  const isCompliant = failCount === 0

  const handleExportCertificate = () => {
    const cert = {
      institution: "AlgoText strategy checks",
      strategy: strategyName,
      tradingPair,
      timestamp: auditTimestamp,
      score: `${passCount}/${checks.length} Passed`,
      auditedRules: checks
    }

    const blob = new Blob([JSON.stringify(cert, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `compliance-audit-${strategyName.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
    toast.success("Downloaded the check results")
  }

  return (
    <div className="fixed inset-0 z-[250] flex items-center justify-center bg-black/85 p-4 backdrop-blur-md animate-in fade-in duration-150">
      <div className="flex w-full max-w-[800px] flex-col overflow-hidden rounded-2xl border border-bg-border bg-bg-surface shadow-2xl">
        
        {/* Header */}
        <div className="flex items-center justify-between border-b border-bg-border px-6 py-4 bg-bg-base">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 shadow-sm">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-text-primary">Pre-Flight Strategy Checks</h2>
                <span className="rounded-full bg-accent-blue/10 px-2.5 py-0.5 text-[10px] font-bold text-accent-blue border border-accent-blue/20">
                  Automatic Checks
                </span>
              </div>
              <p className="text-xs text-text-secondary">Mandatory pre-deployment verification for {strategyName} ({tradingPair})</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="rounded-lg p-2 text-text-tertiary hover:bg-bg-elevated hover:text-text-primary transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Audit Scorecard Bar */}
        <div className="grid grid-cols-4 gap-3 p-5 border-b border-bg-border bg-bg-surface font-mono text-xs text-center">
          <div className="bg-bg-base p-3 rounded-xl border border-bg-border">
            <span className="text-[10px] text-text-tertiary uppercase block">Status</span>
            <span className={`text-sm font-black ${isCompliant ? 'text-emerald-500' : 'text-accent-red'}`}>
              {isCompliant ? "PASSED" : "ACTION REQUIRED"}
            </span>
          </div>

          <div className="bg-bg-base p-3 rounded-xl border border-bg-border">
            <span className="text-[10px] text-text-tertiary uppercase block">Passed Rules</span>
            <span className="text-sm font-black text-emerald-500">{passCount} / {checks.length}</span>
          </div>

          <div className="bg-bg-base p-3 rounded-xl border border-bg-border">
            <span className="text-[10px] text-text-tertiary uppercase block">Warnings</span>
            <span className="text-sm font-black text-amber-500">{warnCount}</span>
          </div>

          <div className="bg-bg-base p-3 rounded-xl border border-bg-border">
            <span className="text-[10px] text-text-tertiary uppercase block">Failed</span>
            <span className="text-sm font-black text-accent-red">{failCount}</span>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="flex items-center justify-between px-6 pt-3 pb-2 border-b border-bg-border bg-bg-base/60 text-xs">
          <div className="flex items-center gap-2">
            {(["ALL", "PASS", "WARN"] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={`px-3 py-1 rounded-lg font-bold transition-all ${
                  activeTab === tab 
                    ? "bg-accent-blue text-white shadow-sm" 
                    : "text-text-secondary hover:text-text-primary"
                }`}
              >
                {tab === "ALL" ? `All Checks (${checks.length})` : tab === "PASS" ? `Passed (${passCount})` : `Warnings (${warnCount})`}
              </button>
            ))}
          </div>

          <button
            onClick={handleRunAudit}
            disabled={isAuditing}
            className="flex items-center gap-1.5 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isAuditing ? 'animate-spin' : ''}`} />
            <span>Re-Audit Rules</span>
          </button>
        </div>

        {/* Checks List */}
        <div className="p-6 space-y-3 overflow-y-auto max-h-[50vh]">
          {filteredChecks.map(chk => (
            <div
              key={chk.id}
              className={`p-4 rounded-xl border transition-all flex items-start justify-between gap-4 ${
                chk.status === "PASS"
                  ? "border-emerald-500/20 bg-emerald-500/5"
                  : chk.status === "WARN"
                  ? "border-amber-500/20 bg-amber-500/5"
                  : "border-accent-red/20 bg-accent-red/5"
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${
                    chk.status === "PASS" ? "bg-emerald-500" : chk.status === "WARN" ? "bg-amber-500" : "bg-accent-red"
                  }`} />
                  <span className="font-bold text-sm text-text-primary">{chk.title}</span>
                  <span className="rounded bg-bg-elevated px-2 py-0.5 text-[10px] font-bold text-text-tertiary font-mono">
                    {chk.category}
                  </span>
                </div>
                <p className="text-xs text-text-secondary leading-relaxed">{chk.description}</p>
                <div className="pt-1 text-[11px] font-mono text-text-tertiary">
                  <span className="text-text-secondary font-bold">Verification: </span>{chk.details}
                </div>
              </div>

              <div className="text-right shrink-0">
                <span className={`px-2.5 py-1 rounded-full text-xs font-bold font-mono inline-block border ${
                  chk.status === "PASS" 
                    ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/30" 
                    : chk.status === "WARN" 
                    ? "bg-amber-500/10 text-amber-500 border-amber-500/30" 
                    : "bg-accent-red/10 text-accent-red border-accent-red/30"
                }`}>
                  {chk.metric}
                </span>
              </div>
            </div>
          ))}
        </div>

        {/* Footer Actions */}
        <div className="p-5 border-t border-bg-border bg-bg-base flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-text-tertiary font-mono">
            <Lock className="h-3.5 w-3.5 text-accent-blue" />
            <span>Audited at: {auditTimestamp || "Pending"}</span>
          </div>

          <div className="flex items-center gap-2.5 w-full sm:w-auto">
            <button
              onClick={handleExportCertificate}
              className="flex-1 sm:flex-initial px-4 py-2.5 rounded-xl border border-bg-border bg-bg-surface hover:bg-bg-elevated text-xs font-bold text-text-primary transition-all flex items-center justify-center gap-2 shadow-sm"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Results (JSON)</span>
            </button>

            <button
              onClick={() => {
                onClose()
                if (onProceedToDeploy) onProceedToDeploy()
              }}
              disabled={!isCompliant}
              className="flex-1 sm:flex-initial px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white transition-all flex items-center justify-center gap-2 shadow-md shadow-emerald-500/20 disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>Approve & Proceed to Deploy</span>
            </button>
          </div>
        </div>

      </div>
    </div>
  )
}
