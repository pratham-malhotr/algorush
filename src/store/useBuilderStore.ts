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
import { describeBuildFailure, openClarification } from '@/lib/builder/chatCommands'
import { builderPreset } from '@/lib/builder/presets'
import { compileStrategyGraph, conditionLabel, conditionRole, executionLabel, projectStrategyGraph, reachableNodeIds, releaseConnector, removeGraphNodes, triggerLabel } from '@/lib/builder/strategyGraph'
import { StrategyDSLSchema, TimeframeSchema, type StrategyDSL } from '@/lib/types/strategy'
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
    completesBuild?: boolean;
    failed?: boolean;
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
    backtestHistory?: HistoricalBacktest['history'];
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
  importStrategy: (file: unknown) => boolean
  runHistoricalBacktest: () => Promise<HistoricalBacktest | null>
  autoLayoutNodes: () => void

  updateStrategy: (dsl: StrategyDSL) => void
  mutateCurrentStrategy: (updates: {
    leverage?: number;
    stopLoss?: number;
    takeProfit?: number;
    trailingStop?: number;
    stopLossAtrMultiple?: number;
    takeProfitAtrMultiple?: number;
    takeProfitRMultiple?: number;
    trailingStopAtrMultiple?: number;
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
  removeNodes: (ids: string[]) => void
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
  const { atrPeriod, stopLossAtrMultiple, takeProfitAtrMultiple, trailingStopAtrMultiple } = strategy.riskParameters
  return JSON.stringify([strategy.instruments, timeframe, strategy.entryConditions, strategy.exitConditions, strategy.oppositeSide,
    [atrPeriod, stopLossAtrMultiple, takeProfitAtrMultiple, trailingStopAtrMultiple], strategy.filters, config.days, config.benchmark, latestCloseTime(timeframe, Date.now())])
}

// React Flow reports the edges of a deleted node just before the node itself, in the same event.
let detachedEdges: Edge[] = []
let activeBuild: AbortController | undefined

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T
}

function pushSnapshot(state: BuilderState, canvas: CanvasSnapshot) {
  return { ...canvas, history: [...state.history.slice(0, state.historyIndex + 1), canvas], historyIndex: state.historyIndex + 1 }
}

function replaceSnapshot(state: BuilderState, canvas: CanvasSnapshot) {
  return { ...canvas, history: state.history.map((entry, index) => index === state.historyIndex ? canvas : entry) }
}

