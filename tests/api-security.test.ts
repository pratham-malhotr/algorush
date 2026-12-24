import assert from 'node:assert/strict'
import test from 'node:test'
import { POST as checkout } from '../src/app/api/checkout/route'
import { POST as killSwitch } from '../src/app/api/kill-switch/route'
import { POST as parse } from '../src/app/api/parse-strategy/route'
import { POST as backtest } from '../src/app/api/quant-engine/route'
import { POST as createPayment } from '../src/app/api/payments/create/route'
import { POST as verifyPayment } from '../src/app/api/payments/verify/route'
import { POST as testClaude } from '../src/app/api/test-claude/route'
import { checkMempoolTransaction } from '../src/lib/payments/btc'
import { runGeneticOptimization } from '../src/lib/optimizer/geneticEngine'
import { compilePlainEnglish } from '../src/lib/parser/plainEnglish'
import { clientAddress, consume } from '../src/lib/server/rateLimit'

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request('http://localhost' + path, { method: 'POST', headers: { host: 'localhost', ...headers }, body: JSON.stringify(body) })
}

function environment(t: { after: (fn: () => void) => void }, values: Record<string, string | undefined>) {
  const before = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]))
  const apply = (next: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(next)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
  apply(values)
  t.after(() => apply(before))
}

test('the kill switch has no default password and rejects wrong tokens', async t => {
  const call = (token: string) => killSwitch(post('/api/kill-switch', { action: 'engage' }, { authorization: `Bearer ${token}` }))
  environment(t, { ADMIN_API_KEY: undefined, DATABASE_URL: undefined })
  assert.equal((await call('at_admin_master_secret')).status, 503)
  process.env.ADMIN_API_KEY = 'at_admin_master_secret'
  assert.equal((await call('at_admin_master_secret')).status, 503)
  process.env.ADMIN_API_KEY = 'k'.repeat(40)
  assert.equal((await call('at_admin_master_secret')).status, 401)
  assert.equal((await call('k'.repeat(40))).status, 503, 'accepted, but there is no database to save to')
})

test('no payment endpoint reports success', async () => {
  for (const response of [checkout(), createPayment(), verifyPayment()]) {
    assert.equal(response.status, 501)
    assert.equal((await response.json()).success, false)
  }
})

test('an unreachable blockchain API never confirms a payment', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  assert.deepEqual(await checkMempoolTransaction('a'.repeat(64)), { confirmed: false, confirmations: 0 })
})

test('platform AI keys serve only same-origin callers within the quota', async t => {
  environment(t, { GROQ_API_KEY: 'platform-key', ANTHROPIC_API_KEY: undefined, CLAUDE_API_KEY: undefined, GEMINI_API_KEY: undefined,
    GOOGLE_API_KEY: undefined, REDIS_URL: undefined, AI_REQUESTS_PER_MINUTE: '2' })
  let providerCalls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    providerCalls++
    return Response.json({ choices: [{ message: { content: JSON.stringify({ status: 'CONVERSATIONAL', conversationalResponse: 'Hello' }) } }] })
  })
  const ask = (headers: Record<string, string>) => parse(post('/api/parse-strategy', { text: 'What is a candle?', model: 'groq-gpt-120b' }, { 'x-forwarded-for': '10.0.0.9', ...headers }))
  assert.equal((await ask({ authorization: 'Bearer at_admin_master_secret' })).status, 401)
  assert.equal((await ask({ origin: 'http://evil.example' })).status, 401)
  assert.equal(providerCalls, 0)
  assert.equal((await ask({ origin: 'http://localhost' })).status, 200)
  assert.equal((await ask({ origin: 'http://localhost' })).status, 200)
  const calls = providerCalls
  const blocked = await ask({ origin: 'http://localhost' })
  assert.equal(blocked.status, 429)
  assert.ok(Number(blocked.headers.get('retry-after')) > 0)
  assert.equal(providerCalls, calls)
})

test('key checks never fall back to the platform key', async t => {
  environment(t, { ANTHROPIC_API_KEY: 'platform-key' })
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  assert.equal((await testClaude(post('/api/test-claude', {}))).status, 400)
  assert.equal(upstream.mock.callCount(), 0)
})

