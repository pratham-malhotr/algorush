import { create } from 'zustand'
import {
  Connection,
  Edge,
  EdgeChange,
  Node,
  NodeChange,
  addEdge,
  OnNodesChange,
  OnEdgesChange,
  OnConnect,
  applyNodeChanges,
  applyEdgeChanges,
} from 'reactflow'
import type { BacktestResult } from '@/lib/backtester/engine'
import { loadHistoricalMarket, simulateHistoricalMarket, type BacktestConfig, type HistoricalBacktest } from '@/lib/builder/backtestHistory'
import { getBuilderLearningStorage, learnBuilderLessons, learnBuilderOutcome } from '@/lib/builder/learning'
import { conditionLabel, projectStrategyGraph } from '@/lib/builder/strategyGraph'
import { StrategyDSLSchema, TimeframeSchema, type StrategyDSL, type Condition } from '@/lib/types/strategy'
import { latestCloseTime } from '@/lib/paper/market'
import { toast } from 'sonner'
import { normalizeStrategyDSL } from '@/lib/parser/strategyNormalizer'
import { useAuthStore } from '@/store/useAuthStore'

export type StrategyStatus = "Draft" | "Live" | "Paused"

export type AiModelType = 
  | 'claude-3-7-sonnet'
  | 'claude-3-5-sonnet'
  | 'groq-gpt-120b' 
  | 'groq-qwen-27b' 
  | 'gemini-2.5-flash' 
  | 'gemini-2.5-pro' 
  | 'gemini-3.8-flash' 
  | 'gemini-2.0-flash' 
  | 'gemini-1.5-pro' 
  | 'gemini-1.5-flash-8b' 
  | 'gemini-1.5-flash' 
  | 'local';

export type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  metadata?: {
    modelUsed?: string;
    isAi?: boolean;
    reasoning?: string;
    pendingStrategy?: { draft: string; missing: 'market' | 'side' | 'entry' };
    riskAssessment?: string;
    suggestedTweaks?: string[];
    strategy?: StrategyDSL;
    latencyMs?: number;
    needsApiKey?: boolean;
    fallbackReason?: string;
    failoverNotice?: string;
    provider?: string;
    verificationAudit?: {
      verified: boolean;
      score: number;
      checksPassed: string[];
      correctionsApplied: string[];
      directionalAlignment?: 'LONG_ALIGNED' | 'SHORT_ALIGNED' | 'NEUTRAL';
      riskRewardRatio?: string;
      liquidationRisk?: 'VERY_LOW' | 'LOW' | 'MODERATE' | 'HIGH' | 'EXTREME';
      estimatedLiquidationDistancePct?: number;
    };
    backtestResult?: BacktestResult;
  };
};

export interface GraphValidationResult {
  isValid: boolean;
  warnings: string[];
  errors: string[];
}

type CanvasSnapshot = { nodes: Node[]; edges: Edge[] }

export interface BuildupReport {
  strategy: StrategyDSL;
  prompt: string;
  modelUsed: string;
  isAi: boolean;
  reasoning?: string;
  riskAssessment?: string;
  suggestedTweaks?: string[];
  verificationAudit?: {
    verified: boolean;
    score: number;
    checksPassed: string[];
    correctionsApplied: string[];
    directionalAlignment?: 'LONG_ALIGNED' | 'SHORT_ALIGNED' | 'NEUTRAL';
    riskRewardRatio?: string;
    liquidationRisk?: 'VERY_LOW' | 'LOW' | 'MODERATE' | 'HIGH' | 'EXTREME';
    estimatedLiquidationDistancePct?: number;
  };
  backtestResult?: HistoricalBacktest;
  backtestError?: string;
  timestamp: number;
}

interface BuilderState {
  nodes: Node[]
  edges: Edge[]
  strategyDSL: StrategyDSL | null
  strategyName: string
  strategyStatus: StrategyStatus
  exchange: string
  tradingPair: string
  timeframe: string
  allocation: number
  maxPerTrade: number
  selectedNodeId: string | null
  isBacktestDrawerOpen: boolean
  isBacktesting: boolean
  backtestResult: BacktestResult | null
  backtestHistory: HistoricalBacktest['history'] | null
  backtestError: string | null
  chatHistory: ChatMessage[]
  isAnimatingBuild: boolean
  
  // Natural Language Strategy Studio & Buildup Hub
  isPromptStudioOpen: boolean
  setIsPromptStudioOpen: (isOpen: boolean) => void
  promptStudioTab: 'freeform' | 'builder' | 'presets'
  setPromptStudioTab: (tab: 'freeform' | 'builder' | 'presets') => void
  promptDraft: string
  setPromptDraft: (draft: string) => void
  isBuildupHubOpen: boolean
  setIsBuildupHubOpen: (isOpen: boolean) => void
  buildupPipelineStage: number // 0: idle, 1: tokenizing, 2: risk audit, 3: DAG graph, 4: code synthesis, 5: backtest, 6: done
  setBuildupPipelineStage: (stage: number) => void
  lastBuildupReport: BuildupReport | null
  setLastBuildupReport: (report: BuildupReport | null) => void
  executeFullEndToEndBuild: (textToParse: string) => Promise<boolean>

  // AI Copilot Model & API Key
  aiModel: AiModelType
  setAiModel: (model: AiModelType) => void
  claudeApiKey: string
  setClaudeApiKey: (key: string) => void
  groqApiKey: string
  setGroqApiKey: (key: string) => void
  geminiApiKey: string
  setGeminiApiKey: (key: string) => void
  isGeminiModalOpen: boolean
  setIsGeminiModalOpen: (isOpen: boolean) => void

  // Undo/Redo stack
  history: CanvasSnapshot[]
  historyIndex: number
  undo: () => void
  redo: () => void

  workspaceMode: 'canvas' | 'chart' | 'backtest' | 'scratchpad' | 'code'
  setWorkspaceMode: (mode: 'canvas' | 'chart' | 'backtest' | 'scratchpad' | 'code') => void
  isOptimizerModalOpen: boolean
  setIsOptimizerModalOpen: (isOpen: boolean) => void
  isDeployModalOpen: boolean
  setIsDeployModalOpen: (isOpen: boolean) => void
  isHundredStrategiesModalOpen: boolean
  setIsHundredStrategiesModalOpen: (isOpen: boolean) => void
  loadStrategyIntoCanvas: (strategy: unknown) => void
  runHistoricalBacktest: () => Promise<HistoricalBacktest | null>
  autoLayoutNodes: () => void

  updateStrategy: (dsl: StrategyDSL) => void
  mutateCurrentStrategy: (updates: {
    leverage?: number;
    stopLoss?: number;
    takeProfit?: number;
    trailingStop?: number;
    symbol?: string;
    timeframe?: string;
    quantityValue?: number;
    orderType?: 'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT' | 'TRAILING_STOP' | 'TWAP' | 'GRID_LIMIT';
    side?: 'BUY' | 'SELL';
    name?: string;
  }) => void
  onNodesChange: OnNodesChange
  onEdgesChange: OnEdgesChange
  onConnect: OnConnect
  setNodes: (nodes: Node[] | ((nodes: Node[]) => Node[])) => void
  setEdges: (edges: Edge[] | ((edges: Edge[]) => Edge[])) => void
  
  setSelectedNodeId: (id: string | null) => void
  updateNodeData: (id: string, data: any) => void
  compileGraphToDSL: () => void
  validateGraph: () => GraphValidationResult
  loadPresetTemplate: (templateId: string) => void
  clearCanvas: () => void
  addChatMessage: (msg: ChatMessage) => void
  clearChatHistory: () => void
  setIsAnimatingBuild: (isAnimating: boolean) => void