function relabelTrigger() {
  useBuilderStore.setState(state => {
    const strategy = state.strategyDSL
    if (!strategy) return state
    return replaceSnapshot(state, {
      edges: state.edges,
      nodes: state.nodes.map(node => node.type === 'triggerNode' ? { ...node, data: { ...node.data, label: triggerLabel(strategy) } } : node),
    })
  })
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
  aiModel: (typeof window !== 'undefined' ? (localStorage.getItem('algorush_ai_model') as AiModelType) : null) || 'groq-gpt-120b',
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
    const preserveCanvas = previous && ['entryConditions', 'exitConditions', 'oppositeSide', 'action', 'riskParameters', 'filters', 'logicGates', 'webhooks'].every(
      key => JSON.stringify(previous[key as keyof StrategyDSL]) === JSON.stringify(strategy[key as keyof StrategyDSL]),
    )
    const canvas = preserveCanvas ? {
      nodes: get().nodes.map(node => node.type === 'triggerNode' ? { ...node, data: { ...node.data, label: triggerLabel(strategy) } } : node),
      edges: get().edges,
    } : projectStrategyGraph(strategy)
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
    const { action, instruments } = current
    const risk = { ...current.riskParameters }
    // Each distance has one unit, so a new value replaces the one it was written in before.
    if (updates.stopLoss !== undefined || updates.stopLossAtrMultiple !== undefined) {
      risk.stopLossPercentage = updates.stopLoss
      risk.stopLossAtrMultiple = updates.stopLossAtrMultiple
    }
    if (updates.takeProfit !== undefined || updates.takeProfitAtrMultiple !== undefined || updates.takeProfitRMultiple !== undefined) {
      risk.takeProfitPercentage = updates.takeProfit
      risk.takeProfitAtrMultiple = updates.takeProfitAtrMultiple
      risk.takeProfitRMultiple = updates.takeProfitRMultiple
    }
    if (updates.trailingStop !== undefined || updates.trailingStopAtrMultiple !== undefined) {
      risk.trailingStopPercentage = updates.trailingStop
      risk.trailingStopAtrMultiple = updates.trailingStopAtrMultiple
    }
    const updated: StrategyDSL = {
      ...current,
      name: updates.name ?? current.name,
      timeframe: timeframe.success ? timeframe.data : current.timeframe,
      instruments: updates.symbol && instruments[0]
        ? [{ ...instruments[0], symbol: updates.symbol }, ...instruments.slice(1)]
        : instruments,
      action: withoutUndefined({
        ...action,
        type: updates.side ?? action.type,
        orderType: updates.orderType ?? action.orderType,
        quantityValue: updates.quantityValue ?? action.quantityValue,
        leverage: updates.leverage ?? action.leverage,
      }),
      riskParameters: withoutUndefined({ ...risk, leverage: updates.leverage ?? risk.leverage }),
    }
    get().updateStrategy(updated)
    toast.success("Strategy updated")
  },

  onNodesChange: (changes: NodeChange[]) => {
    const removed = changes.flatMap(change => change.type === 'remove' ? [change.id] : [])
    const others = changes.filter(change => change.type !== 'remove')
    if (others.length > 0) {
      const nodes = applyNodeChanges(others, get().nodes)
      if (others.every(change => change.type === 'select')) set({ nodes })
      else set(state => replaceSnapshot(state, { nodes, edges: state.edges }))
      if (others.some(change => change.type === 'add' || change.type === 'reset')) get().compileGraphToDSL()
    }
    if (removed.length > 0) get().removeNodes(removed)
  },

  removeNodes: (ids) => {
    set(state => {
      const known = new Set(state.edges.map(edge => edge.id))
      const edges = [...state.edges, ...detachedEdges.filter(edge => !known.has(edge.id))]
      const canvas = removeGraphNodes(state.nodes, edges, ids)
      return {
        ...(detachedEdges.length > 0 ? replaceSnapshot(state, canvas) : pushSnapshot(state, canvas)),
        selectedNodeId: state.selectedNodeId && ids.includes(state.selectedNodeId) ? null : state.selectedNodeId,
      }
    })
    detachedEdges = []
    get().compileGraphToDSL()
  },

  onEdgesChange: (changes: EdgeChange[]) => {
    const removed = new Set(changes.flatMap(change => change.type === 'remove' ? [change.id] : []))
    const edges = applyEdgeChanges(changes, get().edges)
    if (removed.size > 0) {
      detachedEdges = get().edges.filter(edge => removed.has(edge.id))
      queueMicrotask(() => { detachedEdges = [] })
      set(state => pushSnapshot(state, { nodes: state.nodes, edges }))
    } else {
      set({ edges })
    }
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
      const current = state.nodes.find(node => node.id === id)
      const changesRole = newData.category !== undefined && current?.type === 'conditionNode' &&
        conditionRole(newData.category) !== conditionRole(current.data.category)
      const nodes = (changesRole ? releaseConnector(state.nodes, id) : state.nodes).map(node => {
        if (node.id !== id) return node
        const data = { ...node.data, ...newData }
        if (newData.dslCondition) data.label = conditionLabel(newData.dslCondition)
        if (newData.dslAction) data.label = executionLabel(newData.dslAction)
        if (newData.dslGate) data.label = newData.dslGate.operator.replaceAll('_', ' ')
        return { ...node, data }
      })
      const edges = state.edges.map(edge => edge.source === id && newData.dslCondition && edge.label
        ? { ...edge, label: newData.dslCondition.logicalOperator ?? 'AND' } : edge)
      return pushSnapshot(state, { nodes, edges })
    })
    get().compileGraphToDSL()
  },
  
  addChatMessage: (msg) => set(state => ({ chatHistory: [...state.chatHistory, msg] })),
  clearChatHistory: () => {
    activeBuild?.abort()
    activeBuild = undefined
    set({ buildupPipelineStage: 0, chatHistory: [{ 
      role: 'assistant', 
      content: "👋 **Welcome to AlgoRush AI Quant Copilot.**\n\nI am your institutional quantitative architect. You can ask me any question about trading concepts, indicator mathematics, market conditions, or risk frameworks—or describe a trading strategy in natural language, and I will compile it into an executable visual flowchart algorithm with live backtesting.",
      metadata: {
        isAi: true,
        modelUsed: 'AlgoRush Copilot',
        reasoning: 'Calibrated for institutional algorithmic compilation, multi-factor risk audits, and high-frequency strategy formulation.'
      }
    }] })
  },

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
    const strategy = compileStrategyGraph(nodes, edges, null, get().allocation)
    const { riskParameters: risk, oppositeSide, logicGates = [] } = strategy
    if (conditionNodes.length > 0 && strategy.entryConditions.length === 0) {
      errors.push(oppositeSide ? "Add an entry rule for the main direction, not only the opposite one." : "Connect an entry rule to the start node.")
    }
    if (oppositeSide && oppositeSide.entryConditions.length === 0) {
      errors.push("The opposite direction has exit rules but no entry rule.")
    }
    if (oppositeSide && (strategy.action.orderType ?? 'MARKET') !== 'MARKET') {
      errors.push("Trading both directions needs market orders.")
    }
    const stop = risk.stopLossPercentage ?? risk.stopLossAtrMultiple
    if (risk.stopLossPercentage && risk.stopLossAtrMultiple) errors.push("Give the stop loss as a percentage or an ATR multiple, not both.")
    if ([risk.takeProfitPercentage, risk.takeProfitAtrMultiple, risk.takeProfitRMultiple].filter(Boolean).length > 1) {
      errors.push("Give the take profit in one unit, a percentage, an ATR multiple or an R multiple.")
    }
    if (risk.trailingStopPercentage && risk.trailingStopAtrMultiple) errors.push("Give the trailing stop as a percentage or an ATR multiple, not both.")
    if (risk.takeProfitRMultiple && !stop) errors.push("An R-multiple target needs a stop loss.")
    if ((risk.riskPerTradePct || strategy.action.quantityType === 'VOLATILITY_RISK_PCT') && !stop) {
      errors.push("Risk-based position sizing needs a stop loss.")
    }
    const score = logicGates.find(gate => gate.operator === 'WEIGHTED_SCORE')
    for (const rules of score ? [strategy.entryConditions, ...(oppositeSide ? [oppositeSide.entryConditions] : [])] : []) {
      const scored = rules.filter(rule => !rule.required).length
      if (rules.length > 0 && (score!.threshold ?? 2) > scored) {
        errors.push(`The score gate needs ${score!.threshold ?? 2} matches, but only ${scored} rules are scored.`)
      }
    }

    const executeNodes = nodes.filter(n => n.type === 'executeNode')
    if (executeNodes.length === 0) {
      errors.push("Missing Execution node (BUY / SELL action required).")
    }

    // Nodes that the start node cannot reach are left out of the compiled strategy.
    const reachable = reachableNodeIds(nodes, edges)
    if (triggerNode) nodes.forEach(n => {
      if (!reachable.has(n.id)) warnings.push(`Node '${n.data.label || n.id}' is not connected to the start node, so it is ignored.`)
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
      ...compileStrategyGraph(nodes, edges, strategyDSL, allocation),
    }

    set({ strategyDSL: newDsl, backtestResult: null, backtestHistory: null, backtestError: null })
  },

  loadPresetTemplate: (templateId: string) => {
    const preset = builderPreset(templateId)
    if (!preset) {
      toast.error('That preset is not available.')
      return
    }
    get().updateStrategy(structuredClone(preset))
    toast.success(`Loaded strategy ${preset.name}`)
  },

  loadStrategyIntoCanvas: (strategyInput) => {
    const checked = StrategyDSLSchema.safeParse(strategyInput)
    const strategy = checked.success ? checked.data : normalizeStrategyDSL(strategyInput)
    get().updateStrategy(strategy)
    toast.success(`Loaded strategy '${strategy.name}' into the canvas`)
  },

  importStrategy: (file) => {
    if (typeof file !== 'object' || file === null) return false
    const { dsl, canvas } = file as { dsl?: unknown; canvas?: { nodes?: Node[]; edges?: Edge[] } }
    const definition = dsl ?? ('entryConditions' in file ? file : undefined)
    if (definition) get().loadStrategyIntoCanvas(definition)
    if (!Array.isArray(canvas?.nodes) || !canvas.nodes.length) return definition !== undefined
    const edges = Array.isArray(canvas.edges) ? canvas.edges : []
    const strategy = get().strategyDSL
    // The saved layout is used only while it describes the same strategy as the definition.
    const compiled = compileStrategyGraph(canvas.nodes, edges, strategy, get().allocation)
    if (definition && Object.entries(compiled).some(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(strategy?.[key as keyof StrategyDSL]))) return true
    const snapshot = { nodes: canvas.nodes, edges }
    set({ ...snapshot, history: [snapshot], historyIndex: 0, selectedNodeId: null })
    if (!definition) get().compileGraphToDSL()
    return true
  },

  autoLayoutNodes: () => {
    const { nodes } = get()
    const triggers = nodes.filter(n => n.type === 'triggerNode')
    const filters = nodes.filter(n => n.type === 'filterNode')
    const entries = nodes.filter(n => n.type === 'conditionNode' && !conditionRole(n.data?.category).includes('EXIT'))
    const logicGates = nodes.filter(n => n.type === 'logicGateNode')
    const execs = nodes.filter(n => n.type === 'executeNode')
    const ladders = nodes.filter(n => n.type === 'takeProfitLadderNode')
    const exits = nodes.filter(n => n.type === 'conditionNode' && conditionRole(n.data?.category).includes('EXIT'))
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

    set(state => replaceSnapshot(state, { nodes: layoutedNodes, edges: state.edges }))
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
      strategyDSL: null,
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
    relabelTrigger()
  },
  setTimeframe: (timeframe) => {
    const parsed = TimeframeSchema.safeParse(timeframe)
    if (!parsed.success) return
    const strategy = get().strategyDSL
    set({ timeframe: parsed.data, strategyDSL: strategy ? { ...strategy, timeframe: parsed.data } : null })
    get().compileGraphToDSL()
    relabelTrigger()
  },
  setAllocation: (allocation) => {
    set(state => ({
      allocation,
      ...replaceSnapshot(state, {
        edges: state.edges,
        nodes: state.nodes.map(node => {
          if (node.type !== 'executeNode' || node.data.dslAction?.quantityType !== 'PERCENT_OF_ACCOUNT') return node
          const dslAction = { ...node.data.dslAction, quantityValue: allocation }
          return { ...node, data: { ...node.data, dslAction, label: executionLabel(dslAction) } }
        }),
      }),
    }))
    get().compileGraphToDSL()
  },
  setMaxPerTrade: (max) => set({ maxPerTrade: max }),
  
  // Advanced Backtest Configuration & Execution
  backtestCapital: 10000,
  backtestDays: 90,
  backtestSlippage: 0.03,
  backtestFeeRate: 0.1,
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
          : loadHistoricalMarket(strategyDSL, config, AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])))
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
    if (!text) return false
    if (buildupPipelineStage > 0) {
      toast.info('The previous request is still being built. Send this one when it finishes.')
      return false
    }

    const { isAuthenticated, user } = useAuthStore.getState()
    const learning = getBuilderLearningStorage(isAuthenticated ? user?.email ?? null : null)
    const build = new AbortController()
    activeBuild = build
    const request: ChatMessage = { role: 'user', content: text }
    // Resetting the chat or signing in as someone else abandons the request.
    const isCurrent = () => activeBuild === build && get().chatHistory.includes(request)
    const pendingStrategy = openClarification(chatHistory)
    set({ buildupPipelineStage: 1 })
    addChatMessage(request)
    try {
      const response = await fetch('/api/parse-strategy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(claudeApiKey ? { 'x-claude-api-key': claudeApiKey } : {}),
          ...(groqApiKey ? { 'x-groq-api-key': groqApiKey } : {}),
          ...(geminiApiKey ? { 'x-gemini-api-key': geminiApiKey } : {}),
        },
        body: JSON.stringify({
          text,
          model: aiModel,
          currentStrategy: strategyDSL,
          builderLearning: learning.read(),
          pendingStrategy,
          chatHistory: chatHistory.filter(message => !message.metadata?.failed)
            .map(({ role, content }) => ({ role, content })).slice(-10),
        }),
        signal: AbortSignal.any([build.signal, AbortSignal.timeout(60_000)]),
      })
      const data = await response.json().catch(() => null)
      if (!isCurrent()) return false
      if (!response.ok) throw new Error(describeBuildFailure(response.status, data?.error, response.headers.get('Retry-After')))
      if (!data) throw new Error('The strategy compiler returned an unreadable answer. Try again.')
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
        const content = data.clarificationMessage || data.conversationalResponse || 'Add details to continue building the strategy.'
        if (data.status === 'NEEDS_CLARIFICATION') {
          learning.update(memory => learnBuilderLessons(memory, data.learningFeedback))
          toast.info(content)
        }
        addChatMessage({ role: 'assistant', content, metadata })
        return false
      }
      if (data.status !== 'SUCCESS') throw new Error('The compiler returned an unexpected response.')
      const checked = StrategyDSLSchema.safeParse(data.strategy)
      if (!checked.success) throw new Error('The compiler returned an invalid strategy.')
      if (JSON.stringify(get().strategyDSL) !== JSON.stringify(strategyDSL)) {
        throw new Error('You changed the strategy while this request was running, so your version was kept. Send the request again to apply it to the current strategy.')
      }
      learning.update(memory => learnBuilderLessons(memory, data.learningFeedback))
      const strategy = checked.data
      set({ buildupPipelineStage: 3 })
      get().updateStrategy(strategy)
      set({ buildupPipelineStage: 5 })
      const backtestResult = await get().runHistoricalBacktest()
      if (!isCurrent()) return false
      const edited = get().strategyDSL !== strategy
      if (!edited) learning.update(memory => learnBuilderOutcome(memory, strategy, backtestResult, strategyDSL, text))
      const backtestError = edited ? 'The strategy was edited while its backtest was running. Run the backtest again.' : get().backtestError ?? undefined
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
      set({ lastBuildupReport: report, isBuildupHubOpen: !edited })
      const markets = strategy.instruments.map(instrument => instrument.symbol).join(', ')
      const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`
      const opposite = strategy.oppositeSide
      const mainSide = strategy.action.type === 'SELL' ? 'short' : 'long'
      const oppositeName = mainSide === 'short' ? 'long' : 'short'
      const rules = [
        `${plural(strategy.entryConditions.length, `${opposite ? `${mainSide} ` : ''}entry rule`)} and ${plural(strategy.exitConditions?.length ?? 0, 'exit rule')}`,
        opposite && `${plural(opposite.entryConditions.length, `${oppositeName} entry rule`)} and ${plural(opposite.exitConditions?.length ?? 0, 'exit rule')}`,
      ].filter(Boolean).join(', plus ')
      const backtestNote = backtestError ? `\n\nHistorical backtest unavailable. ${backtestError}` : ''
      addChatMessage({
        role: 'assistant',
        content: `### ${strategy.name}\n\n${strategy.description}\n\n**${opposite ? 'LONG AND SHORT' : strategy.action.type}** · ${markets} · ${strategy.timeframe ?? '15m'}\n\nOn the canvas: ${rules}.${backtestNote}`,
        metadata: { ...metadata, completesBuild: true, reasoning, strategy, backtestResult: backtestResult ?? undefined, backtestHistory: coverage },
      })
      toast.success(`Compiled ${strategy.name}`)
      return true
    } catch (error: unknown) {
      if (!isCurrent()) return false
      const name = error instanceof Error ? error.name : ''
      const message = name === 'TimeoutError' ? 'The strategy compiler took too long to answer. Try again.'
        : error instanceof TypeError ? 'The strategy compiler could not be reached. Check your connection and try again.'
        : error instanceof Error ? error.message : 'The strategy compiler is unavailable.'
      addChatMessage({ role: 'assistant', content: `${message}\n\nYour current strategy was not changed.`, metadata: { failed: true } })
      toast.error(message)
      return false
    } finally {
      if (activeBuild === build) {
        activeBuild = undefined
        set({ buildupPipelineStage: 0 })
      }
    }
  },
}))
