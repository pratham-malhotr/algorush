import { z } from 'zod'
import { testClaudeApiKey } from '@/lib/parser/claude'
import { readJson } from '@/lib/server/body'
import { limited, limits } from '@/lib/server/rateLimit'

const input = z.object({ apiKey: z.string().trim().min(1).max(300), model: z.string().max(100).default('claude-3-7-sonnet') })

/** Checks a key the caller supplies. The server's own key is never used here. */
export async function POST(request: Request) {
  const denied = await limited(request, limits.credentials)
  if (denied) return denied
  const parsed = input.safeParse(await readJson(request))
  if (!parsed.success) return Response.json({ valid: false, error: 'Claude API key is required' }, { status: 400 })
  try {
    return Response.json(await testClaudeApiKey(parsed.data.apiKey, parsed.data.model))
  } catch {
    return Response.json({ valid: false, error: 'The Claude key could not be verified.' }, { status: 502 })
  }
}
