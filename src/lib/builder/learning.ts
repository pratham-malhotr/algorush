import type { HistoricalBacktest } from '@/lib/builder/backtestHistory'
import { TimeframeSchema, type StrategyDSL, type Timeframe } from '@/lib/types/strategy'

const lessonText = {
  OFFSET_RANGE: 'Use supported nonnegative candle offsets within the engine limit.',
  TIMER_SHAPE: 'Represent elapsed times in seconds without indicator parameters or a price source.',
  SELF_COMPARISON: 'Check that each rule compares genuinely distinct operands.',
  EXPLICIT_REQUIREMENT: 'Before returning a draft, check that it retains the requested market, side, timeframe, conditions, sizing and protections.',
  INVALID_RULE: 'Check that every rule uses executable candle operands and supported comparators.',
} as const

export type BuilderLesson = keyof typeof lessonText
type BuilderScope = { symbol: string; timeframe: Timeframe; side: 'BUY' | 'SELL' }
type BreakoutPattern = BuilderScope & { breakoutPeriod: number; corrected?: true }

export type BuilderLearning = {
  version: 1
  lessons: BuilderLesson[]
  patterns: BreakoutPattern[]
}

const maxPatterns = 16
const maxStorageLength = 4_096
const maxInputPatterns = 64
const symbolPattern = /^[A-Z0-9]{1,15}\/[A-Z0-9]{2,8}$/

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPeriod(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 500
}

function readLessons(input: unknown): BuilderLesson[] {
  if (!Array.isArray(input)) return []
  const recognized = input.slice(0, 20).filter((value): value is BuilderLesson =>
    typeof value === 'string' && Object.hasOwn(lessonText, value))
  return [...new Set(recognized)]
}

function sameScope(a: BuilderScope, b: Partial<BuilderScope>): boolean {
  return a.symbol === b.symbol && a.timeframe === b.timeframe && a.side === b.side
}

export function readBuilderLearning(input: unknown): BuilderLearning {
  const memory: BuilderLearning = { version: 1, lessons: [], patterns: [] }
  if (!isObject(input) || input.version !== memory.version) return memory
  memory.lessons = readLessons(input.lessons)
  if (!Array.isArray(input.patterns)) return memory

  for (const item of input.patterns.slice(0, maxInputPatterns)) {
    if (!isObject(item) || typeof item.symbol !== 'string' || !symbolPattern.test(item.symbol) ||
        (item.side !== 'BUY' && item.side !== 'SELL') || !isPeriod(item.breakoutPeriod)) continue
    const timeframe = TimeframeSchema.safeParse(item.timeframe)
    if (!timeframe.success) continue
    const pattern: BreakoutPattern = {
      symbol: item.symbol, timeframe: timeframe.data, side: item.side, breakoutPeriod: item.breakoutPeriod,
      ...(item.corrected === true ? { corrected: true } : {}),
    }
    if (!memory.patterns.some(previous => sameScope(previous, pattern))) memory.patterns.push(pattern)
    if (memory.patterns.length === maxPatterns) break
  }
  return memory
}

export function builderLearningHints(memory: BuilderLearning, scope?: Partial<BuilderScope>): { hint: string; breakoutPeriod?: number } {
  const pattern = scope && memory.patterns.find(candidate => sameScope(candidate, scope))
  const hints: string[] = memory.lessons.map(lesson => lessonText[lesson])
  if (pattern) {
    const basis = pattern.corrected ? 'A previously requested correction' : 'A previous draft that produced a historical fill'
    hints.push(`${basis} used a ${pattern.breakoutPeriod}-bar breakout for ${pattern.symbol} on ${pattern.timeframe}. Use this only when the user leaves the breakout period open for that same market, timeframe and side.`)
  }
  return { hint: hints.join('\n'), breakoutPeriod: pattern?.breakoutPeriod }
}

export function learnBuilderLessons(memory: BuilderLearning, feedback: unknown): BuilderLearning {
  const lessons = readLessons(feedback)
  if (lessons.length === 0) return memory
  return { ...memory, lessons: [...new Set([...lessons, ...memory.lessons])] }
}

