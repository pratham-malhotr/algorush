import { strategyConditions } from '@/lib/paper/market'
import { StrategyDSLSchema } from '@/lib/types/strategy'

const maxConditions = 160 // For each direction. The compiler emits at most 80 entry and 80 exit clauses.

/** The strategy format with limits on size, so one request cannot demand unbounded work or storage. */
export const boundedStrategy = StrategyDSLSchema.refine(strategy => {
  const conditions = strategyConditions(strategy)
  const { filters, logicGates, webhooks, instruments, riskParameters, oppositeSide } = strategy
  const opposite = (oppositeSide?.entryConditions.length ?? 0) + (oppositeSide?.exitConditions?.length ?? 0)
  return conditions.length - opposite <= maxConditions && opposite <= maxConditions &&
    [instruments, filters, logicGates, webhooks, riskParameters.takeProfitLadder].every(list => (list?.length ?? 0) <= 20) &&
    conditions.every(({ left, right }) => [left, right].every(side => {
      const values = typeof side === 'object' ? Object.values(side.parameters ?? {}) : []
      return values.length <= 10 && values.every(value => Math.abs(value) <= 1_000)
    }))
}, 'The strategy is too large.')
