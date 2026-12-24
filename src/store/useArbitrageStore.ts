import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export interface ArbitrageExecution {
  id: string;
  timestamp: number;
  pair: string;
  strategyType: 'SPATIAL' | 'BASIS' | 'TRIANGULAR';
  buyExchange: string;
  sellExchange: string;
  buyPrice: number;
  sellPrice: number;
  allocatedCapitalUsdt: number;
  quantity: number;
  grossSpreadPct: number;
  grossProfitUsdt: number;
  buyFeeUsdt: number;
  sellFeeUsdt: number;
  networkGasFeeUsdt: number;
  vwapSlippageCostUsdt: number;
  totalCostsUsdt: number;
  netProfitUsdt: number;
  netRoiPct: number;
  executionTimeMs: number;
  status: 'COMPLETED' | 'HEDGED' | 'SETTLING' | 'FAILED';
  notes?: string;
}

export interface ArbitrageBotInstance {
  id: string;
  name: string;
  pair: string;
  strategyType: 'SPATIAL' | 'BASIS' | 'TRIANGULAR';
  buyExchange: string;
  sellExchange: string;
  allocatedCapitalUsdt: number;
  minSpreadPct: number;
  status: 'RUNNING' | 'PAUSED';
  createdAt: number;
  totalExecutions: number;
  totalProfitUsdt: number;
  lastExecutionTimestamp?: number;
}

export interface ArbitrageStoreState {
  executions: ArbitrageExecution[];
  activeBots: ArbitrageBotInstance[];
  totalRealizedProfitUsdt: number;
  totalVolumeExecutedUsdt: number;
  totalTradesCount: number;
  winRatePct: number;

  // Actions
  logExecution: (execution: Omit<ArbitrageExecution, 'id'>) => ArbitrageExecution;
  clearExecutionHistory: () => void;
  deployBot: (bot: Omit<ArbitrageBotInstance, 'id' | 'createdAt' | 'totalExecutions' | 'totalProfitUsdt'>) => ArbitrageBotInstance;
  toggleBotStatus: (id: string) => void;
  removeBot: (id: string) => void;
  recordBotExecution: (botId: string, profit: number) => void;
}

export const useArbitrageStore = create<ArbitrageStoreState>()(
  persist(
    (set, get) => ({
      executions: [],
      activeBots: [],
      totalRealizedProfitUsdt: 0,
      totalVolumeExecutedUsdt: 0,
      totalTradesCount: 0,
      winRatePct: 0,

      logExecution: (executionData) => {
        const id = 'arb-exec-' + Math.random().toString(36).substring(2, 10) + '-' + Date.now()
        const newExecution: ArbitrageExecution = {
          ...executionData,
          id
        }

        set((state) => {
          const updatedExecutions = [newExecution, ...state.executions]
          const totalRealizedProfit = updatedExecutions.reduce((acc, curr) => acc + curr.netProfitUsdt, 0)
          const totalVolume = updatedExecutions.reduce((acc, curr) => acc + curr.allocatedCapitalUsdt, 0)
          const winningTrades = updatedExecutions.filter((t) => t.netProfitUsdt > 0).length
          const winRate = updatedExecutions.length > 0 ? (winningTrades / updatedExecutions.length) * 100 : 0

          return {
            executions: updatedExecutions,
            totalRealizedProfitUsdt: +totalRealizedProfit.toFixed(2),
            totalVolumeExecutedUsdt: Math.round(totalVolume),
            totalTradesCount: updatedExecutions.length,
            winRatePct: +winRate.toFixed(1)
          }
        })

        return newExecution
      },

      clearExecutionHistory: () => {
        set({
          executions: [],
          totalRealizedProfitUsdt: 0,
          totalVolumeExecutedUsdt: 0,
          totalTradesCount: 0,
          winRatePct: 0
        })
      },

      deployBot: (botData) => {
        const id = 'bot-' + Math.random().toString(36).substring(2, 8) + '-' + Date.now()
        const newBot: ArbitrageBotInstance = {
          ...botData,
          id,
          createdAt: Date.now(),
          totalExecutions: 0,
          totalProfitUsdt: 0
        }

        set((state) => ({
          activeBots: [newBot, ...state.activeBots]
        }))

        return newBot
      },

      toggleBotStatus: (id) => {
        set((state) => ({
          activeBots: state.activeBots.map((b) =>
            b.id === id ? { ...b, status: b.status === 'RUNNING' ? 'PAUSED' : 'RUNNING' } : b
          )
        }))
      },

      removeBot: (id) => {
        set((state) => ({
          activeBots: state.activeBots.filter((b) => b.id !== id)
        }))
      },

      recordBotExecution: (botId, profit) => {
        set((state) => ({
          activeBots: state.activeBots.map((b) =>
            b.id === botId
              ? {
                  ...b,
                  totalExecutions: b.totalExecutions + 1,
                  totalProfitUsdt: +(b.totalProfitUsdt + profit).toFixed(2),
                  lastExecutionTimestamp: Date.now()
                }
              : b
          )
        }))
      }
    }),
    {
      name: 'algotext-arbitrage-storage',
      // Version 0 shipped with sample trades and bots that nobody had run.
      version: 1,
      migrate: () => ({ executions: [], activeBots: [], totalRealizedProfitUsdt: 0, totalVolumeExecutedUsdt: 0, totalTradesCount: 0, winRatePct: 0 })
    }
  )
)
