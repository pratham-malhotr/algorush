import { NextResponse } from 'next/server'
import { builderLearningHints, readBuilderLearning, type BuilderLesson } from '@/lib/builder/learning'
import { designStrategy } from '@/lib/parser/archetypes'
import { parseStrategyWithClaude } from '@/lib/parser/claude'
import { designFallback } from '@/lib/parser/designDraft'
import { describeStrategy, ruleText } from '@/lib/parser/explain'
import { alignPastPeriod, alignPeriodOpen, alignRiskSizing, deadRule, instantExit, lostRequirement, unusedDetails } from '@/lib/parser/faithfulness'
import { generateDynamicQuantThinkingResponse, parseStrategyWithGemini } from '@/lib/parser/gemini'
import { parseStrategyWithGroq } from '@/lib/parser/groq'
import { isAnaphoricBuildRequest, isBuildRequest, isExplicitStrategyIntent, isQuestion } from '@/lib/parser/intentClassifier'
import { normalizeRequest, timePattern } from '@/lib/parser/language'
import { queryLocalOllama } from '@/lib/parser/ollama'
import { addStrategyDetail, collapseWhitespace, compilePlainEnglish, describesOnlyExits, isStrategyEdit, type MissingStrategyField } from '@/lib/parser/plainEnglish'
import { ProviderDraftError } from '@/lib/parser/salvage'
import { getMarkets } from '@/lib/parser/settings'
import { auditCompiledStrategy, checkObservedEntrySignals, designRequirementError, preservesStrategyConstraints } from '@/lib/parser/strategyAudit'
import { editStrategy, unrequestedChange } from '@/lib/parser/strategyEdits'
import type { ParserMode } from '@/lib/parser/strategyInstructions'
import { unsupportedRequest } from '@/lib/parser/unsupported'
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
    `${ruleText(condition, strategy.timeframe)}${index + 1 === conditions.length ? '' : ` ${condition.logicalOperator ?? 'AND'}`}`).join(' ')
  return [
    `Entry uses ${describe(strategy.entryConditions)}`,
    ...(strategy.exitConditions?.length ? [`Exit uses ${describe(strategy.exitConditions)}`] : []),
    `Position leverage is ${strategy.action.leverage ?? strategy.riskParameters.leverage ?? 1}x`,
  ]
}

const missingDetails = (details: string[]) => `No rule in this draft represents ${details.join(', ')} from the request, so check or reword that part`

/** Discloses choices that a provider made without listing them. */
function undisclosedChoices(text: string, strategy: StrategyDSL, assumptions: string[]): string[] {
  const listed = assumptions.join(' ').toLowerCase()
  const added: string[] = []
  const { symbol } = strategy.instruments[0]
  if (!getMarkets(text).length && !listed.includes(symbol.split('/')[0].toLowerCase())) added.push(`${symbol}, because no market was named`)
  if (strategy.timeframe && !new RegExp(timePattern).test(text) && !listed.includes(strategy.timeframe)) added.push(`${strategy.timeframe} signal candles`)
  const unused = unusedDetails(text, strategy)
  if (unused.length) added.push(missingDetails(unused))
  return [...assumptions, ...added]
}

/** Leftover words that describe a trading rule must be read or asked about, while filler such as "sleek" may be disclosed. */
function unreadRules(words: string[]): boolean {
  return /\d|[%$]|\b(?:when|if|exit|above|below|cross\w*|touch\w*|retest\w*|slop\w*|green|red|first|second|third|stay\w*|hold\w*|shorts?|longs?|buy|sell|pumps?|dumps?|average|mean|top|bottom|high|low|support|resistance|level|pattern|candles?|wick|gap|fib\w*|trendline|wave|elliott|wyckoff|smc|ict|fvg|liquidity|order block|head|shoulders|wedge|triangle|flag|heikin|renko|pivot|session|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekends?|before|after|until|then|no|not|never|except|every|all|per|max|correlat\w*|ratio|basket|portfolio|hedge|rebalance)\b/.test(words.join(' '))
}