  setStrategyName: (name: string) => void
  setStrategyStatus: (status: StrategyStatus) => void
  setExchange: (exchange: string) => void
  setTradingPair: (pair: string) => void
  setTimeframe: (tf: string) => void
  setAllocation: (allocation: number) => void
  setMaxPerTrade: (max: number) => void
  
  // Advanced Backtest Configuration & Execution
  backtestCapital: number
  backtestDays: number
  backtestSlippage: number
  backtestFeeRate: number
  backtestBenchmark: string
  setBacktestConfig: (config: Partial<BacktestConfig>) => void
  runCustomBacktest: (config?: Partial<BacktestConfig>) => BacktestResult | null
  
  setIsBacktestDrawerOpen: (isOpen: boolean) => void
  setBacktestResult: (result: BacktestResult | null) => void
  runBacktest: () => void
}

const initialNodes: Node[] = [
  {
    id: 'start-1',
    type: 'triggerNode',
    position: { x: 250, y: 50 },
    data: { label: 'Strategy Start' },
  },
  {
    id: 'entry-1',
    type: 'conditionNode',
    position: { x: 250, y: 170 },
    data: { 
      category: 'ENTRY CONDITIONS', 
      label: '50/200 Golden Cross', 
      dslCondition: { left: { type: 'EMA', parameters: { period: 50 } }, comparator: 'CROSSES_ABOVE', right: { type: 'EMA', parameters: { period: 200 } }, logicalOperator: 'AND' } 
    },
  },
  {
    id: 'exec-1',
    type: 'executeNode',
    position: { x: 250, y: 290 },
    data: { 
      label: 'Buy 50% Position', 
      dslAction: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 50 } 
    },
  },
  {
    id: 'risk-1',
    type: 'riskNode',
    position: { x: 250, y: 410 },
    data: { 
      label: 'Risk & SL/TP Bracket', 
      dslRisk: { stopLossPercentage: 3, takeProfitPercentage: 6, riskPerTradePct: 1.5 } 
    },
  }
]

const initialEdges: Edge[] = [
  { id: 'e-start-entry', source: 'start-1', target: 'entry-1', animated: true },
  { id: 'e-entry-exec', source: 'entry-1', target: 'exec-1', animated: true },
  { id: 'e-exec-risk', source: 'exec-1', target: 'risk-1', animated: true },
]

let backtestRequest: { controller: AbortController; key: string; promise: Promise<HistoricalBacktest | null> } | undefined
let historicalMarket: { key: string; data: Awaited<ReturnType<typeof loadHistoricalMarket>> } | undefined

function currentBacktestConfig(state: BuilderState): BacktestConfig {
  const { backtestCapital, backtestDays, backtestSlippage, backtestFeeRate, backtestBenchmark } = state
  return { capital: backtestCapital, days: backtestDays, slippage: backtestSlippage, feeRate: backtestFeeRate, benchmark: backtestBenchmark }
}

function historicalKey(strategy: StrategyDSL, config: BacktestConfig) {
  const timeframe = strategy.timeframe ?? '15m'
  return JSON.stringify([strategy.instruments, timeframe, strategy.entryConditions, strategy.exitConditions,
    strategy.filters, config.days, config.benchmark, latestCloseTime(timeframe, Date.now())])
}

function compiledOptionalBlocks<T>(blocks: T[], previous: T[] | undefined): T[] | undefined {
  return blocks.length > 0 || previous !== undefined ? blocks : undefined
}

