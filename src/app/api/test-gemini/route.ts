import { z } from 'zod'
import { testGeminiApiKey } from '@/lib/parser/gemini'
import { readJson } from '@/lib/server/body'
import { limited, limits } from '@/lib/server/rateLimit'

const input = z.object({ apiKey: z.string().trim().min(1).max(300), model: z.string().max(100).default('gemini-2.5-flash') })

/** Checks a key the caller supplies. The server's own key is never used here. */
export async function POST(request: Request) {
  const denied = await limited(request, limits.credentials)
  if (denied) return denied
  const parsed = input.safeParse(await readJson(request))
  if (!parsed.success) return Response.json({ valid: false, error: 'Gemini API key is required' }, { status: 400 })
  try {
    return Response.json(await testGeminiApiKey(parsed.data.apiKey, parsed.data.model))
  } catch {
    return Response.json({ valid: false, error: 'The Gemini key could not be verified.' }, { status: 502 })
  }
}
