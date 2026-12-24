import { StrategyDSL } from '../types/strategy';
import { 
  isExplicitStrategyIntent, 
  processAndVerifyGeminiResponse
} from './gemini';
import { ProviderDraftError } from './salvage';
import { CONVERSATION_RULES, STRATEGY_FIDELITY_RULES, providerUserPrompt, type ParserMode } from './strategyInstructions';

export interface GroqChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface GroqParseOptions {
  text: string;
  mode?: ParserMode;
  signal?: AbortSignal;
  model?: string;
  apiKey?: string;
  currentStrategy?: StrategyDSL | null;
  /** A library design close to the request, sent as a worked example. */
  referenceStrategy?: StrategyDSL | null;
  chatHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface GroqParseResponse {
  status: 'SUCCESS' | 'NEEDS_CLARIFICATION' | 'CONVERSATIONAL';
  strategy?: StrategyDSL;
  reasoning?: string;
  riskAssessment?: string;
  suggestedTweaks?: string[];
  assumptions?: string[];
  clarificationMessage?: string;
  conversationalResponse?: string;
  modelUsed: string;
  latencyMs: number;
}

/**
 * Resolves model name aliases to active Groq frontier model identifiers.
 * Connects directly to real ultra-fast Groq LPU models:
 * - openai/gpt-oss-120b (120B reasoning model)
 * - qwen/qwen3.8-27b (high-speed frontier reasoning model)
 */
export function resolveGroqModel(modelName?: string): string {
  if (!modelName) return 'openai/gpt-oss-120b';
  const m = modelName.trim().toLowerCase();
  if (m === 'groq-gpt-120b' || m.includes('120b') || m.includes('gpt-oss-120b')) {
    return 'openai/gpt-oss-120b';
  }
  if (m === 'groq-qwen-27b' || m.includes('qwen') || m.includes('27b')) {
    return 'qwen/qwen3.8-27b';
  }
  if (m.includes('20b')) {
    return 'openai/gpt-oss-20b';
  }
  return 'openai/gpt-oss-120b';
}

// Every model has its own 8,000 tokens-per-minute allowance, and Groq counts the reserved completion against it.
const TOKENS_PER_MINUTE = 8_000;
// Half an allowance per call leaves room for one repair of the draft in the same minute.
const TOKENS_PER_CALL = 4_000;
const REQUESTS_PER_PARSE = 2;
const estimateTokens = (text: string) => Math.ceil(text.length / 3.6);

/** When each model can take another call, by key, so a spent model is skipped instead of asked again. */
const restingUntil = new Map<string, number>();
const restKey = (model: string, apiKey: string) => `${model}:${apiKey.slice(-8)}`;

function rest(model: string, apiKey: string, seconds: number) {
  const now = Date.now();
  for (const [key, until] of restingUntil) if (until <= now) restingUntil.delete(key);
  restingUntil.set(restKey(model, apiKey), now + Math.min(seconds, 3_600) * 1_000);
}

function retryDelaySeconds(headers: Headers, message: string): number {
  const header = Number(headers.get('retry-after'));
  if (header > 0) return header;
  const wait = message.match(/try again in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)(ms|s))?/i);
  if (!wait) return 60;
  const seconds = Number(wait[3] ?? 0) / (wait[4]?.toLowerCase() === 'ms' ? 1_000 : 1);
  return Number(wait[1] ?? 0) * 3_600 + Number(wait[2] ?? 0) * 60 + seconds || 60;
}

/** Keeps the newest messages that fit, because a long chat alone can exceed the token allowance. */
function recentHistory(history: GroqParseOptions['chatHistory'], characters: number): GroqChatMessage[] {
  const kept: GroqChatMessage[] = [];
  for (const { role, content } of [...(history ?? [])].reverse()) {
    if (!content || content.trim().startsWith('👋 Welcome')) continue;
    const text = content.slice(0, 1_200);
    if (text.length > characters || kept.length === 6) break;
    characters -= text.length;
    kept.unshift({ role: role === 'assistant' ? 'assistant' : 'user', content: text });
  }
  return kept;
}

function parseJsonObject(content: string) {
  try {
    return JSON.parse(content);
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) throw new ProviderDraftError('Return one complete JSON object.');
    try {
      return JSON.parse(match[0]);
    } catch {
      throw new ProviderDraftError('Return one complete JSON object.');
    }
  }
}

/**
 * Compiles a strategy or answers a question with Groq. Tries at most two models, so a spent
 * allowance fails fast and leaves time for the local strategy library.
 */
