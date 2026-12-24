import { StrategyDSL } from '../types/strategy';
import { isExplicitStrategyIntent, processAndVerifyGeminiResponse } from './gemini';
import { CONVERSATION_RULES, STRATEGY_FIDELITY_RULES, providerUserPrompt, type ParserMode } from './strategyInstructions';
import { ProviderDraftError } from './salvage';

export class ClaudeLimitReachedError extends Error {
  public statusCode: number;
  public isCreditExhausted: boolean;

  constructor(message: string, statusCode: number = 429, isCreditExhausted: boolean = false) {
    super(message);
    this.name = 'ClaudeLimitReachedError';
    this.statusCode = statusCode;
    this.isCreditExhausted = isCreditExhausted;
  }
}

export interface ClaudeParseOptions {
  text: string;
  mode?: ParserMode;
  signal?: AbortSignal;
  model?: string;
  apiKey?: string;
  currentStrategy?: StrategyDSL | null;
  referenceStrategy?: StrategyDSL | null;
  chatHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface ClaudeParseResponse {
  status: 'SUCCESS' | 'NEEDS_CLARIFICATION' | 'CONVERSATIONAL';
  strategy?: StrategyDSL;
  reasoning?: string;
  riskAssessment?: string;
  suggestedTweaks?: string[];
  assumptions?: string[];
  clarificationMessage?: string;
  conversationalResponse?: string;
  verificationAudit?: any;
  modelUsed: string;
  latencyMs: number;
  failoverNotice?: string;
}

export function resolveClaudeModel(modelName?: string): string {
  const model = modelName?.trim().toLowerCase();
  if (model?.includes('haiku')) return 'claude-haiku-4-5-20251001';
  if (model === 'claude-sonnet-5' || model === 'claude-sonnet-4-6') return model;
  return 'claude-sonnet-4-6';
}

/**
 * Parses a trading strategy or quant dialogue using Anthropic Claude API.
 * Detects rate limits (429, credit exhausted, overloaded) and throws ClaudeLimitReachedError
 * so callers can automatically failover to Groq LPUs™.
 */
export async function parseStrategyWithClaude(options: ClaudeParseOptions): Promise<ClaudeParseResponse> {
  const { text, model, apiKey, chatHistory, currentStrategy, mode } = options;

  const effectiveKey = apiKey?.trim() || 
    process.env.ANTHROPIC_API_KEY?.trim() || 
    process.env.CLAUDE_API_KEY?.trim();

  if (!effectiveKey) {
    throw new ClaudeLimitReachedError('ANTHROPIC_API_KEY_MISSING: No Anthropic Claude API key provided.', 401, true);
  }

  const cleanText = text.trim();
  const isExplicitStrategy = mode ? mode === 'build' : isExplicitStrategyIntent(cleanText, chatHistory);
  const resolvedModel = resolveClaudeModel(model);
  const startTime = Date.now();

  const userPromptWithContext = providerUserPrompt(cleanText, isExplicitStrategy, currentStrategy, options.referenceStrategy);

  // Build Anthropic messages array (must alternate user and assistant)
  const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  if (chatHistory && chatHistory.length > 0) {
    const recent = chatHistory.slice(-10);
    let lastRole: string | null = null;

    for (const msg of recent) {
      if (!msg.content || msg.content.trim().startsWith('👋 Welcome')) continue;
      const role = msg.role === 'assistant' ? 'assistant' : 'user';
      
      // Anthropic requires strictly alternating user/assistant turns
      if (role === lastRole) {
        // Append to previous turn
        messages[messages.length - 1].content += `\n\n${msg.content.slice(0, 4_000)}`;
      } else {
        messages.push({
          role,
          content: msg.content.slice(0, 4_000)
        });
        lastRole = role;
      }
    }
  }

  // Ensure last message is from user
  if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
    messages.push({ role: 'user', content: userPromptWithContext });
  } else {
    messages[messages.length - 1].content += `\n\n${userPromptWithContext}`;
  }

  // Candidate models fallback chain inside Anthropic
  const candidateModels = Array.from(new Set([
    resolvedModel,
    'claude-sonnet-4-6',
    'claude-haiku-4-5-20251001'
  ]));

  let lastError: Error | null = null;