export const useBuilderStore = create<BuilderState>((set, get) => ({
  nodes: initialNodes,
  edges: initialEdges,
  strategyDSL: {
    name: 'Binance Golden Cross Bot',
    description: 'Quant strategy compiled by AlgoText Engine',
    instruments: [{ symbol: 'BTC/USDT', assetClass: 'CRYPTO' }],
    timeframe: '1h',
    entryConditions: [{
      id: 'entry-1',
      left: { type: 'EMA', parameters: { period: 50 } },
      comparator: 'CROSSES_ABOVE',
      right: { type: 'EMA', parameters: { period: 200 } },
      logicalOperator: 'AND'
    }],
    exitConditions: [],
    action: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 50 },
    riskParameters: { stopLossPercentage: 3, takeProfitPercentage: 6, riskPerTradePct: 1.5 }
  },
  strategyName: 'Binance Golden Cross Bot',
  strategyStatus: 'Draft',
  exchange: 'Binance',
  tradingPair: 'BTC/USDT',
  timeframe: '1h',
  allocation: 50,
  maxPerTrade: 10,
  selectedNodeId: null,
  isBacktestDrawerOpen: false,
  isBacktesting: false,
  backtestResult: null,
  backtestHistory: null,
  backtestError: null,
  chatHistory: [{ 
    role: 'assistant', 
    content: "👋 **Welcome to AlgoRush AI Quant Copilot.**\n\nI am your institutional quantitative architect. You can ask me any question about trading concepts, indicator mathematics, market conditions, or risk frameworks—or describe a trading strategy in natural language, and I will compile it into an executable visual flowchart algorithm with live backtesting.",
    metadata: {
      isAi: true,
      modelUsed: 'AlgoRush Copilot',
      reasoning: 'Calibrated for institutional algorithmic compilation, multi-factor risk audits, and high-frequency strategy formulation.'
    }
  }],
  isAnimatingBuild: false,
  
  // AI Copilot Model & API Key
  aiModel: (typeof window !== 'undefined' ? (localStorage.getItem('algorush_ai_model') as AiModelType) : null) || 'claude-3-7-sonnet',
  setAiModel: (model) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('algorush_ai_model', model)
    }
    set({ aiModel: model })
  },
  claudeApiKey: (typeof window !== 'undefined' ? localStorage.getItem('algorush_claude_api_key') : null) || '',
  setClaudeApiKey: (key) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('algorush_claude_api_key', key)
    }
    set({ claudeApiKey: key })
  },
  groqApiKey: (typeof window !== 'undefined' ? localStorage.getItem('algorush_groq_api_key') : null) || '',
  setGroqApiKey: (key) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('algorush_groq_api_key', key)
    }
    set({ groqApiKey: key })
  },
  geminiApiKey: (typeof window !== 'undefined' ? localStorage.getItem('algorush_gemini_api_key') : null) || '',
  setGeminiApiKey: (key) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('algorush_gemini_api_key', key)
    }
    set({ geminiApiKey: key })
  },
  isGeminiModalOpen: false,
  setIsGeminiModalOpen: (isOpen) => set({ isGeminiModalOpen: isOpen }),

  // Natural Language Strategy Studio & Buildup Hub State
  isPromptStudioOpen: false,
  setIsPromptStudioOpen: (isOpen) => set({ isPromptStudioOpen: isOpen }),
  promptStudioTab: 'freeform',
  setPromptStudioTab: (tab) => set({ promptStudioTab: tab }),
  promptDraft: '',
  setPromptDraft: (draft) => set({ promptDraft: draft }),
  isBuildupHubOpen: false,
  setIsBuildupHubOpen: (isOpen) => set({ isBuildupHubOpen: isOpen }),
  buildupPipelineStage: 0,
  setBuildupPipelineStage: (stage) => set({ buildupPipelineStage: stage }),
  lastBuildupReport: null,
  setLastBuildupReport: (report) => set({ lastBuildupReport: report }),

  workspaceMode: 'canvas',
  setWorkspaceMode: (mode) => set({ workspaceMode: mode }),
  isOptimizerModalOpen: false,
  setIsOptimizerModalOpen: (isOpen) => set({ isOptimizerModalOpen: isOpen }),
  isDeployModalOpen: false,
  setIsDeployModalOpen: (isOpen) => set({ isDeployModalOpen: isOpen }),
  isHundredStrategiesModalOpen: false,
  setIsHundredStrategiesModalOpen: (isOpen) => set({ isHundredStrategiesModalOpen: isOpen }),
  
  history: [{ nodes: initialNodes, edges: initialEdges }],
  historyIndex: 0,

  undo: () => {
    const { history, historyIndex } = get()
    if (historyIndex > 0) {
      const prev = history[historyIndex - 1]
      set({ nodes: prev.nodes, edges: prev.edges, historyIndex: historyIndex - 1 })
      get().compileGraphToDSL()
      toast.info("Undo action")
    }
  },

  redo: () => {
    const { history, historyIndex } = get()
    if (historyIndex < history.length - 1) {
      const next = history[historyIndex + 1]
      set({ nodes: next.nodes, edges: next.edges, historyIndex: historyIndex + 1 })
      get().compileGraphToDSL()
      toast.info("Redo action")
    }
  },

  updateStrategy: (strategy) => {
    const previous = get().strategyDSL
    const preserveCanvas = previous && ['entryConditions', 'exitConditions', 'action', 'riskParameters', 'filters', 'logicGates', 'webhooks'].every(
      key => JSON.stringify(previous[key as keyof StrategyDSL]) === JSON.stringify(strategy[key as keyof StrategyDSL]),
    )
    const canvas = preserveCanvas ? { nodes: get().nodes, edges: get().edges } : projectStrategyGraph(strategy)
    set({
      ...canvas,
      strategyDSL: strategy,
      strategyName: strategy.name,
      strategyStatus: 'Draft',
      tradingPair: strategy.instruments[0]?.symbol ?? get().tradingPair,
      timeframe: strategy.timeframe ?? '15m',
      allocation: strategy.action.quantityType === 'PERCENT_OF_ACCOUNT' ? strategy.action.quantityValue ?? 50 : 50,
      history: [canvas],
      historyIndex: 0,
      backtestResult: null,
      backtestHistory: null,
      backtestError: null,
      selectedNodeId: null,
      workspaceMode: 'canvas',
    })
  },

  mutateCurrentStrategy: (updates) => {
    const current = get().strategyDSL
    if (!current) return

    const timeframe = TimeframeSchema.safeParse(updates.timeframe ?? current.timeframe)
    const risk = current.riskParameters
    const { action, instruments } = current
    const updated: StrategyDSL = {
      ...current,
      name: updates.name ?? current.name,
      timeframe: timeframe.success ? timeframe.data : current.timeframe,
      instruments: updates.symbol && instruments[0]
        ? [{ ...instruments[0], symbol: updates.symbol }, ...instruments.slice(1)]
        : instruments,
      action: {
        ...action,
        type: updates.side ?? action.type,
        orderType: updates.orderType ?? action.orderType,
        quantityValue: updates.quantityValue ?? action.quantityValue,
        leverage: updates.leverage ?? action.leverage,
      },
      riskParameters: {
        ...risk,
        stopLossPercentage: updates.stopLoss ?? risk.stopLossPercentage,
        takeProfitPercentage: updates.takeProfit ?? risk.takeProfitPercentage,
        trailingStopPercentage: updates.trailingStop ?? risk.trailingStopPercentage,
        leverage: updates.leverage ?? risk.leverage,
      },
    }
    get().updateStrategy(updated)
    toast.success("Strategy updated")
  },

  onNodesChange: (changes: NodeChange[]) => {
    const newNodes = applyNodeChanges(changes, get().nodes)
    set({ nodes: newNodes })
    if (changes.some(change => change.type === 'add' || change.type === 'remove' || change.type === 'reset')) {
      get().compileGraphToDSL()
    }
  },

  onEdgesChange: (changes: EdgeChange[]) => {
    const newEdges = applyEdgeChanges(changes, get().edges)
    set({ edges: newEdges })
    if (changes.some(change => change.type !== 'select')) get().compileGraphToDSL()
  },

  onConnect: (connection: Connection) => {
    if (connection.source === connection.target) {
      toast.error("Cannot connect a node to itself")
      return
    }
    const targetNode = get().nodes.find(n => n.id === connection.target)
    if (targetNode?.type === 'triggerNode') {
      toast.error("Cannot connect into a Start node")
      return
    }
    
    const newEdges = addEdge({ ...connection, animated: true }, get().edges)
    set((state) => ({
      edges: newEdges,
      history: [...state.history.slice(0, state.historyIndex + 1), { nodes: state.nodes, edges: newEdges }],
      historyIndex: state.historyIndex + 1,
    }))
    get().compileGraphToDSL()
  },

  setNodes: (update) => {
    set((state) => {
      const newNodes = typeof update === 'function' ? update(state.nodes) : update
      return {
        nodes: newNodes,
        history: [...state.history.slice(0, state.historyIndex + 1), { nodes: newNodes, edges: state.edges }],
        historyIndex: state.historyIndex + 1,
      }
    })
    get().compileGraphToDSL()
  },

  setEdges: (update) => {
    set((state) => {
      const newEdges = typeof update === 'function' ? update(state.edges) : update
      return {
        edges: newEdges,
        history: [...state.history.slice(0, state.historyIndex + 1), { nodes: state.nodes, edges: newEdges }],
        historyIndex: state.historyIndex + 1,
      }
    })
    get().compileGraphToDSL()
  },

  setSelectedNodeId: (id) => set({ selectedNodeId: id }),
  updateNodeData: (id, newData) => {
    set((state) => {
      const nodes = state.nodes.map(node => {
        if (node.id !== id) return node
        const data = { ...node.data, ...newData }
        if (newData.dslCondition) data.label = conditionLabel(newData.dslCondition)
        return { ...node, data }
      })
      const edges = state.edges.map(edge => edge.source === id && newData.dslCondition && edge.label
        ? { ...edge, label: newData.dslCondition.logicalOperator ?? 'AND' } : edge)
      return {
        nodes,
        edges,
        history: [...state.history.slice(0, state.historyIndex + 1), { nodes, edges }],
        historyIndex: state.historyIndex + 1,
      }
    })
    get().compileGraphToDSL()
  },
  
  addChatMessage: (msg) => set(state => ({ chatHistory: [...state.chatHistory, msg] })),
  clearChatHistory: () => set({
    chatHistory: [{ 
      role: 'assistant', 
      content: "👋 **Welcome to AlgoRush AI Quant Copilot.**\n\nI am your institutional quantitative architect. You can ask me any question about trading concepts, indicator mathematics, market conditions, or risk frameworks—or describe a trading strategy in natural language, and I will compile it into an executable visual flowchart algorithm with live backtesting.",
      metadata: {
        isAi: true,
        modelUsed: 'AlgoRush Copilot',
        reasoning: 'Calibrated for institutional algorithmic compilation, multi-factor risk audits, and high-frequency strategy formulation.'
      }
    }]
  }),

  validateGraph: (): GraphValidationResult => {
    const { nodes, edges } = get()
    const warnings: string[] = []
    const errors: string[] = []

    const triggerNode = nodes.find(n => n.type === 'triggerNode')
    if (!triggerNode) {
      errors.push("Missing Strategy Start trigger node.")
    }

    const conditionNodes = nodes.filter(n => n.type === 'conditionNode')
    if (conditionNodes.length === 0) {
      warnings.push("No entry/exit condition blocks connected.")
    }

    const executeNodes = nodes.filter(n => n.type === 'executeNode')
    if (executeNodes.length === 0) {
      errors.push("Missing Execution node (BUY / SELL action required).")
    }

    // Check for unconnected nodes
    nodes.forEach(n => {
      if (n.type !== 'triggerNode') {
        const isConnected = edges.some(e => e.source === n.id || e.target === n.id)
        if (!isConnected) {
          warnings.push(`Node '${n.data.label || n.id}' is unconnected.`)
        }
      }
    })

    const riskNodes = nodes.filter(n => n.type === 'riskNode' || n.type === 'takeProfitLadderNode')
    if (riskNodes.length === 0) {
      warnings.push("No explicit Risk Management or Take Profit Ladder node found.")
    }

    return {
      isValid: errors.length === 0,
      warnings,
      errors,
    }
  },

  setIsAnimatingBuild: (isAnimating) => set({ isAnimatingBuild: isAnimating }),

  compileGraphToDSL: () => {
    // Skip compilation during animated node builds to prevent incomplete DSL
    if (get().isAnimatingBuild) return;
    
    const { nodes, edges, strategyName, tradingPair, timeframe, allocation, strategyDSL } = get()
    
    const entryConditions: Condition[] = []
    const exitConditions: Condition[] = []
    const filters: NonNullable<StrategyDSL['filters']> = []
    const logicGates: NonNullable<StrategyDSL['logicGates']> = []
    const webhooks: NonNullable<StrategyDSL['webhooks']> = []
    let action: StrategyDSL['action'] = { type: 'BUY', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: allocation }
    let riskParams: StrategyDSL["riskParameters"] = {}

    // Traverse graph from trigger nodes or process all connected nodes
    const reachableNodeIds = new Set<string>()
    const queue = nodes.filter(n => n.type === 'triggerNode').map(n => n.id)
    
    while (queue.length > 0) {
      const currentId = queue.shift()!
      if (!reachableNodeIds.has(currentId)) {
        reachableNodeIds.add(currentId)
        const outgoing = edges.filter(e => e.source === currentId).map(e => e.target)
        queue.push(...outgoing)
      }
    }

    const targetNodes = reachableNodeIds.size > 0 ? nodes.filter(n => reachableNodeIds.has(n.id)) : nodes

    targetNodes.forEach(node => {
      if (node.type === 'conditionNode' && node.data.dslCondition) {
        const condition = { ...node.data.dslCondition, id: node.data.dslCondition.id ?? node.id }
        if (['EXIT CONDITIONS', 'exit', 'risk'].includes(node.data.category)) {
          exitConditions.push(condition)
        } else {
          entryConditions.push(condition)
        }
      }
      if (node.type === 'logicGateNode' && node.data.dslGate) {
        logicGates.push({ ...node.data.dslGate, id: node.data.dslGate.id ?? node.id })
      }
      if (node.type === 'filterNode' && node.data.dslFilter) {
        filters.push(node.data.dslFilter)
      }
      if (node.type === 'takeProfitLadderNode' && node.data.dslLadder) {
        riskParams.takeProfitLadder = node.data.dslLadder
      }
      if (node.type === 'webhookNode' && node.data.dslWebhook) {
        webhooks.push(node.data.dslWebhook)
      }
      if (node.type === 'executeNode' && node.data.dslAction) {
        action = { ...node.data.dslAction }

      }
      if (node.type === 'riskNode' && node.data.dslRisk) {
        riskParams = { ...riskParams, ...node.data.dslRisk }
      }
    })

    const newDsl: StrategyDSL = {
      id: strategyDSL?.id,
      name: strategyName,
      description: strategyDSL?.description ?? 'Strategy compiled from the builder canvas',
      instruments: strategyDSL?.instruments[0]?.symbol === tradingPair
        ? strategyDSL.instruments
        : [{ symbol: tradingPair, assetClass: tradingPair.includes('/') ? 'CRYPTO' : 'EQUITY' },
          ...(strategyDSL?.instruments.slice(1) ?? [])],
      timeframe: strategyDSL && strategyDSL.timeframe === undefined && timeframe === '15m'
        ? undefined : timeframe as StrategyDSL['timeframe'],
      entryConditions,
      exitConditions: compiledOptionalBlocks(exitConditions, strategyDSL?.exitConditions),
      action,
      riskParameters: riskParams,
      filters: compiledOptionalBlocks(filters, strategyDSL?.filters),
      webhooks: compiledOptionalBlocks(webhooks, strategyDSL?.webhooks),
      logicGates: compiledOptionalBlocks(logicGates, strategyDSL?.logicGates),
    }

    set({ strategyDSL: newDsl, backtestResult: null, backtestHistory: null, backtestError: null })
  },

  loadPresetTemplate: (templateId: string) => {
    let presetNodes: Node[] = []
    let presetEdges: Edge[] = []
    let name = "Custom Strategy"
    let pair = "BTC/USDT"
    let tf = "15m"

    if (templateId === "triple_ema") {
      name = "Institutional 3-Tier Multi-Timeframe Confluence"
      pair = "BTC/USDT"
      tf = "15m"
      presetNodes = [
        { id: 'start', type: 'triggerNode', position: { x: 300, y: 30 }, data: { label: 'Real-Time Tick Stream' } },
        { id: 'trend-4h', type: 'conditionNode', position: { x: 0, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: '4h Trend Filter (50 > 200 EMA)', dslCondition: { left: { type: 'EMA', timeframe: '4h', parameters: { period: 50 } }, comparator: 'GREATER_THAN', right: { type: 'EMA', timeframe: '4h', parameters: { period: 200 } }, logicalOperator: 'AND' } } },
        { id: 'vwap-1h', type: 'conditionNode', position: { x: 300, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: '1h Price > VWAP Confluence', dslCondition: { left: { type: 'PRICE', timeframe: '1h' }, comparator: 'GREATER_THAN', right: { type: 'VWAP', timeframe: '1h' }, logicalOperator: 'AND' } } },
        { id: 'pullback-15m', type: 'conditionNode', position: { x: 600, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: '15m RSI Pullback (< 38)', dslCondition: { left: { type: 'RSI', timeframe: '15m', parameters: { period: 14 } }, comparator: 'LESS_THAN', right: 38, logicalOperator: 'AND' } } },
        { id: 'gate-confluence', type: 'logicGateNode', position: { x: 300, y: 310 }, data: { label: 'Confluence AND Gate (All 3 Valid)', dslGate: { operator: 'ALL_TRUE', threshold: 3 } } },
        { id: 'filter-session', type: 'filterNode', position: { x: 300, y: 450 }, data: { label: 'London & NY Sessions Only', dslFilter: { sessions: ['LONDON', 'NEW_YORK'], daysOfWeek: [1, 2, 3, 4, 5], minVolatilityATR: 1.2 } } },
        { id: 'exec-buy', type: 'executeNode', position: { x: 300, y: 590 }, data: { label: 'Limit Long (35% Alloc, 5x Lev)', dslAction: { type: 'BUY', orderType: 'LIMIT', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 35, leverage: 5 } } },
        { id: 'ladder-tp', type: 'takeProfitLadderNode', position: { x: 300, y: 730 }, data: { label: '3-Tier Staged Profit Taking', dslLadder: [{ targetPercentage: 2.5, allocationPercentage: 50, moveToBreakEven: true }, { targetPercentage: 5.0, allocationPercentage: 30 }, { targetPercentage: 8.5, allocationPercentage: 20, trailingStopPct: 1.8 }] } },
        { id: 'risk-guard', type: 'riskNode', position: { x: 300, y: 870 }, data: { label: 'Dynamic ATR Guard (SL 2.2% / MaxDD 5%)', dslRisk: { stopLossPercentage: 2.2, takeProfitPercentage: 8.5, trailingStopPercentage: 1.8, maxDailyDrawdownPct: 5.0, leverage: 5 } } },
        { id: 'webhook-alert', type: 'webhookNode', position: { x: 300, y: 1010 }, data: { label: 'Discord Execution Dispatcher', dslWebhook: { channel: 'DISCORD', triggerEvents: ['ORDER_FILLED', 'SL_HIT', 'TP_HIT'] } } },
      ]
      presetEdges = [
        { id: 'e1', source: 'start', target: 'trend-4h', animated: true },
        { id: 'e2', source: 'start', target: 'vwap-1h', animated: true },
        { id: 'e3', source: 'start', target: 'pullback-15m', animated: true },
        { id: 'e4', source: 'trend-4h', target: 'gate-confluence', animated: true },
        { id: 'e5', source: 'vwap-1h', target: 'gate-confluence', animated: true },
        { id: 'e6', source: 'pullback-15m', target: 'gate-confluence', animated: true },
        { id: 'e7', source: 'gate-confluence', target: 'filter-session', animated: true },
        { id: 'e8', source: 'filter-session', target: 'exec-buy', animated: true },
        { id: 'e9', source: 'exec-buy', target: 'ladder-tp', animated: true },
        { id: 'e10', source: 'ladder-tp', target: 'risk-guard', animated: true },
        { id: 'e11', source: 'risk-guard', target: 'webhook-alert', animated: true },
      ]
    } else if (templateId === "bollinger_squeeze") {
      name = "Bollinger Squeeze Mean Reversion with Staged TP"
      pair = "ETH/USDT"
      tf = "15m"
      presetNodes = [
        { id: 'start', type: 'triggerNode', position: { x: 300, y: 40 }, data: { label: '15m Candle Stream' } },
        { id: 'entry-bb', type: 'conditionNode', position: { x: 120, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: 'Price Pierces Lower BB', dslCondition: { left: { type: 'PRICE', timeframe: '15m' }, comparator: 'LESS_THAN', right: { type: 'BOLLINGER_LOWER', timeframe: '15m', parameters: { period: 20, multiplier: 2.0 } }, logicalOperator: 'AND' } } },
        { id: 'entry-rsi', type: 'conditionNode', position: { x: 480, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: 'RSI < 30 Confirmation', dslCondition: { left: { type: 'RSI', timeframe: '15m', parameters: { period: 14 } }, comparator: 'LESS_THAN', right: 30, logicalOperator: 'AND' } } },
        { id: 'gate-bb', type: 'logicGateNode', position: { x: 300, y: 310 }, data: { label: 'Confluence AND Gate', dslGate: { operator: 'ALL_TRUE', threshold: 2 } } },
        { id: 'exec-long', type: 'executeNode', position: { x: 300, y: 450 }, data: { label: 'Limit Buy (40% Alloc, 3x Lev)', dslAction: { type: 'BUY', orderType: 'LIMIT', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 40, leverage: 3 } } },
        { id: 'ladder-tp', type: 'takeProfitLadderNode', position: { x: 300, y: 590 }, data: { label: 'Staged Scaling (TP1 + BE, TP2, TP3)', dslLadder: [{ targetPercentage: 2.0, allocationPercentage: 50, moveToBreakEven: true }, { targetPercentage: 4.5, allocationPercentage: 30 }, { targetPercentage: 7.0, allocationPercentage: 20, trailingStopPct: 1.5 }] } },
        { id: 'risk-guard', type: 'riskNode', position: { x: 300, y: 730 }, data: { label: 'ATR Risk Stop (SL 2.0% / Trail 1.5%)', dslRisk: { stopLossPercentage: 2.0, takeProfitPercentage: 7.0, trailingStopPercentage: 1.5, leverage: 3 } } },
        { id: 'webhook-alert', type: 'webhookNode', position: { x: 300, y: 870 }, data: { label: 'Discord Fill & Target Alert', dslWebhook: { channel: 'DISCORD', triggerEvents: ['ORDER_FILLED', 'TP_HIT'] } } },
      ]
      presetEdges = [
        { id: 'e1', source: 'start', target: 'entry-bb', animated: true },
        { id: 'e2', source: 'start', target: 'entry-rsi', animated: true },
        { id: 'e3', source: 'entry-bb', target: 'gate-bb', animated: true },
        { id: 'e4', source: 'entry-rsi', target: 'gate-bb', animated: true },
        { id: 'e5', source: 'gate-bb', target: 'exec-long', animated: true },
        { id: 'e6', source: 'exec-long', target: 'ladder-tp', animated: true },
        { id: 'e7', source: 'ladder-tp', target: 'risk-guard', animated: true },
        { id: 'e8', source: 'risk-guard', target: 'webhook-alert', animated: true },
      ]
    } else if (templateId === "basis_arbitrage") {
      name = "Delta-Neutral Spot-Futures Basis Funding Arbitrage"
      pair = "SOL/USDT"
      tf = "1h"
      presetNodes = [
        { id: 'start', type: 'triggerNode', position: { x: 300, y: 40 }, data: { label: 'Hourly Funding Check' } },
        { id: 'entry-funding', type: 'conditionNode', position: { x: 120, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: 'Perp Funding Rate > 0.035%', dslCondition: { left: { type: 'FUNDING_RATE' }, comparator: 'GREATER_THAN', right: 0.00035, logicalOperator: 'AND' } } },
        { id: 'entry-spread', type: 'conditionNode', position: { x: 480, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: 'Basis Spread > 0.40%', dslCondition: { left: { type: 'PRICE' }, comparator: 'GREATER_THAN', right: 0.004, logicalOperator: 'AND' } } },
        { id: 'gate-arb', type: 'logicGateNode', position: { x: 300, y: 310 }, data: { label: 'Arbitrage Confluence Gate', dslGate: { operator: 'ALL_TRUE' } } },
        { id: 'exec-arb', type: 'executeNode', position: { x: 300, y: 450 }, data: { label: 'Delta-Neutral Cash & Carry (50%)', dslAction: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 50 } } },
        { id: 'risk-arb', type: 'riskNode', position: { x: 300, y: 590 }, data: { label: 'Delta Drift Circuit Breaker (0.01)', dslRisk: { stopLossPercentage: 1.0, takeProfitPercentage: 10.0 } } },
        { id: 'webhook-arb', type: 'webhookNode', position: { x: 300, y: 730 }, data: { label: 'Telegram Arb Dispatcher', dslWebhook: { channel: 'TELEGRAM', triggerEvents: ['ORDER_FILLED', 'SL_HIT'] } } },
      ]
      presetEdges = [
        { id: 'e1', source: 'start', target: 'entry-funding', animated: true },
        { id: 'e2', source: 'start', target: 'entry-spread', animated: true },
        { id: 'e3', source: 'entry-funding', target: 'gate-arb', animated: true },
        { id: 'e4', source: 'entry-spread', target: 'gate-arb', animated: true },
        { id: 'e5', source: 'gate-arb', target: 'exec-arb', animated: true },
        { id: 'e6', source: 'exec-arb', target: 'risk-arb', animated: true },
        { id: 'e7', source: 'risk-arb', target: 'webhook-arb', animated: true },
      ]
    } else if (templateId === "volatility_grid" || templateId === "futures_grid") {
      name = "Dynamic Volatility Grid & DCA Engine"
      pair = "SOL/USDT"
      tf = "15m"
      presetNodes = [
        { id: 'start', type: 'triggerNode', position: { x: 300, y: 40 }, data: { label: 'Tick Stream Scanner' } },
        { id: 'filter-vol', type: 'filterNode', position: { x: 300, y: 170 }, data: { label: 'Volatility Regime (ATR > 1.5%)', dslFilter: { minVolatilityATR: 1.5, daysOfWeek: [1, 2, 3, 4, 5] } } },
        { id: 'bb-break', type: 'conditionNode', position: { x: 300, y: 310 }, data: { category: 'ENTRY CONDITIONS', label: 'Lower BB Breakout Trigger', dslCondition: { left: { type: 'PRICE' }, comparator: 'LESS_THAN', right: { type: 'BOLLINGER_LOWER', parameters: { period: 20, multiplier: 2.0 } }, logicalOperator: 'AND' } } },
        { id: 'exec-grid', type: 'executeNode', position: { x: 300, y: 450 }, data: { label: 'Grid Step Limit Order (25%)', dslAction: { type: 'BUY', orderType: 'GRID_LIMIT', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 25 } } },
        { id: 'ladder-grid', type: 'takeProfitLadderNode', position: { x: 300, y: 590 }, data: { label: 'Dynamic Grid Ladder Exits', dslLadder: [{ targetPercentage: 1.5, allocationPercentage: 35 }, { targetPercentage: 3.0, allocationPercentage: 35 }, { targetPercentage: 5.0, allocationPercentage: 30 }] } },
        { id: 'risk-grid', type: 'riskNode', position: { x: 300, y: 730 }, data: { label: 'Max Drawdown Guard (5%)', dslRisk: { stopLossPercentage: 4.0, takeProfitPercentage: 5.0, maxDailyDrawdownPct: 5.0 } } },
      ]
      presetEdges = [
        { id: 'e1', source: 'start', target: 'filter-vol', animated: true },
        { id: 'e2', source: 'filter-vol', target: 'bb-break', animated: true },
        { id: 'e3', source: 'bb-break', target: 'exec-grid', animated: true },
        { id: 'e4', source: 'exec-grid', target: 'ladder-grid', animated: true },
        { id: 'e5', source: 'ladder-grid', target: 'risk-grid', animated: true },
      ]
    } else if (templateId === "pairs_trading") {
      name = "Statistical Pairs Cointegration Alpha (BTC/ETH)"
      pair = "ETH/USDT"
      tf = "15m"
      presetNodes = [
        { id: 'start', type: 'triggerNode', position: { x: 300, y: 40 }, data: { label: '15m Spread Monitor' } },
        { id: 'zscore-cond', type: 'conditionNode', position: { x: 120, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: 'Z-Score Spread < -2.10', dslCondition: { left: { type: 'PRICE' }, comparator: 'LESS_THAN', right: 0.052, logicalOperator: 'AND' } } },
        { id: 'filter-vol', type: 'filterNode', position: { x: 480, y: 170 }, data: { label: 'Volume Liquidity Gate', dslFilter: { minVolatilityATR: 1.0, daysOfWeek: [1, 2, 3, 4, 5] } } },
        { id: 'gate-pair', type: 'logicGateNode', position: { x: 300, y: 310 }, data: { label: 'Pair Entry Confluence', dslGate: { operator: 'ALL_TRUE' } } },
        { id: 'exec-pair', type: 'executeNode', position: { x: 300, y: 450 }, data: { label: 'Long Spread (Hedge Ratio 1.42)', dslAction: { type: 'BUY', orderType: 'LIMIT', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 30 } } },
        { id: 'risk-pair', type: 'riskNode', position: { x: 300, y: 590 }, data: { label: 'Cointegration Break Guard (2.5%)', dslRisk: { stopLossPercentage: 2.5, takeProfitPercentage: 5.0 } } },
      ]
      presetEdges = [
        { id: 'e1', source: 'start', target: 'zscore-cond', animated: true },
        { id: 'e2', source: 'start', target: 'filter-vol', animated: true },
        { id: 'e3', source: 'zscore-cond', target: 'gate-pair', animated: true },
        { id: 'e4', source: 'filter-vol', target: 'gate-pair', animated: true },
        { id: 'e5', source: 'gate-pair', target: 'exec-pair', animated: true },
        { id: 'e6', source: 'exec-pair', target: 'risk-pair', animated: true },
      ]
    } else if (templateId === "order_flow") {
      name = "High-Frequency Order Flow Imbalance Scalper"
      pair = "BTC/USDT"
      tf = "1m"
      presetNodes = [
        { id: 'start', type: 'triggerNode', position: { x: 300, y: 40 }, data: { label: 'Tick Stream Scanner' } },
        { id: 'imbalance', type: 'conditionNode', position: { x: 120, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: 'Orderbook Imbalance > 1.8', dslCondition: { left: { type: 'ORDERBOOK_IMBALANCE' }, comparator: 'GREATER_THAN', right: 1.8, logicalOperator: 'AND' } } },
        { id: 'vwap-fast', type: 'conditionNode', position: { x: 480, y: 170 }, data: { category: 'ENTRY CONDITIONS', label: '1m Price > VWAP', dslCondition: { left: { type: 'PRICE', timeframe: '1m' }, comparator: 'GREATER_THAN', right: { type: 'VWAP', timeframe: '1m' }, logicalOperator: 'AND' } } },
        { id: 'gate-flow', type: 'logicGateNode', position: { x: 300, y: 310 }, data: { label: 'HFT Confluence Gate', dslGate: { operator: 'ALL_TRUE' } } },
        { id: 'exec-snap', type: 'executeNode', position: { x: 300, y: 450 }, data: { label: 'Fast Taker Long (20%, 10x Lev)', dslAction: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 20, leverage: 10 } } },
        { id: 'ladder-scalp', type: 'takeProfitLadderNode', position: { x: 300, y: 590 }, data: { label: 'Micro-Scalp TP Ladder', dslLadder: [{ targetPercentage: 1.0, allocationPercentage: 60, moveToBreakEven: true }, { targetPercentage: 2.0, allocationPercentage: 40, trailingStopPct: 0.8 }] } },
        { id: 'risk-micro', type: 'riskNode', position: { x: 300, y: 730 }, data: { label: 'Ultra-Tight SL (0.8% / 10x Lev)', dslRisk: { stopLossPercentage: 0.8, takeProfitPercentage: 2.0, leverage: 10 } } },
        { id: 'webhook-flow', type: 'webhookNode', position: { x: 300, y: 870 }, data: { label: 'Telegram HFT Alert Dispatcher', dslWebhook: { channel: 'TELEGRAM', triggerEvents: ['ORDER_FILLED', 'SL_HIT'] } } },
      ]
      presetEdges = [
        { id: 'e1', source: 'start', target: 'imbalance', animated: true },
        { id: 'e2', source: 'start', target: 'vwap-fast', animated: true },
        { id: 'e3', source: 'imbalance', target: 'gate-flow', animated: true },
        { id: 'e4', source: 'vwap-fast', target: 'gate-flow', animated: true },
        { id: 'e5', source: 'gate-flow', target: 'exec-snap', animated: true },
        { id: 'e6', source: 'exec-snap', target: 'ladder-scalp', animated: true },
        { id: 'e7', source: 'ladder-scalp', target: 'risk-micro', animated: true },
        { id: 'e8', source: 'risk-micro', target: 'webhook-flow', animated: true },
      ]
    } else if (templateId === "golden_cross") {
      name = "Binance Futures Golden Cross (50/200 EMA)"
      pair = "BTC/USDT"
      tf = "1h"
      presetNodes = [
        { id: 'start', type: 'triggerNode', position: { x: 250, y: 40 }, data: { label: 'Strategy Start' } },
        { id: 'entry-ema', type: 'conditionNode', position: { x: 250, y: 260 }, data: { category: 'ENTRY CONDITIONS', label: 'EMA Golden Cross', dslCondition: { left: { type: 'EMA', timeframe: '1h', parameters: { period: 50 } }, comparator: 'CROSSES_ABOVE', right: { type: 'EMA', timeframe: '1h', parameters: { period: 200 } }, logicalOperator: 'AND' } } },
        { id: 'exec-buy', type: 'executeNode', position: { x: 250, y: 560 }, data: { label: 'Buy Long (50% Account)', dslAction: { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 50 } } },
        { id: 'exit-rsi', type: 'conditionNode', position: { x: 250, y: 840 }, data: { category: 'EXIT CONDITIONS', label: 'Exit RSI Overbought (>75)', dslCondition: { left: { type: 'RSI', parameters: { period: 14 } }, comparator: 'GREATER_THAN', right: 75, logicalOperator: 'OR' } } },
        { id: 'risk-guard', type: 'riskNode', position: { x: 250, y: 1140 }, data: { label: 'Risk Guard (3% SL / 6% TP)', dslRisk: { stopLossPercentage: 3.0, takeProfitPercentage: 6.0, trailingStopPercentage: 1.5 } } },
      ]
      presetEdges = [
        { id: 'e1', source: 'start', target: 'entry-ema', animated: true },
        { id: 'e2', source: 'entry-ema', target: 'exec-buy', animated: true },
        { id: 'e3', source: 'exec-buy', target: 'exit-rsi', animated: true },
        { id: 'e4', source: 'exit-rsi', target: 'risk-guard', animated: true },
      ]
    } else if (templateId === "rsi_oversold") {
      name = "ETH Volatility RSI Reversion Scalper"
      pair = "ETH/USDT"
      tf = "5m"
      presetNodes = [
        { id: 'start', type: 'triggerNode', position: { x: 250, y: 40 }, data: { label: 'Strategy Start' } },
        { id: 'entry-rsi', type: 'conditionNode', position: { x: 250, y: 260 }, data: { category: 'ENTRY CONDITIONS', label: 'RSI Oversold (<28)', dslCondition: { left: { type: 'RSI', timeframe: '5m', parameters: { period: 14 } }, comparator: 'LESS_THAN', right: 28, logicalOperator: 'AND' } } },
        { id: 'exec-buy', type: 'executeNode', position: { x: 250, y: 560 }, data: { label: 'Buy (Half-Kelly Sizing)', dslAction: { type: 'BUY', orderType: 'MARKET', quantityType: 'KELLY_CRITERION', quantityValue: 0.5 } } },
        { id: 'risk-tight', type: 'riskNode', position: { x: 250, y: 840 }, data: { label: 'Tight SL (1.5%) / TP (4.0%)', dslRisk: { stopLossPercentage: 1.5, takeProfitPercentage: 4.0 } } },
      ]
      presetEdges = [
        { id: 'e1', source: 'start', target: 'entry-rsi', animated: true },
        { id: 'e2', source: 'entry-rsi', target: 'exec-buy', animated: true },
        { id: 'e3', source: 'exec-buy', target: 'risk-tight', animated: true },
      ]
    }

    set({
      strategyName: name,
      tradingPair: pair,
      timeframe: tf,
      nodes: presetNodes,
      edges: presetEdges,
      history: [{ nodes: presetNodes, edges: presetEdges }],
      historyIndex: 0,
      backtestResult: null,
    })
    get().compileGraphToDSL()
    toast.success(`Loaded strategy ${name}`)
  },

  loadStrategyIntoCanvas: (strategyInput) => {
    const checked = StrategyDSLSchema.safeParse(strategyInput)
    const strategy = checked.success ? checked.data : normalizeStrategyDSL(strategyInput)
    get().updateStrategy(strategy)
    toast.success(`Loaded strategy '${strategy.name}' into the canvas`)
  },

  autoLayoutNodes: () => {
    const { nodes } = get()
    const triggers = nodes.filter(n => n.type === 'triggerNode')
    const filters = nodes.filter(n => n.type === 'filterNode')
    const entries = nodes.filter(n => n.type === 'conditionNode' && n.data?.category !== 'EXIT CONDITIONS')
    const logicGates = nodes.filter(n => n.type === 'logicGateNode')
    const execs = nodes.filter(n => n.type === 'executeNode')
    const ladders = nodes.filter(n => n.type === 'takeProfitLadderNode')
    const exits = nodes.filter(n => n.type === 'conditionNode' && n.data?.category === 'EXIT CONDITIONS')
    const risks = nodes.filter(n => n.type === 'riskNode')
    const webhooks = nodes.filter(n => n.type === 'webhookNode')
    const others = nodes.filter(n => !['triggerNode', 'filterNode', 'conditionNode', 'logicGateNode', 'executeNode', 'takeProfitLadderNode', 'riskNode', 'webhookNode'].includes(n.type || ''))

    const layers = [triggers, filters, entries, logicGates, execs, ladders, exits, risks, webhooks, others].filter(l => l.length > 0)

    const layoutedNodes = nodes.map(node => {
      const layerIdx = layers.findIndex(layer => layer.some(n => n.id === node.id))
      const layer = layers[layerIdx] || [node]
      const nodeIdx = layer.findIndex(n => n.id === node.id)
      const totalInLayer = layer.length
      const spacingX = 360
      const startX = 320 - ((totalInLayer - 1) * spacingX) / 2
      const x = Math.round(startX + nodeIdx * spacingX)
      const y = Math.round(50 + layerIdx * 260)

      return {
        ...node,
        position: { x, y }
      }
    })

    set({ nodes: layoutedNodes })
    toast.success("✨ Nodes aligned hierarchically in DAG layout!")
  },

  clearCanvas: () => {
    const cleanNodes: Node[] = [
      { id: 'start-1', type: 'triggerNode', position: { x: 250, y: 50 }, data: { label: 'Strategy Start' } },
    ]
    set({
      nodes: cleanNodes,
      edges: [],
      history: [{ nodes: cleanNodes, edges: [] }],
      historyIndex: 0,
      selectedNodeId: null,
      backtestResult: null,
    })
    get().compileGraphToDSL()
    toast.info("Canvas cleared")
  },
  
  setStrategyName: (name) => {
    const strategy = get().strategyDSL
    set({ strategyName: name, strategyDSL: strategy ? { ...strategy, name } : null })
  },
  setStrategyStatus: (status) => set({ strategyStatus: status }),
  setExchange: (exchange) => set({ exchange }),
  setTradingPair: (tradingPair) => {
    set({ tradingPair })
    get().compileGraphToDSL()
  },
  setTimeframe: (timeframe) => {
    const parsed = TimeframeSchema.safeParse(timeframe)
    if (!parsed.success) return
    const strategy = get().strategyDSL
    set({ timeframe: parsed.data, strategyDSL: strategy ? { ...strategy, timeframe: parsed.data } : null })
    get().compileGraphToDSL()
  },
  setAllocation: (allocation) => {
    set(state => ({
      allocation,
      nodes: state.nodes.map(node =>
        node.type === 'executeNode' && node.data.dslAction?.quantityType === 'PERCENT_OF_ACCOUNT'
          ? { ...node, data: { ...node.data, dslAction: { ...node.data.dslAction, quantityValue: allocation } } }
          : node),
    }))
    get().compileGraphToDSL()
  },
  setMaxPerTrade: (max) => set({ maxPerTrade: max }),
  
  // Advanced Backtest Configuration & Execution
  backtestCapital: 10000,
  backtestDays: 90,
  backtestSlippage: 0.03,
  backtestFeeRate: 0.05,
  backtestBenchmark: 'BTC/USDT',
  setBacktestConfig: (config) => set(state => ({
    backtestCapital: config.capital ?? state.backtestCapital,
    backtestDays: config.days ?? state.backtestDays,
    backtestSlippage: config.slippage ?? state.backtestSlippage,
    backtestFeeRate: config.feeRate ?? state.backtestFeeRate,
    backtestBenchmark: config.benchmark ?? state.backtestBenchmark,
  })),

  runCustomBacktest: (updates) => {
    if (updates) get().setBacktestConfig(updates)
    const state = get()
    const { strategyDSL } = state
    if (!strategyDSL) return null
    const config = currentBacktestConfig(state)
    const key = historicalKey(strategyDSL, config)
    if (historicalMarket?.key === key) {
      backtestRequest?.controller.abort()
      backtestRequest = undefined
      set({ isBacktesting: false })
      try {
        const result = simulateHistoricalMarket(strategyDSL, config, historicalMarket.data)
        set({ backtestResult: result, backtestHistory: result.history, backtestError: null })
        return result
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'The strategy could not be backtested.'
        set({ backtestResult: null, backtestHistory: null, backtestError: message })
        toast.error(message)
        return null
      }
    }
    void get().runHistoricalBacktest()
    return null
  },

  runHistoricalBacktest: () => {
    const state = get()
    const { strategyDSL } = state
    if (!strategyDSL) return Promise.resolve(null)
    const config = currentBacktestConfig(state)
    const marketKey = historicalKey(strategyDSL, config)
    const key = JSON.stringify([strategyDSL, config, marketKey])
    if (backtestRequest?.key === key) return backtestRequest.promise

    backtestRequest?.controller.abort()
    const controller = new AbortController()
    set({ isBacktesting: true, backtestResult: null, backtestHistory: null, backtestError: null })
    const promise = (async () => {
      try {
        const market = await (historicalMarket?.key === marketKey ? historicalMarket.data
          : loadHistoricalMarket(strategyDSL, config, AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])))
        if (controller.signal.aborted || get().strategyDSL !== strategyDSL) return null
        historicalMarket = { key: marketKey, data: market }
        const result = simulateHistoricalMarket(strategyDSL, config, market)
        set({ backtestResult: result, backtestHistory: result.history })
        return result
      } catch (error: unknown) {
        if (!controller.signal.aborted && get().strategyDSL === strategyDSL) {
          const message = error instanceof Error ? error.message : 'Historical market data is unavailable.'
          set({ backtestError: message })
          if (get().buildupPipelineStage === 0) toast.error(message)
        }
        return null
      } finally {
        if (backtestRequest?.controller === controller) {
          backtestRequest = undefined
          set({ isBacktesting: false })
        }
      }
    })()
    backtestRequest = { controller, key, promise }
    return promise
  },

  setIsBacktestDrawerOpen: (isOpen) => set({ isBacktestDrawerOpen: isOpen }),
  setBacktestResult: (result) => set({ backtestResult: result, backtestHistory: null, backtestError: null }),
  runBacktest: () => {
    set({ isBacktestDrawerOpen: true })
    void get().runHistoricalBacktest()
  },

  executeFullEndToEndBuild: async (textToParse) => {
    const text = textToParse.trim()
    const { aiModel, claudeApiKey, groqApiKey, geminiApiKey, strategyDSL, chatHistory, addChatMessage,
      buildupPipelineStage } = get()
    if (!text || buildupPipelineStage > 0) return false

    if (chatHistory.at(-1)?.role === 'user' && chatHistory.at(-1)?.content === text &&
        /\b(backtest|simulate|simulation|re-run)\b/i.test(text)) {
      const pending = backtestRequest?.promise
      const result = pending ? await pending : get().backtestResult
      const coverage = get().backtestHistory
      const content = result && coverage
        ? `Historical backtest used ${coverage.candleCount.toLocaleString()} closed Binance Spot ${coverage.timeframe} candles. Return ${result.metrics.totalReturn}, drawdown ${result.metrics.maxDrawdown}, ${result.metrics.totalTrades} trades.`
        : get().backtestError ?? 'Run the historical backtest again with a valid strategy.'
      addChatMessage({ role: 'assistant', content, metadata: { strategy: strategyDSL ?? undefined, backtestResult: result ?? undefined } })
      return false
    }

    const { isAuthenticated, user } = useAuthStore.getState()
    const learning = getBuilderLearningStorage(isAuthenticated ? user?.email ?? null : null)
    set({ buildupPipelineStage: 1 })
    addChatMessage({ role: 'user', content: text })
    try {
      const response = await fetch('/api/parse-strategy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer at_admin_master_secret',
          ...(claudeApiKey ? { 'x-claude-api-key': claudeApiKey } : {}),
          ...(groqApiKey ? { 'x-groq-api-key': groqApiKey } : {}),
          ...(geminiApiKey ? { 'x-gemini-api-key': geminiApiKey } : {}),
        },
        body: JSON.stringify({
          text,
          model: aiModel,
          currentStrategy: strategyDSL,
          builderLearning: learning.read(),
          pendingStrategy: chatHistory.at(-1)?.metadata?.pendingStrategy,
          chatHistory: chatHistory.map(({ role, content }) => ({ role, content })).slice(-10),
        }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'The strategy compiler is unavailable.')
      const metadata: ChatMessage['metadata'] = {
        isAi: data.isAi,
        modelUsed: data.modelUsed || 'AlgoRush Copilot',
        reasoning: data.reasoning,
        pendingStrategy: data.pendingStrategy,
        riskAssessment: data.riskAssessment,
        suggestedTweaks: data.suggestedTweaks,
        latencyMs: data.latencyMs,
        verificationAudit: data.verificationAudit,
      }
      if (data.status === 'CONVERSATIONAL' || data.status === 'NEEDS_CLARIFICATION') {
        if (data.status === 'NEEDS_CLARIFICATION') learning.update(memory => learnBuilderLessons(memory, data.learningFeedback))
        const content = data.clarificationMessage || data.conversationalResponse || 'Add details to continue building the strategy.'
        addChatMessage({ role: 'assistant', content, metadata })
        return false
      }
      if (data.status !== 'SUCCESS') throw new Error('The compiler returned an unexpected response.')
      const checked = StrategyDSLSchema.safeParse(data.strategy)
      if (!checked.success) throw new Error('The compiler returned an invalid strategy.')
      learning.update(memory => learnBuilderLessons(memory, data.learningFeedback))
      const strategy = checked.data
      set({ buildupPipelineStage: 3 })
      get().updateStrategy(strategy)
      set({ buildupPipelineStage: 5 })
      const backtestResult = await get().runHistoricalBacktest()
      if (get().strategyDSL !== strategy) return false
      learning.update(memory => learnBuilderOutcome(memory, strategy, backtestResult, strategyDSL, text))
      const backtestError = get().backtestError ?? undefined
      const coverage = backtestResult?.history
      const historicalNote = coverage
        ? `Historical simulation covered ${coverage.candleCount.toLocaleString()} closed Binance Spot ${coverage.timeframe} candles from ${new Date(coverage.from).toISOString()} to ${new Date(coverage.through).toISOString()}. Fees ${coverage.feeRate}% and slippage ${coverage.slippage}%.`
        : backtestError ? `Historical simulation unavailable. ${backtestError}` : undefined
      const reasoning = [metadata.reasoning, historicalNote].filter(Boolean).join(' ')
      const report: BuildupReport = {
        strategy,
        prompt: text,
        modelUsed: metadata.modelUsed ?? aiModel,
        isAi: Boolean(metadata.isAi),
        reasoning,
        riskAssessment: metadata.riskAssessment,
        suggestedTweaks: metadata.suggestedTweaks,
        verificationAudit: metadata.verificationAudit,
        backtestResult: backtestResult ?? undefined,
        backtestError,
        timestamp: Date.now(),
      }
      set({ lastBuildupReport: report, isBuildupHubOpen: true })
      const markets = strategy.instruments.map(instrument => instrument.symbol).join(', ')
      const entryCount = strategy.entryConditions.length
      const exitCount = strategy.exitConditions?.length ?? 0
      const backtestNote = backtestError ? `\n\nHistorical backtest unavailable. ${backtestError}` : ''
      addChatMessage({
        role: 'assistant',
        content: `### ${strategy.name}\n\n${strategy.description}\n\n**${strategy.action.type}** · ${markets} · ${strategy.timeframe ?? '15m'}\n\n${entryCount} entry rules and ${exitCount} exit rules are on the canvas.${backtestNote}`,
        metadata: { ...metadata, reasoning, strategy, backtestResult: backtestResult ?? undefined },
      })
      toast.success(`Compiled ${strategy.name}`)
      return true
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'The strategy compiler is unavailable.'
      addChatMessage({ role: 'assistant', content: message })
      toast.error(message)
      return false
    } finally {
      set({ buildupPipelineStage: 0 })
    }
  },
}))
