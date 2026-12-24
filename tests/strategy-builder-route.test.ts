import assert from 'node:assert/strict'
import test from 'node:test'
import { POST } from '../src/app/api/parse-strategy/route'
import { addStrategyDetail, compilePlainEnglish } from '../src/lib/parser/plainEnglish'
import { auditCompiledStrategy } from '../src/lib/parser/strategyAudit'
import { processAndVerifyGeminiResponse } from '../src/lib/parser/gemini'

function request(text: string, extra: Record<string, unknown> = {}) {
  return new Request('http://localhost/api/parse-strategy', {
    method: 'POST',
    headers: { authorization: 'Bearer builder-route-test', 'x-groq-api-key': 'test-provider-key' },
    body: JSON.stringify({ text, model: 'groq-gpt-120b', ...extra }),
  })
}

test('the compiler preserves a complex strategy with independent candle clocks and staged exits', () => {
  const result = compilePlainEnglish(`Buy BTC/USDC on 15m.
Entry: (EMA(12) of hlc3 crosses above EMA(26) of hlc3 and RSI(14) 2 candles ago is above 51) or (volume above 1.8x 20-bar average volume and price above upper Keltner(20, 2) on 4h).
Exit: RSI(14) falls below 45 or after 8 hours.
Use $250. Stop loss 2%. Take 40% off at 3% profit and move the stop to break even. Take profit 6% on 35% of the position and trail the rest by 2%. Max daily drawdown 4%. Pause trading after 3 consecutive losses.`)
  assert.ok('strategy' in result, JSON.stringify(result))
  const { strategy } = result
  assert.equal(auditCompiledStrategy(strategy), undefined)
  assert.equal(strategy.instruments[0].symbol, 'BTC/USDC')
  assert.equal(strategy.timeframe, '15m')
  assert.deepEqual(strategy.entryConditions.map(condition => condition.logicalOperator), ['AND', 'OR', 'AND', 'AND'])
  assert.equal(strategy.entryConditions[0].left.source, 'hlc3')
  assert.equal(strategy.entryConditions[1].left.offset, 2)
  assert.equal((strategy.entryConditions[3].right as { timeframe: string }).timeframe, '4h')
  assert.equal(strategy.exitConditions?.[1].right, 28_800)
  assert.equal(strategy.action.quantityValue, 250)
  assert.equal(strategy.riskParameters.maxDailyDrawdownPct, 4)
  assert.equal(strategy.riskParameters.maxConsecutiveLosses, 3)
  assert.deepEqual(strategy.riskParameters.takeProfitLadder?.map(tier => [tier.targetPercentage, tier.allocationPercentage, tier.moveToBreakEven, tier.trailingStopPct]),
    [[3, 40, true, undefined], [6, 35, undefined, 2]])
})

test('the route accepts an audited provider design and exposes the design assumptions', async t => {
  const candidate = compilePlainEnglish('Buy SOL/USDT on 30m when EMA(20) crosses above EMA(50) and RSI(14) is above 55. Exit when EMA(20) crosses below EMA(50). Use $500.')
  assert.ok('strategy' in candidate)
  const assumptions = ['Long-only 20/50 EMA crossover with RSI confirmation']
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input)
    if (url.host === 'api.groq.com') {
      const payload = JSON.parse(String(init?.body))
      assert.match(payload.messages[0].content, /OR-separated groups/)
      // Groq counts the reserved completion against 8,000 tokens a minute, and a repair must fit in the same minute.
      const prompt = payload.messages.map((message: { content: string }) => message.content).join('')
      assert.ok(payload.max_completion_tokens >= 1_900 && prompt.length / 3.6 + payload.max_completion_tokens <= 4_100)
      return Response.json({ choices: [{ message: { content: JSON.stringify({ status: 'SUCCESS', strategy: candidate.strategy, assumptions }) } }] })
    }
    assert.equal(url.host, 'data-api.binance.vision')
    return new Response(null, { status: 503 })
  })
  const response = await POST(request('Design a momentum strategy for SOL/USDT on 30m with $500.'))
  const data = await response.json()
  assert.equal(data.status, 'SUCCESS', JSON.stringify(data))
  assert.equal(data.isAi, true)
  assert.equal(data.strategy.action.quantityValue, 500)
  assert.deepEqual(data.assumptions, assumptions)
  assert.match(data.verificationNote, /currently unavailable/)
})

test('a different venue pair or dollar size from a provider never replaces the requested values', async t => {
  const result = compilePlainEnglish('Buy SOL/USDT on 30m when RSI(14) is above 55. Exit when RSI(14) is below 45. Use $500.')
  assert.ok('strategy' in result)
  const malformed = { ...result.strategy, action: { ...result.strategy.action, quantityValue: 750 } }
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    if (new URL(input).host !== 'api.groq.com') return new Response(null, { status: 401 })
    return Response.json({ choices: [{ message: { content: JSON.stringify({ status: 'SUCCESS', strategy: malformed }) } }] })
  })
  const response = await POST(request('Build a momentum strategy for SOL/USDT on 30m with $500.'))
  const data = await response.json()
  assert.equal(data.status, 'SUCCESS')
  assert.equal(data.isAi, false)
  assert.equal(data.strategy.instruments[0].symbol, 'SOL/USDT')
  assert.equal(data.strategy.timeframe, '30m')
  assert.deepEqual([data.strategy.action.quantityType, data.strategy.action.quantityValue], ['FIXED_USD', 500])
})

