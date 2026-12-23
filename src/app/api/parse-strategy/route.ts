import { NextResponse } from 'next/server'
import { builderLearningHints, readBuilderLearning, type BuilderLesson } from '@/lib/builder/learning'
import { conditionLabel } from '@/lib/builder/strategyGraph'
import { parseStrategyWithClaude } from '@/lib/parser/claude'
import { designFallback } from '@/lib/parser/designDraft'
import { generateDynamicQuantThinkingResponse, isExplicitStrategyIntent, parseStrategyWithGemini } from '@/lib/parser/gemini'
import { parseStrategyWithGroq } from '@/lib/parser/groq'
import { queryLocalOllama } from '@/lib/parser/ollama'
import { addStrategyDetail, collapseWhitespace, compilePlainEnglish, isStrategyEdit, type MissingStrategyField } from '@/lib/parser/plainEnglish'
import { auditCompiledStrategy, checkObservedEntrySignals, designRequirementError, preservesStrategyConstraints } from '@/lib/parser/strategyAudit'
import type { ParserMode } from '@/lib/parser/strategyInstructions'
import { isSameOriginRequest } from '@/lib/exchanges/sameOrigin'
import { readJson } from '@/lib/server/body'
import { consumeAiQuota, limited, limits } from '@/lib/server/rateLimit'
import { paperStrategyError } from '@/lib/paper/strategy'
import { StrategyDSLSchema, type StrategyDSL } from '@/lib/types/strategy'

export const maxDuration = 45

