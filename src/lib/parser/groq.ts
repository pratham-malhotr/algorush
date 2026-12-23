import { StrategyDSL } from '../types/strategy';
import { 
  isExplicitStrategyIntent, 
  processAndVerifyGeminiResponse
} from './gemini';
import { CONVERSATION_RULES, STRATEGY_FIDELITY_RULES, providerUserPrompt, strategyResponseSchema, type ParserMode } from './strategyInstructions';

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
  verificationAudit?: any;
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

/**
 * Executes strategy parsing and quant conversational reasoning using Groq LPUs.
 */
export async function parseStrategyWithGroq(options: GroqParseOptions): Promise<GroqParseResponse> {
  const { text, model, apiKey, chatHistory, currentStrategy, mode } = options;

  const effectiveKey = apiKey?.trim() || process.env.GROQ_API_KEY?.trim();
  if (!effectiveKey) {
    throw new Error('GROQ_API_KEY_MISSING: No Groq API key provided in environment or request.');
  }

  const cleanText = text.trim();
  const isExplicitStrategy = mode ? mode === 'build' : isExplicitStrategyIntent(cleanText, chatHistory);

  const resolvedModel = resolveGroqModel(model);
  const startTime = Date.now();

  const userPromptWithContext = providerUserPrompt(cleanText, isExplicitStrategy, currentStrategy);

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: isExplicitStrategy ? STRATEGY_FIDELITY_RULES : CONVERSATION_RULES }
  ];

  // Append recent chat history (retain up to 10 messages so multi-turn parameter specification is fully preserved)
  if (chatHistory && chatHistory.length > 0) {
    const recent = chatHistory.slice(-10);
    for (const msg of recent) {
      if (!msg.content || msg.content.trim().startsWith('👋 Welcome')) continue;
      messages.push({
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: msg.content.slice(0, 4_000) // Generous character limit to preserve multi-parameter messages
      });
    }
  }

  messages.push({ role: 'user', content: userPromptWithContext });

  // Prioritize real Groq models with multi-model fallback chain:
  const candidateModels = Array.from(new Set([
    resolvedModel,
    'openai/gpt-oss-120b',
    'qwen/qwen3.8-27b',
    'openai/gpt-oss-20b'
  ]));

  let lastError: Error | null = null;

  for (const candidate of candidateModels) {
    let attempts = 0;
    const maxAttempts = 2; // Allow 1 retry if rate limit wait is brief

    while (attempts < maxAttempts) {
      attempts++;
      try {
        const requestBody: any = {
          model: candidate,
          response_format: isExplicitStrategy
            ? { type: 'json_schema', json_schema: { name: 'strategy_response', schema: strategyResponseSchema, strict: false } }
            : { type: 'json_object' },
          messages,
          temperature: isExplicitStrategy ? 0.1 : 0.4,
          max_completion_tokens: isExplicitStrategy ? 7500 : 1500
        };

        if (candidate.includes('120b') || candidate.includes('gpt-oss')) {
          requestBody.reasoning_effort = 'low';
        }

        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          signal: options.signal,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${effectiveKey}`
          },
          body: JSON.stringify(requestBody)
        });

        if (!response.ok) {
          const errText = await response.text();
          let parsedErrMsg = errText;
          try {
            const errObj = JSON.parse(errText);
            parsedErrMsg = errObj?.error?.message || errText;
          } catch {}

          // Handle 429 rate limit backoff if brief wait requested
          if (response.status === 429 && attempts < maxAttempts) {
            let waitSeconds = 2.0;
            const msMatch = parsedErrMsg.match(/try again in ([\d\.]+)ms/i);
            const secMatch = parsedErrMsg.match(/try again in ([\d\.]+)s/i);
            if (msMatch) {
              waitSeconds = parseFloat(msMatch[1]) / 1000;
            } else if (secMatch) {
              waitSeconds = parseFloat(secMatch[1]);
            }

            if (waitSeconds <= 1.5) {
              const waitMs = Math.ceil(waitSeconds * 1000) + 300;
              await new Promise(res => setTimeout(res, waitMs));
              continue; // Retry once
            }
          }

          throw new Error(`Groq API error (${response.status}): ${parsedErrMsg}`);
        }

        const data = await response.json();
        const choice = data?.choices?.[0];
        const content = choice?.message?.content;

      if (!content) {
        throw new Error('Groq returned empty response content.');
      }

      let parsed: any;
      try {
        parsed = JSON.parse(content);
      } catch (jsonErr) {
        const match = content.match(/\{[\s\S]*\}/);
        if (match) {
          parsed = JSON.parse(match[0]);
        } else {
          throw jsonErr;
        }
      }

      const latencyMs = Date.now() - startTime;

      // Run verification & quality audit
      return processAndVerifyGeminiResponse(parsed, isExplicitStrategy, candidate, latencyMs);
    } catch (err: any) {
      options.signal?.throwIfAborted();
      lastError = err;
      break; // Move to next candidate model
    }
  }
}

  throw lastError || new Error('Groq API call failed across all candidate models.');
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