test('provider fields with no execution semantics are rejected', () => {
  const result = compilePlainEnglish('Buy BTC when RSI is below 30. Stop loss 2%.')
  assert.ok('strategy' in result)
  const riskParameters = { ...result.strategy.riskParameters, maxDrawdownPercentage: 5 }
  assert.throws(() => processAndVerifyGeminiResponse({ status: 'SUCCESS', strategy: { ...result.strategy, riskParameters } }, true, 'test', 1), /unsupported/)
})

test('answering a missing entry keeps an already specified exit intact', () => {
  const draft = 'Buy BTC/USDC on 15m. Exit: RSI is above 70. Use $400.'
  const first = compilePlainEnglish(draft)
  assert.ok('missing' in first)
  assert.equal(first.missing, 'entry')
  const continued = addStrategyDetail(draft, 'when RSI is below 30', 'entry')
  assert.ok(continued)
  const result = compilePlainEnglish(continued)
  assert.ok('strategy' in result, JSON.stringify(result))
  assert.equal(result.strategy.entryConditions[0].right, 30)
  assert.equal(result.strategy.exitConditions?.[0].right, 70)
  assert.equal(result.strategy.action.quantityValue, 400)
})

test('a resting limit keeps the offset and rejects the opposite price direction', () => {
  const text = 'Buy BTC on 15m using a limit order 0.5% below the signal close when RSI is below 35. Stop loss 2%.'
  const result = compilePlainEnglish(text)
  assert.ok('strategy' in result, JSON.stringify(result))
  assert.equal(auditCompiledStrategy(result.strategy), undefined)
  assert.equal(result.strategy.action.orderType, 'LIMIT')
  assert.equal(result.strategy.action.limitPriceOffsetPct, 0.5)
  assert.ok('clarification' in compilePlainEnglish(text.replace('below the signal close', 'above the signal close')))
})

test('a provider draft with an invalid offset is retried with compiler feedback', async t => {
  const local = compilePlainEnglish('Buy SOL/USDT on 30m when 4h EMA(20) above 4h EMA(50) and volume above 1.5x 20-bar average volume. Exit after 5 hours. Use $500.')
  assert.ok('strategy' in local)
  const original = local.strategy
  const invalid = { ...original, entryConditions: original.entryConditions.map(rule => ({ ...rule, left: { ...rule.left, offset: -1 } })) }
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input)
    if (url.hostname !== 'api.groq.com') return new Response(null, { status: 503 })
    requests++
    if (requests === 2) assert.match(String(init?.body), /Compiler feedback.*offset between 0 and 100/)
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      status: 'SUCCESS', strategy: requests === 1 ? invalid : original, assumptions: ['5-hour timed exit'],
    }) } }] })
  })
  const result = await POST(request('Design a momentum strategy for SOL/USDT on 30m with a 4h trend filter, volume confirmation, a timed exit and $500 position size.'))
  const data = await result.json()
  assert.equal(data.status, 'SUCCESS')
  assert.equal(requests, 2)
  assert.equal(data.strategy.entryConditions[0].left.offset, undefined)
  assert.deepEqual(data.learningFeedback, ['OFFSET_RANGE'])
})

test('a later delegated draft can reuse learning while an explicit lookback always wins', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const builderLearning = { version: 1, lessons: ['SELF_COMPARISON'], patterns: [
    { symbol: 'BTC/USDT', timeframe: '15m', side: 'BUY', breakoutPeriod: 41 },
  ] }
  const proposed = await POST(request('Design a long-only BTC/USDT breakout strategy on 15m with a 4h trend filter, volume confirmation, a timed exit, a 2% stop loss, and $400 position size. Choose the indicator periods and thresholds.', { builderLearning }))
  const draft = await proposed.json()
  assert.equal(draft.status, 'SUCCESS')
  assert.equal(draft.modelUsed, 'Local strategy template')
  assert.equal(draft.learningApplied, true)
  assert.equal(draft.strategy.entryConditions[0].right.parameters.period, 41)

  const requested = await POST(request('Buy BTC/USDT on 15m when close crosses above Donchian high(17). Exit after 4 hours. Use $400. Stop loss 2%.', { builderLearning }))
  const exact = await requested.json()
  assert.equal(exact.status, 'SUCCESS')
  assert.equal(exact.strategy.entryConditions[0].right.parameters.period, 17)
  assert.equal(exact.learningApplied, undefined)
})

test('a targeted EMA change retains other signals, exits and risk settings', () => {
  const original = compilePlainEnglish('Buy BTC on 15m when EMA(20) above EMA(50) and RSI(14) above 53. Exit when EMA(20) falls below EMA(50). Stop loss 1%.')
  assert.ok('strategy' in original)
  const result = compilePlainEnglish('Replace the entry EMA(20) with EMA(25). Keep every other rule the same.', original.strategy)
  assert.ok('strategy' in result)
  assert.equal(result.strategy.entryConditions[0].left.parameters?.period, 25)
  assert.deepEqual(result.strategy.entryConditions[1], original.strategy.entryConditions[1])
  assert.deepEqual(result.strategy.exitConditions, original.strategy.exitConditions)
  assert.deepEqual(result.strategy.riskParameters, original.strategy.riskParameters)
})