test('forged forwarding headers do not give a caller a new identity', t => {
  environment(t, { VERCEL: undefined, TRUSTED_PROXY_HOPS: undefined })
  const from = (value: string) => clientAddress(new Request('http://localhost', { headers: { 'x-forwarded-for': value, 'x-vercel-forwarded-for': value } }))
  assert.equal(from('1.1.1.1'), 'unknown')
  process.env.TRUSTED_PROXY_HOPS = '1'
  assert.equal(from('1.1.1.1, 203.0.113.7'), '203.0.113.7')
  assert.equal(from('2.2.2.2, 203.0.113.7'), '203.0.113.7')
  assert.equal(from('2001:db8:1:2:aaaa::1'), from('2001:db8:1:2:bbbb:0:0:9'))
  assert.notEqual(from('2001:db8:1:2::1'), from('2001:db8:1:3::1'))
  assert.equal(from('not-an-address'), 'unknown')
})

test('production refuses platform AI spending without shared counters', async t => {
  environment(t, { NODE_ENV: 'production', REDIS_URL: undefined, GROQ_API_KEY: 'platform-key' })
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  const response = await parse(post('/api/parse-strategy', { text: 'What is a candle?', model: 'groq-gpt-120b' }, { origin: 'https://localhost' }))
  assert.equal(response.status, 503)
  assert.equal(upstream.mock.callCount(), 0)
})

test('a flood of new callers cannot reset an exhausted limit', async t => {
  environment(t, { REDIS_URL: undefined })
  const rule = { name: 'flood', limit: 1, windowMs: 60_000 }
  await consume(rule, 'victim')
  for (let i = 0; i < 20_100; i++) await consume(rule, `caller-${i}`)
  assert.equal((await consume(rule, 'victim')).allowed, false)
  const late = await Promise.all(Array.from({ length: 50 }, (_, i) => consume({ ...rule, limit: 100 }, `late-${i}`)))
  assert.ok(late.every(result => result.allowed), 'new callers still get service when the table is full')
})

test('failed attempts are throttled but never lock out the administrator', async t => {
  environment(t, { ADMIN_API_KEY: 'k'.repeat(40), DATABASE_URL: undefined, REDIS_URL: undefined, VERCEL: undefined, TRUSTED_PROXY_HOPS: undefined })
  const call = (token: string) => killSwitch(post('/api/kill-switch', { action: 'engage' }, { authorization: `Bearer ${token}` }))
  let status = 0
  for (let i = 0; i < 12; i++) status = (await call('wrong')).status
  assert.equal(status, 429)
  assert.equal((await call('k'.repeat(40))).status, 503, 'accepted, but there is no database to save to')
})

test('backtests reject oversized bodies and too many conditions before any market request', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  const compiled = compilePlainEnglish('Buy BTC/USDT on 15m when RSI(14) is below 30. Exit when RSI(14) is above 60. Use $400.')
  assert.ok('strategy' in compiled)
  const { strategy } = compiled
  const many = { ...strategy, entryConditions: Array(200).fill(strategy.entryConditions[0]) }
  assert.equal((await backtest(post('/api/quant-engine', { strategy: many }))).status, 400)
  assert.equal((await backtest(post('/api/quant-engine', { padding: 'x'.repeat(300_000) }))).status, 400)
  assert.equal(upstream.mock.callCount(), 0)
})

test('the limiter blocks after the limit and separates callers', async t => {
  environment(t, { REDIS_URL: undefined })
  const rule = { name: 'unit', limit: 2, windowMs: 60_000 }
  assert.deepEqual([await consume(rule, 'a'), await consume(rule, 'a'), await consume(rule, 'a'), await consume(rule, 'b')].map(r => r.allowed), [true, true, false, true])
})

test('padded prompts compile quickly and keep their meaning', () => {
  const prompt = 'Buy BTC/USDT on 15m when RSI(14) is below 30. Exit when RSI(14) is above 60. Use $400.'
  const started = performance.now()
  for (const pad of [' ', '\t', '\n', ',', '.', ';']) compilePlainEnglish(prompt.replace(' when', pad.repeat(5_500) + 'when'))
  assert.ok(performance.now() - started < 1_000)
  const plain = compilePlainEnglish(prompt)
  const padded = compilePlainEnglish(prompt.replaceAll(' ', '    '))
  assert.ok('strategy' in plain && 'strategy' in padded)
  assert.deepEqual(padded.strategy.entryConditions, plain.strategy.entryConditions)
})

test('the optimizer never ranks an untested candidate above one that traded', () => {
  const { topCandidates } = runGeneticOptimization(null, 'SHARPE', 5)
  const scores = topCandidates.map(candidate => candidate.metrics.score)
  assert.ok(scores[0] > -1_000_000)
})