  for (const candidate of candidateModels) {
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: options.signal,
        headers: {
          'x-api-key': effectiveKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          model: candidate,
          max_tokens: isExplicitStrategy ? 6500 : 1000,
          temperature: isExplicitStrategy ? 0.1 : 0.4,
          system: isExplicitStrategy ? STRATEGY_FIDELITY_RULES : CONVERSATION_RULES,
          messages
        })
      });

      if (!response.ok) {
        const errText = await response.text();
        let parsedErrMsg = errText;
        try {
          const errObj = JSON.parse(errText);
          parsedErrMsg = errObj?.error?.message || errText;
        } catch {}

        // Check if error is due to credit balance, rate limit (429), or overloaded (529)
        const isQuotaOrCredit = 
          response.status === 429 || 
          response.status === 529 ||
          parsedErrMsg.toLowerCase().includes('credit balance is too low') ||
          parsedErrMsg.toLowerCase().includes('rate limit') ||
          parsedErrMsg.toLowerCase().includes('quota') ||
          parsedErrMsg.toLowerCase().includes('overloaded');

        if (isQuotaOrCredit) {
          throw new ClaudeLimitReachedError(
            `Claude API Limit / Quota Reached (${response.status}): ${parsedErrMsg}`,
            response.status,
            parsedErrMsg.toLowerCase().includes('credit balance is too low')
          );
        }

        throw new Error(`Claude API error (${response.status}): ${parsedErrMsg}`);
      }

      const data = await response.json();
      const contentBlock = data?.content?.[0];
      const rawText = contentBlock?.type === 'text' ? contentBlock.text : '';

      if (!rawText) {
        throw new Error('Claude returned empty content block.');
      }

      // Extract JSON from response
      let parsedJson: any = null;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        const jsonMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
        if (jsonMatch) {
          parsedJson = JSON.parse(jsonMatch[1]);
        } else {
          const firstBrace = rawText.indexOf('{');
          const lastBrace = rawText.lastIndexOf('}');
          if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
            parsedJson = JSON.parse(rawText.substring(firstBrace, lastBrace + 1));
          }
        }
      }

      if (!parsedJson) {
        throw new Error('Failed to parse valid JSON from Claude output.');
      }

      const latencyMs = Date.now() - startTime;

      return processAndVerifyGeminiResponse(parsedJson, isExplicitStrategy, candidate, latencyMs);

    } catch (err: any) {
      options.signal?.throwIfAborted();
      if (err instanceof ClaudeLimitReachedError || err instanceof ProviderDraftError) {
        // Limits fail over to the next provider, and an invalid draft goes back for one repair
        throw err;
      }
      lastError = err;
    }
  }

  throw lastError || new Error('All Anthropic Claude model attempts failed.');
}

/**
 * Test Anthropic Claude API Key connectivity and status
 */
export async function testClaudeApiKey(
  apiKey: string,
  model: string = 'claude-sonnet-4-6'
): Promise<{
  valid: boolean;
  limitReached?: boolean;
  modelVerified?: string;
  latencyMs?: number;
  message?: string;
  error?: string;
}> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return { valid: false, error: 'Anthropic Claude API key is required' };
  }

  const resolved = resolveClaudeModel(model);
  const startTime = Date.now();

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': cleanKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: resolved,
        max_tokens: 20,
        messages: [{ role: 'user', content: 'Say OK' }]
      })
    });

    const latencyMs = Date.now() - startTime;

    if (res.ok) {
      return {
        valid: true,
        limitReached: false,
        modelVerified: model.includes('3-7') ? 'Claude 3.7 Sonnet' : 'Claude 3.5 Sonnet',
        latencyMs,
        message: 'Anthropic Claude API is fully operational.'
      };
    }

    const bodyText = await res.text();
    let errorMsg = bodyText;
    let errType = '';
    try {
      const errJson = JSON.parse(bodyText);
      errorMsg = errJson?.error?.message || bodyText;
      errType = errJson?.error?.type || '';
    } catch {}

    // Check if key is authenticated but has hit credit/rate limits
    const isCreditExhausted = errorMsg.toLowerCase().includes('credit balance is too low');
    const isRateLimited = res.status === 429 || errorMsg.toLowerCase().includes('rate limit');
    const isOverloaded = res.status === 529 || errorMsg.toLowerCase().includes('overloaded');

    if (isCreditExhausted || isRateLimited || isOverloaded) {
      return {
        valid: true,
        limitReached: true,
        modelVerified: model.includes('3-7') ? 'Claude 3.7 Sonnet' : 'Claude 3.5 Sonnet',
        latencyMs,
        message: isCreditExhausted
          ? 'Claude key authenticated! Credit balance reached — Auto-Groq LPUs™ will handle all requests with zero downtime.'
          : 'Claude key authenticated! Rate limit reached — Auto-Groq LPUs™ will handle failover.'
      };
    }

    if (res.status === 401 || errType === 'authentication_error') {
      return {
        valid: false,
        error: 'Invalid Anthropic API Key. Please verify your sk-ant-api03 key.'
      };
    }

    return {
      valid: false,
      error: `Claude API error (${res.status}): ${errorMsg}`
    };
  } catch (err: any) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Network error testing Anthropic Claude API'
    };
  }
}