const claimsPerformance = /\b(?:profitab\w*|guarantee\w*|win[- ]?rate|outperform\w*|high[- ]probability|expectancy|alpha|proven|returns?)\b/i
/** A model's prose may explain mechanics, but it has no measured results to cite. */
const withoutClaims = (text = '') => text.split(/(?<=[.!?])\s+/).filter(sentence => !claimsPerformance.test(sentence)).join(' ').trim()

async function success(strategy: StrategyDSL, start: number, options: {
  isAi: boolean; modelUsed: string; assumptions: string[]; reasoning?: string; riskAssessment?: string;
  learningFeedback?: BuilderLesson[]; learningApplied?: boolean; changes?: string[];
}) {
  const verificationNote = await checkObservedEntrySignals(strategy)
  const demoCheck = paperStrategyError(strategy)
  const risk = strategy.riskParameters
  const exitCount = strategy.exitConditions?.length ?? 0
  const limits = [
    risk.stopLossPercentage && `${risk.stopLossPercentage}% stop loss`,
    risk.stopLossAtrMultiple && `${risk.stopLossAtrMultiple} ATR stop loss`,
    risk.takeProfitAtrMultiple && `${risk.takeProfitAtrMultiple} ATR take profit`,
    risk.takeProfitRMultiple && `a target of ${risk.takeProfitRMultiple} times the stop distance`,
    risk.trailingStopAtrMultiple && `${risk.trailingStopAtrMultiple} ATR trailing stop`,
    !risk.takeProfitLadder?.length && risk.takeProfitPercentage && `${risk.takeProfitPercentage}% take profit`,
    risk.trailingStopPercentage && `${risk.trailingStopPercentage}% trailing stop`,
    risk.takeProfitLadder?.length && `${risk.takeProfitLadder.length} take-profit tiers`,
  ].filter(Boolean)
  const hasStop = risk.stopLossPercentage || risk.stopLossAtrMultiple || risk.trailingStopPercentage || risk.trailingStopAtrMultiple
  return NextResponse.json({
    ...options,
    status: 'SUCCESS',
    strategy,
    latencyMs: Date.now() - start,
    verificationNote,
    reasoning: [
      options.changes?.length ? `Changed: ${options.changes.join(', ')}. Everything else stays the same.` : undefined,
      describeStrategy(strategy),
      withoutClaims(options.reasoning),
      `Signals use closed ${strategy.timeframe} candles and each indicator uses its specified timeframe.`,
      verificationNote,
      options.learningApplied ? 'The builder used feedback from earlier builds to guide this draft.' : undefined,
      options.assumptions.length ? `Assumptions used — ${options.assumptions.join(', ')}.` : undefined,
    ].filter(Boolean).join('\n\n'),
    riskAssessment: [withoutClaims(options.riskAssessment), hasStop ? undefined : 'No stop loss is set, so a losing position stays open until an exit rule matches.', `${exitCount} signal exit${exitCount === 1 ? '' : 's'}${limits.length ? ` with ${limits.join(', ')}` : ''}.`, demoCheck].filter(Boolean).join(' '),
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
  const normalized = normalizeRequest(text)
  const question = isQuestion(text)
  const pending = body.pendingStrategy
  const pendingDraft = collapseWhitespace(string(pending?.draft))
  const missing = pending?.missing
  const continued = !question && !isBuildRequest(text) && pendingDraft.length > 0 && pendingDraft.length <= 6_000 &&
    (missing === 'market' || missing === 'side' || missing === 'entry' || missing === 'confirm')
    ? addStrategyDetail(pendingDraft, text, missing) : undefined
  const requested = !question && isBuildRequest(text)
  const command = isStrategyEdit(normalized)
  // With a strategy open, "3x leverage" or "exit when RSI is above 80" adjusts it even without a verb.
  const partial = !requested || describesOnlyExits(normalized) || (!getMarkets(normalized).length && !/\b(?:buy|long|short|enter|entry|strategy|bot)\b/.test(normalized))
  const bareEdit = !question && !continued && !command && partial && currentStrategy ? editStrategy(text, normalized, currentStrategy) : undefined
  const editing = !question && !continued && !!currentStrategy && (command || (!!bareEdit && 'strategy' in bareEdit))
  if (!question && !currentStrategy && !continued && !requested && command && !isAnaphoricBuildRequest(text) && !unsupportedRequest(text) && !/^(?:i\b.*)?(?:trade|go|run|use)\b/.test(normalized)) {
    return ask('There is no strategy open to change yet. Describe one first, such as “buy BTC on 1h when RSI drops below 30”.')
  }
  const anaphoric = !question && !continued && !editing && isAnaphoricBuildRequest(text)
  const earlier = anaphoric ? [...chatHistory].reverse().find(message => message.role === 'user' && message.content !== text && isBuildRequest(message.content))?.content : undefined
  const building = !question && (requested || !!unsupportedRequest(text) || editing || !!continued || isExplicitStrategyIntent(text, chatHistory))
  const draft = continued ?? (earlier ? collapseWhitespace(earlier) : text)
  const local = !building ? undefined : bareEdit && 'strategy' in bareEdit ? bareEdit
    : compilePlainEnglish(draft, editing ? currentStrategy : undefined)

  if (local && 'strategy' in local) {
    const { strategy, assumptions, changes } = local
    const error = auditCompiledStrategy(strategy) ?? deadRule(strategy) ?? instantExit(strategy)
    if (error) return ask(error)
    return success(strategy, start, {
      assumptions, changes,
      isAi: false,
      modelUsed: 'Plain English compiler',
    })
  }

  const unsupported = building ? unsupportedRequest(draft) : undefined
  if (unsupported) return ask(unsupported.message, editing ? undefined : unsupported.alternative, editing ? undefined : 'confirm')

  const learned = readBuilderLearning(body.builderLearning)
  const designed = building && !editing && !(anaphoric && !earlier) ? designStrategy(draft) : undefined
  const offer = local && 'alternative' in local && local.alternative ? local : designed && 'clarification' in designed ? designed : undefined
  if (offer) return ask(offer.clarification, editing ? undefined : offer.alternative, offer.alternative && !editing ? 'confirm' : undefined)
  const design = designed && 'strategy' in designed ? designed : undefined
  if (design?.exact && !auditCompiledStrategy(design.strategy) && !designRequirementError(draft, design.strategy)) {
    return success(design.strategy, start, {
      isAi: false, modelUsed: 'AlgoRush strategy library', assumptions: design.assumptions, reasoning: design.idea,
    })
  }

  if (local && !design && !local.tryProvider) return ask(local.clarification, draft, local.missing)

  const key = string(body.apiKey)
  const ownClaudeKey = string(req.headers.get('x-claude-api-key')) || string(body.claudeApiKey) ||
    (key.startsWith('sk-ant-') ? key : '')
  const ownGroqKey = string(req.headers.get('x-groq-api-key')) || string(body.groqApiKey) ||
    (key.startsWith('gsk_') ? key : '')
  const ownGeminiKey = string(req.headers.get('x-gemini-api-key')) ||
    (!key.startsWith('sk-ant-') && !key.startsWith('gsk_') ? key : '')
  // The platform's keys cost money, so they serve only the app itself and only within a quota.
  const suppliedKey = !!(ownClaudeKey || ownGroqKey || ownGeminiKey)
  let overQuota: Response | undefined
  if (!suppliedKey) {
    if (!isSameOriginRequest(req)) return NextResponse.json({ error: 'Supply your own AI provider key to use this endpoint directly.' }, { status: 401 })
    overQuota = await consumeAiQuota(req)
    // A strategy request can still be served by the library or a precise question without any provider.
    if (overQuota && !building) return overQuota
  }
  const platform: Partial<NodeJS.ProcessEnv> = suppliedKey || overQuota ? {} : process.env
  const claudeKey = ownClaudeKey || platform.ANTHROPIC_API_KEY || platform.CLAUDE_API_KEY
  const groqKey = ownGroqKey || platform.GROQ_API_KEY
  const geminiKey = ownGeminiKey || platform.GEMINI_API_KEY || platform.GOOGLE_API_KEY

  const mode: ParserMode = building ? 'build' : 'conversation'
  const constraints = !editing && local && 'constraints' in local ? local.constraints : undefined
  const side = constraints?.action?.type ?? design?.strategy.action.type
  const learning = building ? builderLearningHints(learned, {
    symbol: constraints?.instruments?.[0]?.symbol ?? design?.strategy.instruments[0].symbol,
    timeframe: constraints?.timeframe ?? design?.strategy.timeframe,
    side: side === 'BUY' || side === 'SELL' ? side : undefined,
  }) : undefined
  const learningFeedback = new Set<BuilderLesson>()
  const options = (signal: AbortSignal, feedback?: string) => ({
    text: [draft, learning?.hint, feedback ? `Compiler feedback on the first draft: ${feedback} Return a revised draft that preserves every requested rule.` : undefined].filter(Boolean).join('\n\n'),
    chatHistory: !building || anaphoric ? chatHistory : [], mode, signal,
    currentStrategy: editing ? currentStrategy : undefined, referenceStrategy: design?.strategy,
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

  /** What a provider draft got wrong, in words that can guide its one repair. */
  function draftError(strategy: StrategyDSL): { error: string; requirement: boolean } | undefined {
    const requirement = editing && currentStrategy ? unrequestedChange(draft, currentStrategy, strategy)
      : anaphoric && !earlier ? undefined
        : lostRequirement(draft, strategy) ?? designRequirementError(draft, strategy) ?? (preservesStrategyConstraints(strategy, constraints)
          ? undefined : 'Preserve the explicitly specified market, timeframe, sizing and risk settings.')
    if (requirement) return { error: requirement, requirement: true }
    const { stopLossPercentage, stopLossAtrMultiple, trailingStopPercentage, trailingStopAtrMultiple } = strategy.riskParameters
    if (design && !stopLossPercentage && !stopLossAtrMultiple && !trailingStopPercentage && !trailingStopAtrMultiple &&
        !strategy.exitConditions?.length) return { error: 'Add a stop loss and an exit to the design.', requirement: false }
    const error = auditCompiledStrategy(strategy) ?? deadRule(strategy) ?? instantExit(strategy)
    return error ? { error, requirement: false } : undefined
  }

  type ProviderDraft = Awaited<ReturnType<(typeof providers)[number]['parse']>>
  /** A sound draft that misses a detail. It is used, with that detail named, when its repair fails. */
  let acceptable: { strategy: StrategyDSL; result: ProviderDraft } | undefined
  const removesRules = /\b(?:remove|delete|drop|without|instead|replace|disable|get rid of)\b/i.test(draft)
  function accept(strategy: StrategyDSL, result: ProviderDraft) {
    const assumptions = result.assumptions?.length ? result.assumptions : design ? describeDesignChoices(strategy) : []
    const unused = editing && !removesRules ? unusedDetails(draft, strategy) : []
    return success(strategy, start, {
      isAi: true, modelUsed: result.modelUsed, reasoning: result.reasoning,
      riskAssessment: result.riskAssessment,
      assumptions: editing || (anaphoric && !earlier)
        ? [...assumptions, ...(unused.length ? [missingDetails(unused)] : [])] : undisclosedChoices(normalizeRequest(draft), strategy, assumptions),
      learningApplied: Boolean(learning?.hint), learningFeedback: [...learningFeedback],
    })
  }

  for (const provider of providers.filter(candidate => candidate.key)) {
    if (deadline.aborted) break
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(building ? 15_000 : 5_000)])
    let feedback: string | undefined
    while (!signal.aborted) {
      try {
        const result = await provider.parse(signal, feedback)
        if (!building && result.status === 'CONVERSATIONAL') return NextResponse.json({ ...result, isAi: true })
        if (building && result.status === 'SUCCESS' && result.strategy) {
          const past = alignPastPeriod(draft, result.strategy)
          const opened = alignPeriodOpen(draft, past.strategy)
          if (past.note) result.assumptions = [...(result.assumptions ?? []), past.note]
          const aligned = editing ? opened.strategy : alignRiskSizing(draft, opened.strategy)
          if (opened.note) result.assumptions = [...(result.assumptions ?? []), opened.note]
          const strategy = { ...aligned, webhooks: editing ? currentStrategy?.webhooks : undefined, ...(editing ? { id: currentStrategy?.id } : {}) }
          const problem = draftError(strategy)
          if (!problem) {
            // A stated detail that is still missing after a repair is disclosed. Before that it is worth one retry.
            const unused = !canRetryDraft || (editing && removesRules) ? [] : unusedDetails(draft, strategy)
            if (unused.length) {
              canRetryDraft = false
              acceptable = { strategy, result }
              feedback = `The request states ${unused.join(', ')}, which no rule in the draft represents. Add the missing rule. A bounce or rejection needs the candle's low or high to reach the line and the close to end on the other side.`
              continue
            }
            return accept(strategy, result)
          }
          learningFeedback.add(problem.requirement ? 'EXPLICIT_REQUIREMENT' : lessonForDraft(problem.error))
          if (!problem.requirement) providerClarification ??= problem.error
          if (canRetryDraft) {
            feedback = problem.error
            canRetryDraft = false
            continue
          }
        }
        if (building && result.status === 'NEEDS_CLARIFICATION') {
          providerClarification ??= result.clarificationMessage
          // Loose wording has a usual meaning worth disclosing, so a question gets one push before the user sees it.
          if (canRetryDraft && !editing) {
            feedback = 'Choose the usual technical meaning yourself and list it in assumptions. Ask only if no candle rule can express the request.'
            canRetryDraft = false
            continue
          }
        }
        break
      } catch (error) {
        // Provider availability must never substitute invented rules for a strategy.
        if (building && error instanceof ProviderDraftError && canRetryDraft) {
          learningFeedback.add('INVALID_RULE')
          feedback = error.message
          canRetryDraft = false
          continue
        }
        break
      }
    }
  }

  if (acceptable) return accept(acceptable.strategy, acceptable.result)
  const fallback = design ? designFallback(draft, { breakoutPeriod: learning?.breakoutPeriod }) : undefined
  const template = fallback ?? (design && !unreadRules(design.unmatched) ? design : undefined)
  if (template && preservesStrategyConstraints(template.strategy, constraints) && !auditCompiledStrategy(template.strategy) &&
      !designRequirementError(draft, template.strategy)) {
    const unread = !fallback && design?.unmatched.length ? [`“${design.unmatched.join(', ')}” did not change any rule`] : []
    return success(template.strategy, start, {
      isAi: false, modelUsed: 'Local strategy template', assumptions: [...template.assumptions, ...unread], reasoning: fallback ? undefined : design?.idea,
      learningApplied: !!fallback && learning?.breakoutPeriod !== undefined, learningFeedback: [...learningFeedback],
    })
  }
  if (providerClarification) return ask(providerClarification, undefined, undefined, [...learningFeedback])
  const unavailable = overQuota ? ' The AI reader is not available right now, so exact wording is needed.' : ''
  if (design?.unmatched.length) {
    return ask(`How should “${design.unmatched.join(', ').slice(0, 100)}” work as a candle rule? Give an indicator or price, a comparison and its threshold.${unavailable}`, undefined, undefined, [...learningFeedback])
  }
  if (local) return ask(`${local.clarification}${unavailable}`, editing ? undefined : draft, local.missing, [...learningFeedback])
  if (overQuota) return overQuota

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