export async function parseStrategyWithGroq(options: GroqParseOptions): Promise<GroqParseResponse> {
  const { text, model, apiKey, chatHistory, currentStrategy, referenceStrategy, mode } = options;
  const effectiveKey = apiKey?.trim() || process.env.GROQ_API_KEY?.trim();
  if (!effectiveKey) {
    throw new Error('GROQ_API_KEY_MISSING: No Groq API key provided in environment or request.');
  }

  const cleanText = text.trim();
  const building = mode ? mode === 'build' : isExplicitStrategyIntent(cleanText, chatHistory);
  const startTime = Date.now();
  const messages: GroqChatMessage[] = [
    { role: 'system', content: building ? STRATEGY_FIDELITY_RULES : CONVERSATION_RULES },
    ...recentHistory(chatHistory, building ? 1_600 : 5_000),
    { role: 'user', content: providerUserPrompt(cleanText, building, currentStrategy, referenceStrategy) },
  ];
  const promptTokens = estimateTokens(messages.map(message => message.content).join('\n'));
  // A long request may use the whole minute, but the reserve never exceeds what the allowance accepts.
  const completionTokens = building
    ? Math.min(TOKENS_PER_MINUTE - promptTokens - 200, Math.max(1_900, TOKENS_PER_CALL - promptTokens))
    : Math.min(1_500, TOKENS_PER_MINUTE - promptTokens - 200);
  if (completionTokens < 900) throw new Error('The request is too long for the Groq token allowance.');

  const candidates = Array.from(new Set([resolveGroqModel(model), 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b']))
    .filter(candidate => (restingUntil.get(restKey(candidate, effectiveKey)) ?? 0) <= Date.now())
    .slice(0, REQUESTS_PER_PARSE);
  let lastError: Error = new Error('Every Groq model is waiting for its rate limit to reset.');

  for (const candidate of candidates) {
    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        signal: options.signal,
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${effectiveKey}` },
        body: JSON.stringify({
          model: candidate,
          // The JSON schema alone costs about 5,000 tokens, so the prompt describes the format and validation is local.
          response_format: { type: 'json_object' },
          messages,
          temperature: building ? 0.1 : 0.4,
          max_completion_tokens: completionTokens,
          ...(candidate.includes('gpt-oss') ? { reasoning_effort: 'low' } : candidate.includes('qwen') ? { reasoning_effort: 'none' } : {}),
        }),
      });

      if (!response.ok) {
        const body = await response.text();
        let message = body;
        let generated: unknown;
        try {
          const { error } = JSON.parse(body);
          message = error?.message || body;
          generated = error?.failed_generation;
        } catch {}
        if (response.status === 429) rest(candidate, effectiveKey, retryDelaySeconds(response.headers, message));
        lastError = new Error(`Groq API error (${response.status}): ${message.slice(0, 300)}`);
        if (response.status === 401 || response.status === 403) break;
        if (response.status === 400 && typeof generated === 'string' && generated.includes('{')) {
          return processAndVerifyGeminiResponse(parseJsonObject(generated), building, candidate, Date.now() - startTime);
        }
        continue;
      }

      // Skip a model on the next call when what remains of its minute cannot hold one.
      const remaining = Number(response.headers.get('x-ratelimit-remaining-tokens') ?? NaN);
      if (remaining < promptTokens + completionTokens) {
        const reset = response.headers.get('x-ratelimit-reset-tokens')?.match(/^(?:(\d+)m(?!s))?([\d.]+)(ms|s)?$/);
        const full = Number(reset?.[1] ?? 0) * 60 + Number(reset?.[2] ?? 30) / (reset?.[3] === 'ms' ? 1_000 : 1);
        const needed = (promptTokens + completionTokens - remaining) / Math.max(1, TOKENS_PER_MINUTE - remaining);
        rest(candidate, effectiveKey, Math.max(1, full * Math.min(1, needed)));
      }
      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content;
      if (!content) throw new Error('Groq returned empty response content.');
      return processAndVerifyGeminiResponse(parseJsonObject(content), building, candidate, Date.now() - startTime);
    } catch (err) {
      options.signal?.throwIfAborted();
      if (err instanceof ProviderDraftError) throw err;
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError;
}

/**
 * Fast ping test for Groq API key authentication and latency measurement.
 */
export async function testGroqApiKey(
  apiKey: string, 
  model: string = 'openai/gpt-oss-120b'
): Promise<{ valid: boolean; modelVerified?: string; latencyMs?: number; error?: string }> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return { valid: false, error: 'API key is required' };
  }

  const resolved = resolveGroqModel(model);
  const candidates = [resolved, 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b'];
  const uniqueCandidates = Array.from(new Set(candidates));

  const startTime = Date.now();
  let lastError = '';

  for (const m of uniqueCandidates) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${cleanKey}`
        },
        body: JSON.stringify({
          model: m,
          messages: [{ role: 'user', content: 'Respond with valid JSON: {"status":"OK"}' }],
          response_format: { type: 'json_object' },
          max_completion_tokens: 32
        })
      });

      const latencyMs = Date.now() - startTime;

      if (res.ok) {
        return { 
          valid: true, 
          modelVerified: m === 'openai/gpt-oss-120b' ? 'Groq GPT-OSS 120B' : 'Groq Qwen 27B',
          latencyMs 
        };
      }

      const body = await res.text();
      let msg = body;
      try {
        const json = JSON.parse(body);
        msg = json?.error?.message || body;
      } catch {}

      lastError = msg;
      if (res.status === 401 || res.status === 403) {
        return { valid: false, error: msg };
      }
    } catch (err: any) {
      lastError = err instanceof Error ? err.message : 'Connection failed';
    }
  }

  return { valid: false, error: lastError || 'Failed to authenticate with Groq API' };
}
