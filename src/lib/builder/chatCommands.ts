import type { BacktestConfig } from './backtestHistory'
import type { ChatMessage } from '@/store/useBuilderStore'

const describesRules = /\b(?:buy|sell|short|long|enter|entry|when|crosses|crossing|breaks?|above|below|ema|sma|rsi|macd|bollinger|supertrend|vwap|donchian|keltner|stop loss|take profit)\b/i

/** Settings for re-running the current strategy, or undefined when the text describes a strategy of its own. */
export function parseBacktestCommand(input: string): Partial<BacktestConfig> | undefined {
  const text = input.trim()
  if (!/\b(?:backtest|simulate|simulation|re-?run)\b/i.test(text) || describesRules.test(text) ||
      /^(?:open|show|view|switch)\b/i.test(text) || /\?\s*$/.test(text)) return undefined

  const config: Partial<BacktestConfig> = {}
  const money = text.match(/\$\s*([\d,]+(?:\.\d+)?)\s*(k|m)?\b/i) ??
    text.match(/\b([\d,]+(?:\.\d+)?)\s*(k|m)?\s*(?:usd|usdt|dollars?|capital|balance)\b/i) ??
    text.match(/\b(?:capital|balance|funds)\s*(?:of|is|to|:)?\s*([\d,]+(?:\.\d+)?)\s*(k|m)?\b/i)
  if (money) {
    const scale = { k: 1_000, m: 1_000_000 }[money[2]?.toLowerCase() ?? ''] ?? 1
    const capital = Number(money[1].replaceAll(',', '')) * scale
    if (capital > 0) config.capital = capital
  }
  const span = text.match(/\b(\d+|one|two|a)[\s-]*(d|days?|w|weeks?|months?|y|years?)\b/i)
  if (span) {
    const count = { one: 1, a: 1, two: 2 }[span[1].toLowerCase()] ?? Number(span[1])
    const unit = span[2].toLowerCase()
    const days = count * (unit.startsWith('w') ? 7 : unit.startsWith('m') ? 30 : unit.startsWith('y') ? 365 : 1)
    if (days >= 1) config.days = Math.min(days, 1_825)
  }
  const slippage = text.match(/(\d+(?:\.\d+)?)\s*%\s*slippage/i) ?? text.match(/slippage\s*(?:of|to|at)?\s*(\d+(?:\.\d+)?)\s*%/i)
  if (slippage) config.slippage = Number(slippage[1])
  const fee = text.match(/(\d+(?:\.\d+)?)\s*%\s*(?:taker\s+|maker\s+|trading\s+)?fees?/i) ?? text.match(/fees?\s*(?:of|to|at)?\s*(\d+(?:\.\d+)?)\s*%/i)
  if (fee) config.feeRate = Number(fee[1])
  return config
}

export function isOptimizeCommand(text: string): boolean {
  return /\b(?:auto-?optimi[sz]e|optimi[sz]e|find best parameters|run genetic)\b/i.test(text) && !describesRules.test(text) && !/\?\s*$/.test(text)
}

/** The unanswered question, kept through failed requests and side questions until a strategy is built. */
export function openClarification(history: ChatMessage[]) {
  for (const { metadata } of [...history].reverse()) {
    if (metadata?.pendingStrategy) return metadata.pendingStrategy
    if (metadata?.completesBuild) return undefined
  }
}

/** Explains a failed compiler request in words that say what to do next. */
export function describeBuildFailure(status: number, error: unknown, retryAfter: string | null): string {
  const detail = typeof error === 'string' && error.trim() ? error.trim() : undefined
  if (status === 429) {
    const seconds = Number(retryAfter)
    const wait = seconds > 0 ? seconds < 120 ? `in ${Math.ceil(seconds)} seconds` : `in about ${Math.ceil(seconds / 60)} minutes` : 'in a minute'
    return `${detail ?? 'The request limit was reached.'} Try again ${wait}.`
  }
  if (status === 502 || status === 503 || status === 504) return `${detail ?? 'The strategy compiler is busy or unavailable.'} Try again in a moment.`
  if (status >= 500) return 'The strategy compiler failed on this request. Try again, or describe the rules in shorter sentences.'
  return detail ?? 'The strategy compiler did not accept this request.'
}
