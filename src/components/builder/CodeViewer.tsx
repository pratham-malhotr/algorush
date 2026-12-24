"use client"

import * as React from "react"
import { useBuilderStore } from "@/store/useBuilderStore"
import { Copy, Check, Terminal, Download, FileCode, Play, Sparkles } from "lucide-react"
import { generateNodeMonitor, generatePineScriptV5, generatePythonCCXT } from "@/lib/generators/codeGenerators"
import { QuantScratchpad } from "@/components/builder/QuantScratchpad"
import { toast } from "sonner"

export type CodeViewTab = 'python' | 'pinescript' | 'nodejs' | 'json' | 'scratchpad';

export function CodeViewer() {
  const { strategyDSL, strategyName } = useBuilderStore()
  const [copied, setCopied] = React.useState(false)
  const [tab, setTab] = React.useState<CodeViewTab>('python')

  const getCode = () => {
    if (!strategyDSL) return 'No strategy configured yet.';
    if (tab === 'python') return generatePythonCCXT(strategyDSL);
    if (tab === 'pinescript') return generatePineScriptV5(strategyDSL);
    if (tab === 'nodejs') return generateNodeMonitor(strategyDSL);
    if (tab === 'json') return JSON.stringify(strategyDSL, null, 2);
    return "";
  }

  const code = getCode();

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    toast.success("Code copied to clipboard");
    setTimeout(() => setCopied(false), 2000);
  }

  const handleDownload = () => {
    if (tab === 'scratchpad') return;
    const extMap: Record<string, string> = { python: "py", pinescript: "pine", nodejs: "js", json: "json" };
    const filename = `${strategyName.toLowerCase().replace(/[^a-z0-9]/g, '_')}.${extMap[tab] || 'txt'}`;
    const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    toast.success(`Downloaded ${filename}`);
  }

  if (tab === 'scratchpad') {
    return (
      <div className="flex flex-1 flex-col border-t border-bg-border bg-bg-surface overflow-hidden h-full">
        <div className="flex h-[36px] shrink-0 items-center justify-between border-b border-bg-border bg-bg-base px-3">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setTab('python')}
              className="text-[11.5px] text-text-secondary hover:text-text-primary px-2 py-0.5 rounded"
            >
              ← Back to Code Viewer
            </button>
            <div className="h-3 w-px bg-bg-border" />
            <span className="text-[11.5px] font-bold text-accent-green flex items-center gap-1">
              <Sparkles className="h-3.5 w-3.5" /> Scratchpad on Binance Spot candles
            </span>
          </div>

          <div className="flex rounded-md bg-bg-elevated p-0.5 border border-bg-border">
            <button
              onClick={() => setTab("python")}
              className="px-2 py-0.5 text-[11px] font-semibold text-text-secondary rounded"
            >
              Python
            </button>
            <button
              onClick={() => setTab("pinescript")}
              className="px-2 py-0.5 text-[11px] font-semibold text-text-secondary rounded"
            >
              PineScript
            </button>
            <button
              onClick={() => setTab("nodejs")}
              className="px-2 py-0.5 text-[11px] font-semibold text-text-secondary rounded"
            >
              Node.js
            </button>
            <button
              onClick={() => setTab("scratchpad")}
              className="px-2 py-0.5 text-[11px] font-bold bg-accent-blue text-white rounded"
            >
              Scratchpad (Backtest)
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-hidden">
          <QuantScratchpad />
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col border-t border-bg-border bg-bg-surface overflow-hidden shadow-sm h-full">
      <div className="flex h-[40px] shrink-0 items-center justify-between border-b border-bg-border bg-bg-base px-4">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 text-[12px] font-bold text-text-primary">
            <Terminal className="h-4 w-4 text-accent-blue" />
            <span>Code Export & Simulator</span>
          </div>

          <div className="h-4 w-px bg-bg-border" />

          <div className="flex rounded-lg bg-bg-elevated p-0.5 border border-bg-border">
            <button
              onClick={() => setTab("python")}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors ${tab === "python" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              main.py (Python)
            </button>
            <button
              onClick={() => setTab("pinescript")}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors ${tab === "pinescript" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              strategy.pine (TradingView)
            </button>
            <button
              onClick={() => setTab("nodejs")}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors ${tab === "nodejs" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              index.js (Node.js)
            </button>
            <button
              onClick={() => setTab("json")}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors ${tab === "json" ? "bg-accent-blue text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              strategy_dsl.json
            </button>
            <button
              onClick={() => setTab("scratchpad")}
              className="px-2.5 py-1 text-[11px] font-bold rounded-md bg-accent-green/20 text-accent-green border border-accent-green/30 hover:bg-accent-green hover:text-white transition-all flex items-center gap-1 ml-1"
            >
              <Play className="h-3 w-3 fill-current" />
              Quant Scratchpad & Backtest
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button 
            onClick={handleDownload}
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download .{tab === 'python' ? 'py' : tab === 'pinescript' ? 'pine' : tab === 'nodejs' ? 'js' : 'json'}</span>
          </button>

          <button 
            onClick={handleCopy}
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] text-text-secondary hover:bg-bg-elevated hover:text-text-primary transition-colors"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-accent-green" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copied' : 'Copy Code'}</span>
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-auto p-4 bg-bg-base border-t border-bg-border">
        <pre className="font-mono text-[12.5px] text-text-primary leading-relaxed">
          <code>{code}</code>
        </pre>
      </div>
    </div>
  )
}
