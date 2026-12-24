import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { normalizeMarketSymbol } from '@/lib/prices/marketQuote'
import { readJson } from '@/lib/server/body'
import { limited, limits } from '@/lib/server/rateLimit'

const paperOrder = z.object({
  mode: z.literal('paper'),
  symbol: z.string().refine(symbol => !!normalizeMarketSymbol(symbol)),
  side: z.enum(['buy', 'sell']),
  type: z.enum(['market', 'limit', 'stop']),
  quantity: z.number().positive(),
  leverage: z.number().min(1).max(125).optional(),
})

export async function POST(request: Request) {
  const denied = await limited(request, limits.compute)
  if (denied) return denied
  const auth = request.headers.get('authorization')
  if (!auth?.startsWith('Bearer at_live_') || auth.length < 24) {
    return NextResponse.json({ error: 'Unauthorized. Invalid or missing API key.' }, { status: 401 })
  }

  const data = await readJson(request)
  if (!data) return NextResponse.json({ error: 'Invalid JSON payload.' }, { status: 400 })
  if (data.mode !== 'paper') {
    return NextResponse.json({ error: 'Exchange order routing is unavailable. This endpoint supports paper request validation.' }, { status: 501 })
  }
  const parsed = paperOrder.safeParse(data)
  if (!parsed.success) return NextResponse.json({ error: 'Invalid paper order.' }, { status: 400 })
  return NextResponse.json({
    status: 'simulated',
    simulationId: randomUUID(),
    receivedAt: new Date().toISOString(),
    details: parsed.data,
  })
}