function string(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function ask(message: string, draft?: string, missing?: MissingStrategyField, learningFeedback?: BuilderLesson[]) {
  return NextResponse.json({ status: 'NEEDS_CLARIFICATION', clarificationMessage: message, learningFeedback,
    pendingStrategy: draft && missing ? { draft, missing } : undefined })
}

function describeDesignChoices(strategy: StrategyDSL): string[] {
  const describe = (conditions: StrategyDSL['entryConditions']) => conditions.map((condition, index) =>
    `${conditionLabel(condition, strategy.timeframe)}${index + 1 === conditions.length ? '' : ` ${condition.logicalOperator ?? 'AND'}`}`).join(' ')
  const elapsed = strategy.exitConditions?.some(condition => condition.left.type.startsWith('TIME_SINCE_'))
  return [
    `Entry uses ${describe(strategy.entryConditions)}`,
    ...(strategy.exitConditions?.length ? [`Exit uses ${describe(strategy.exitConditions)}${elapsed ? ', with elapsed-time thresholds in seconds' : ''}`] : []),
    `Position leverage is ${strategy.action.leverage ?? strategy.riskParameters.leverage ?? 1}x`,
  ]
}

async function success(strategy: StrategyDSL, start: number, options: {
  isAi: boolean; modelUsed: string; assumptions: string[]; reasoning?: string; riskAssessment?: string;
  learningFeedback?: BuilderLesson[]; learningApplied?: boolean;
}) {
  const verificationNote = await checkObservedEntrySignals(strategy)
  const demoCheck = paperStrategyError(strategy)
  const risk = strategy.riskParameters
  const exitCount = strategy.exitConditions?.length ?? 0
  const limits = [
    risk.stopLossPercentage && `${risk.stopLossPercentage}% stop loss`,
    !risk.takeProfitLadder?.length && risk.takeProfitPercentage && `${risk.takeProfitPercentage}% take profit`,
    risk.trailingStopPercentage && `${risk.trailingStopPercentage}% trailing stop`,
    risk.takeProfitLadder?.length && `${risk.takeProfitLadder.length} take-profit tiers`,
  ].filter(Boolean)
  return NextResponse.json({
    ...options,
    status: 'SUCCESS',
    strategy,
    latencyMs: Date.now() - start,
    verificationNote,
    reasoning: [
      options.reasoning,
      `Signals use closed ${strategy.timeframe} candles and each indicator uses its specified timeframe.`,
      verificationNote,
      options.learningApplied ? 'The builder used feedback from earlier builds to guide this draft.' : undefined,
      options.assumptions.length ? `Assumptions used — ${options.assumptions.join(', ')}.` : undefined,
    ].filter(Boolean).join('\n\n'),
    riskAssessment: [options.riskAssessment, `${exitCount} signal exit${exitCount === 1 ? '' : 's'}${limits.length ? ` with ${limits.join(', ')}` : ''}.`, demoCheck].filter(Boolean).join(' '),
  })
}

function lessonForDraft(error: string): BuilderLesson {
  if (error.includes('offset between 0 and 100')) return 'OFFSET_RANGE'
  if (error.includes('uses elapsed seconds')) return 'TIMER_SHAPE'
  if (error.startsWith('What different value or indicator')) return 'SELF_COMPARISON'
  return 'INVALID_RULE'
}

export async function POST(req: Request) {
  const start = Date.now()
  const denied = await limited(req, limits.parse)
  if (denied) return denied
  const body = await readJson(req)
  const text = collapseWhitespace(string(body?.text))
  if (!text || text.length > 6_000) {
    return NextResponse.json({ error: 'Enter a strategy or question of up to 6,000 characters.' }, { status: 400 })
  }

  const model = string(body?.model) || 'claude-sonnet-4-6'
  const checkedCurrent = StrategyDSLSchema.safeParse(body.currentStrategy)
  const currentStrategy = checkedCurrent.success ? checkedCurrent.data : undefined
  const chatHistory: Array<{ role: 'user' | 'assistant'; content: string }> = Array.isArray(body.chatHistory)
    ? body.chatHistory.slice(-10).flatMap((message: { role?: unknown; content?: unknown } | null) =>
      (message?.role === 'user' || message?.role === 'assistant') && typeof message.content === 'string'
        ? [{ role: message.role, content: message.content.slice(0, 4_000) }] : [],
    ) : []
  const conceptualQuestion = /^(?:what|why|how|should|does|is|explain|compare|teach)\b/i.test(text)
  const explicitTrade = /^(?:(?:please|i want to)\s+)?(?:buy|sell|(?:go|enter)\s+(?:long|short)|long|short)\b/i.test(text) ||
    /^(?:if|when)\b.*\b(?:then |,\s*)(?:buy|sell|long|short)\b/i.test(text)
  const editing = !!currentStrategy && isStrategyEdit(text)
  const explicitBuild = /\b(?:build|create|write|make|design|generate|propose|draft)\b[\s\S]*\b(?:strategy|bot|algorithm|setup)\b/i.test(text)
  const design = explicitBuild && !editing && !/\b(?:when|if|once|whenever|entry\s*:|exit\s*:|then)\b/i.test(text)
  const pending = body.pendingStrategy
  const pendingDraft = collapseWhitespace(string(pending?.draft))
  const missing = pending?.missing
  const continued = !conceptualQuestion && !explicitBuild && pendingDraft.length > 0 && pendingDraft.length <= 6_000 &&
    (missing === 'market' || missing === 'side' || missing === 'entry')
    ? addStrategyDetail(pendingDraft, text, missing) : undefined
  const building = !conceptualQuestion && (explicitTrade || explicitBuild || editing || !!continued || isExplicitStrategyIntent(text, chatHistory))
  const draft = continued ?? text
  const local = building ? compilePlainEnglish(draft, continued ? undefined : currentStrategy) : undefined

  if (local && 'strategy' in local) {
    const { strategy, assumptions } = local
    const error = auditCompiledStrategy(strategy)
    if (error) return ask(error)
    return success(strategy, start, {
      assumptions,
      isAi: false,
      modelUsed: 'Plain English compiler',
    })
  }

  if (local && (editing || (!local.tryProvider && !(design && (local.missing === 'side' || local.missing === 'entry'))))) {
    return ask(local.clarification, draft, local.missing)
  }

  const key = string(body.apiKey)
  const ownClaudeKey = string(req.headers.get('x-claude-api-key')) || string(body.claudeApiKey) ||
    (key.startsWith('sk-ant-') ? key : '')
  const ownGroqKey = string(req.headers.get('x-groq-api-key')) || string(body.groqApiKey) ||
    (key.startsWith('gsk_') ? key : '')
  const ownGeminiKey = string(req.headers.get('x-gemini-api-key')) ||
    (!key.startsWith('sk-ant-') && !key.startsWith('gsk_') ? key : '')
  // The platform's keys cost money, so they serve only the app itself and only within a quota.
  const suppliedKey = !!(ownClaudeKey || ownGroqKey || ownGeminiKey)
  if (!suppliedKey) {
    if (!isSameOriginRequest(req)) return NextResponse.json({ error: 'Supply your own AI provider key to use this endpoint directly.' }, { status: 401 })
    const overQuota = await consumeAiQuota(req)
    if (overQuota) return overQuota
  }
  const platform: Partial<NodeJS.ProcessEnv> = suppliedKey ? {} : process.env
  const claudeKey = ownClaudeKey || platform.ANTHROPIC_API_KEY || platform.CLAUDE_API_KEY
  const groqKey = ownGroqKey || platform.GROQ_API_KEY
  const geminiKey = ownGeminiKey || platform.GEMINI_API_KEY || platform.GOOGLE_API_KEY

  const mode: ParserMode = building ? 'build' : 'conversation'
  const constraints = local && 'constraints' in local ? local.constraints : undefined
  const side = constraints?.action?.type
  const learning = building ? builderLearningHints(readBuilderLearning(body.builderLearning), {
    symbol: constraints?.instruments?.[0]?.symbol,
    timeframe: constraints?.timeframe,
    side: side === 'BUY' || side === 'SELL' ? side : undefined,
  }) : undefined
  const learningFeedback = new Set<BuilderLesson>()
  const options = (signal: AbortSignal, feedback?: string) => ({
    text: [draft, learning?.hint, feedback ? `Compiler feedback on the first draft: ${feedback} Return a revised draft that preserves every requested rule.` : undefined].filter(Boolean).join('\n\n'),
    chatHistory, mode, signal,
  })
  const providers = [
    { name: 'claude', key: claudeKey, parse: (signal: AbortSignal, feedback?: string) => parseStrategyWithClaude({ ...options(signal, feedback), model: model.startsWith('claude') ? model : undefined, apiKey: claudeKey }) },
    { name: 'groq', key: groqKey, parse: (signal: AbortSignal, feedback?: string) => parseStrategyWithGroq({ ...options(signal, feedback), model: /groq|qwen|gpt-oss/.test(model) ? model : undefined, apiKey: groqKey }) },
    { name: 'gemini', key: geminiKey, parse: (signal: AbortSignal, feedback?: string) => parseStrategyWithGemini({ ...options(signal, feedback), model: model.startsWith('gemini') ? model : undefined, apiKey: geminiKey }) },
  ]
  const preferred = /groq|qwen|gpt-oss/.test(model) ? 'groq' : model.split('-')[0]
  providers.sort((a, b) => Number(b.name === preferred) - Number(a.name === preferred))
  let providerClarification: string | undefined
  let canRetryDraft = true
  const deadline = AbortSignal.any([req.signal, AbortSignal.timeout(building ? 34_000 : 12_000)])
  for (const provider of providers.filter(candidate => candidate.key)) {
    if (deadline.aborted) break
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(building ? 15_000 : 5_000)])
    try {
      let feedback: string | undefined
      while (!signal.aborted) {
        const result = await provider.parse(signal, feedback)
        if (!building && result.status === 'CONVERSATIONAL') return NextResponse.json({ ...result, isAi: true })
        if (building && result.status === 'SUCCESS' && result.strategy) {
          const strategy = { ...result.strategy, webhooks: undefined }
          const requirementError = !preservesStrategyConstraints(strategy, constraints)
            ? 'Preserve the explicitly specified market, timeframe, sizing and risk settings.' : designRequirementError(draft, strategy)
          const error = requirementError ?? auditCompiledStrategy(strategy)
          if (!error) return success(strategy, start, {
            isAi: true, modelUsed: result.modelUsed, reasoning: result.reasoning,
            riskAssessment: result.riskAssessment,
            assumptions: result.assumptions?.length ? result.assumptions : design ? describeDesignChoices(strategy) : [],
            learningApplied: Boolean(learning?.hint), learningFeedback: [...learningFeedback],
          })
          learningFeedback.add(requirementError ? 'EXPLICIT_REQUIREMENT' : lessonForDraft(error))
          providerClarification ??= error
          if (canRetryDraft) {
            feedback = error
            canRetryDraft = false
            continue
          }
        }
        if (building && result.status === 'NEEDS_CLARIFICATION') providerClarification ??= result.clarificationMessage
        break
      }
    } catch {
      // Provider availability must never substitute invented rules for a strategy.
    }
  }

  const fallback = design ? designFallback(draft, { breakoutPeriod: learning?.breakoutPeriod }) : undefined
  if (fallback && preservesStrategyConstraints(fallback.strategy, constraints) && !auditCompiledStrategy(fallback.strategy) &&
      !designRequirementError(draft, fallback.strategy)) {
    return success(fallback.strategy, start, {
      isAi: false, modelUsed: 'Local strategy template', assumptions: fallback.assumptions,
      learningApplied: learning?.breakoutPeriod !== undefined, learningFeedback: [...learningFeedback],
    })
  }
  if (providerClarification) return ask(providerClarification, undefined, undefined, [...learningFeedback])
  if (local) return ask(local.clarification, draft, local.missing, [...learningFeedback])

  if (/ollama|local/.test(model)) {
    const result = await queryLocalOllama(text, model).catch(() => null)
    if (result?.text) return NextResponse.json({ status: 'CONVERSATIONAL', conversationalResponse: result.text, modelUsed: result.model, isAi: true })
  }
  const conversation = generateDynamicQuantThinkingResponse(text, 'AlgoRush Copilot')
  return NextResponse.json({
    status: 'CONVERSATIONAL',
    conversationalResponse: conversation.response,
    suggestedTweaks: conversation.suggestions,
    isAi: false,
  })
}