function directionalBreakout(strategy?: StrategyDSL | null): BreakoutPattern | undefined {
  if (strategy?.instruments.length !== 1 || strategy.instruments[0].assetClass !== 'CRYPTO') return
  const { symbol } = strategy.instruments[0]
  const side = strategy.action.type
  if ((side !== 'BUY' && side !== 'SELL') || !symbolPattern.test(symbol)) return
  const timeframe = strategy.timeframe ?? '15m'
  const direction = side === 'BUY' ? 'ABOVE' : 'BELOW'
  const indicator = side === 'BUY' ? 'DONCHIAN_HIGH' : 'DONCHIAN_LOW'
  const periods = new Set(strategy.entryConditions.flatMap(rule => {
    const right = rule.right
    if (rule.left.type !== 'PRICE' || (rule.left.timeframe ?? timeframe) !== timeframe ||
        (rule.left.source ?? 'close') !== 'close' || (rule.left.offset ?? 0) !== 0 ||
        (rule.left.parameters?.factor ?? 1) !== 1 ||
        rule.comparator !== `CROSSES_${direction}` || typeof right !== 'object' ||
        right.type !== indicator || (right.timeframe ?? timeframe) !== timeframe || (right.offset ?? 0) !== 0 ||
        (right.parameters?.factor ?? 1) !== 1 || !isPeriod(right.parameters?.period)) return []
    return [right.parameters.period]
  }))
  if (periods.size !== 1) return
  const [breakoutPeriod] = periods
  return { symbol, timeframe, side, breakoutPeriod }
}

function requestedCorrection(text: string, breakoutPeriod: number): boolean {
  if (!/\b(?:change|update|adjust|set|replace|switch|instead)\b/i.test(text)) return false
  const periodBefore = /\b(\d{1,3})\s*[- ]?\s*(?:bar|period)s?\s+(?:donchian|breakout)\b/gi
  const periodAfter = /\b(?:donchian(?:\s+(?:high|low|channel))?|breakout)(?:\s+(?:lookback|period|length))?\s*(?:(?:to|with)\s+|=\s*|\(\s*)(\d{1,3})\b(?!\s*%)/gi
  return [...text.matchAll(periodBefore), ...text.matchAll(periodAfter)]
    .some(match => Number(match[1]) === breakoutPeriod)
}

export function learnBuilderOutcome(
  memory: BuilderLearning,
  strategy: StrategyDSL,
  backtest: HistoricalBacktest | null,
  currentStrategy?: StrategyDSL | null,
  text = '',
): BuilderLearning {
  if (!backtest || backtest.executionIssue || backtest.history.source !== 'Binance Spot' ||
      backtest.history.candleCount < 2 || backtest.trades.length === 0) return memory
  const pattern = directionalBreakout(strategy)
  if (!pattern) return memory

  const current = directionalBreakout(currentStrategy)
  if (current && sameScope(pattern, current) && current.breakoutPeriod !== pattern.breakoutPeriod &&
      requestedCorrection(text, pattern.breakoutPeriod)) {
    pattern.corrected = true
  }
  const previous = memory.patterns.find(candidate => sameScope(candidate, pattern))
  if (previous?.corrected && !pattern.corrected) return memory
  const retained = memory.patterns.filter(candidate => !sameScope(candidate, pattern))
  const patterns = [pattern, ...retained].sort((a, b) => Number(Boolean(b.corrected)) - Number(Boolean(a.corrected)))
  return { ...memory, patterns: patterns.slice(0, maxPatterns) }
}

type LearningStorage = Pick<Storage, 'getItem' | 'setItem'>

export function getBuilderLearningStorage(email: string | null, providedStorage?: LearningStorage) {
  const account = email?.trim().toLowerCase()
  const key = `algorush_builder_learning:${account ? `account:${account.slice(0, 320)}` : 'guest'}`
  function storage() {
    return providedStorage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
  }
  function read(): BuilderLearning {
    try {
      const value = storage()?.getItem(key)
      if (value && value.length <= maxStorageLength) return readBuilderLearning(JSON.parse(value))
    } catch {
      // Unavailable or corrupted storage must not prevent a strategy from compiling.
    }
    return readBuilderLearning(undefined)
  }
  return {
    read,
    update(change: (memory: BuilderLearning) => BuilderLearning) {
      const previous = read()
      const next = change(previous)
      if (next === previous) return
      try {
        storage()?.setItem(key, JSON.stringify(readBuilderLearning(next)))
      } catch {
        // Retain the build result if the browser rejects persistence.
      }
    },
  }
}
