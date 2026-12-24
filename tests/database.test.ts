import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { NextRequest } from 'next/server'
import { Client } from 'pg'
import { GET as authGet, POST as authPost } from '../src/app/api/auth/[...all]/route'
import { POST as testOrder } from '../src/app/api/exchange-connections/binance-testnet/route'
import { GET as connections, PATCH as refreshConnection, POST as connect } from '../src/app/api/exchange-connections/route'
import { GET as killSwitchState, POST as killSwitch } from '../src/app/api/kill-switch/route'
import { GET as me } from '../src/app/api/me/route'
import { GET as paperTick } from '../src/app/api/paper/tick/route'
import { GET as paper, POST as paperCommand } from '../src/app/api/paper/route'
import { DELETE as remove, GET as read, PUT as update } from '../src/app/api/strategies/[id]/route'
import { GET as list, POST as create } from '../src/app/api/strategies/route'
import { exchangeCookiePrefix, sealConnection } from '../src/lib/exchanges/session'
import { intervalMs, latestCloseTime } from '../src/lib/paper/market'
import { advanceAllPaperAccounts, advancePaperAccount, deployPaperStrategy, haltPaperTrading, maxRunning, tradePaper } from '../src/lib/server/paper'
import { compilePlainEnglish } from '../src/lib/parser/plainEnglish'
import { asUser, closePool, getPool } from '../src/lib/server/db'
import { consume, limits } from '../src/lib/server/rateLimit'
import { tradingHalted } from '../src/lib/server/strategies'
import { migrate } from '../scripts/migrate'

// Creates and drops its own database. Point TEST_DATABASE_URL at a local server, never at production.
const server = process.env.TEST_DATABASE_URL
const skip = server ? false : 'TEST_DATABASE_URL is not set'
const name = `algorush_test_${process.pid}`
const adminKey = 'k'.repeat(40)

async function admin(sql: string) {
  const client = new Client({ connectionString: server })
  await client.connect()
  try { await client.query(sql) } finally { await client.end() }
}

before(async () => {
  if (!server) return
  await admin(`CREATE DATABASE ${name}`)
  const url = new URL(server)
  url.pathname = '/' + name
  Object.assign(process.env, { DATABASE_URL: url.href, BETTER_AUTH_SECRET: 's'.repeat(40), BETTER_AUTH_URL: 'http://localhost', ADMIN_API_KEY: adminKey })
  delete process.env.REDIS_URL
  assert.deepEqual(await migrate(url.href), ['001_auth.sql', '002_app.sql', '003_paper.sql', '004_testnet_run.sql'])
  assert.deepEqual(await migrate(url.href), [])
})

after(async () => {
  if (!server) return
  await closePool()
  await admin(`DROP DATABASE ${name}`)
})

function call(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  return new Request('http://localhost' + path, {
    method, headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const params = (id: string) => ({ params: Promise.resolve({ id }) })

async function signUp(email: string) {
  const response = await authPost(call('/api/auth/sign-up/email', 'POST', { email, password: 'correct horse battery', name: 'Test' }))
  assert.equal(response.status, 200, await response.clone().text())
  return { cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; '), id: (await response.json()).user.id as string }
}

const compiled = compilePlainEnglish('Buy BTC/USDT on 15m when RSI(14) is below 30. Exit when RSI(14) is above 60. Use $400.')
assert.ok('strategy' in compiled)
const { strategy } = compiled

test('accounts, ownership and versions hold across the strategy API', { skip }, async () => {
  const alice = await signUp('alice@example.com')
  const bob = await signUp('bob@example.com')
  assert.equal((await list(call('/api/strategies'))).status, 401)
  assert.equal((await list(call('/api/strategies', 'GET', undefined, { cookie: 'better-auth.session_token=forged.value' }))).status, 401)
  assert.equal((await create(call('/api/strategies', 'POST', { strategy }, { cookie: alice.cookie, origin: 'http://evil.example' }))).status, 403)
  assert.equal((await create(call('/api/strategies', 'POST', { strategy: { name: 'x' } }, { cookie: alice.cookie }))).status, 400)

  const created = await create(call('/api/strategies', 'POST', { strategy }, { cookie: alice.cookie }))
  assert.equal(created.status, 201)
  const { id } = (await created.json()).strategy
  const path = '/api/strategies/' + id

  assert.equal((await read(call(path, 'GET', undefined, { cookie: bob.cookie }), params(id))).status, 404)
  assert.equal((await update(call(path, 'PUT', { version: 1, strategy }, { cookie: bob.cookie }), params(id))).status, 404)
  assert.equal((await remove(call(path, 'DELETE', undefined, { cookie: bob.cookie }), params(id))).status, 404)
  assert.deepEqual((await (await list(call('/api/strategies', 'GET', undefined, { cookie: bob.cookie }))).json()).strategies, [])

  const save = () => update(call(path, 'PUT', { version: 1, strategy: { ...strategy, name: 'Renamed' } }, { cookie: alice.cookie }), params(id))
  assert.deepEqual((await Promise.all([save(), save()])).map(response => response.status).sort(), [200, 409])
  assert.equal((await (await read(call(path, 'GET', undefined, { cookie: alice.cookie }), params(id))).json()).strategy.version, 2)
  assert.equal((await remove(call(path, 'DELETE', undefined, { cookie: alice.cookie }), params(id))).status, 200)

  const { rows } = await getPool().query('SELECT action FROM audit_log WHERE actor = $1 ORDER BY id', [alice.id])
  assert.deepEqual(rows.map(row => row.action), ['account.created', 'session.created', 'strategy.created', 'strategy.updated', 'strategy.deleted'])
})

test('the database itself blocks cross-user access, self-upgrades and forged audit entries', { skip }, async () => {
  const carol = await signUp('carol@example.com')
  const dave = await signUp('dave@example.com')
  await asUser(carol.id, db => db.query('INSERT INTO strategy (user_id, name, definition) VALUES ($1, $2, $3)', [carol.id, 'Private', strategy]))
  assert.equal((await asUser(dave.id, db => db.query('SELECT * FROM strategy'))).rowCount, 0)
  assert.equal((await asUser(dave.id, db => db.query(`UPDATE strategy SET name = 'stolen'`))).rowCount, 0)
  const refused = [
    `INSERT INTO strategy (user_id, name, definition) VALUES ('${carol.id}', 'planted', '{}')`,
    `INSERT INTO entitlement (user_id, plan) VALUES ('${dave.id}', 'Pro')`,
    `INSERT INTO audit_log (actor, action) VALUES ('${carol.id}', 'forged')`,
    'SELECT * FROM audit_log', 'SELECT * FROM "user"', 'SELECT * FROM session', 'UPDATE trading_control SET halted = false',
  ]
  for (const sql of refused) await assert.rejects(asUser(dave.id, db => db.query(sql)), { code: '42501' }, sql)
  await assert.rejects(getPool().query('DELETE FROM audit_log'), /append-only/)
  await assert.rejects(getPool().query('UPDATE audit_log SET actor = $1', ['x']), /append-only/)
  // The restricted role must not leak into the next user of a pooled connection.
  assert.notEqual((await getPool().query('SELECT current_user')).rows[0].current_user, 'algorush_user')
})

test('the plan comes from the server and expires', { skip }, async () => {
  const erin = await signUp('erin@example.com')
  const plan = async () => (await (await me(call('/api/me', 'GET', undefined, { cookie: erin.cookie }))).json()).user.plan
  assert.equal(await plan(), 'Free')
  await getPool().query(`INSERT INTO entitlement (user_id, plan, expires_at) VALUES ($1, 'Pro', now() + interval '1 day')`, [erin.id])
  assert.equal(await plan(), 'Pro')
  await getPool().query(`UPDATE entitlement SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [erin.id])
  assert.equal(await plan(), 'Free')
})

test('signing out ends the session at once', { skip }, async () => {
  const frank = await signUp('frank@example.com')
  const user = async () => (await (await me(call('/api/me', 'GET', undefined, { cookie: frank.cookie }))).json()).user
  assert.equal((await user()).id, frank.id)
  assert.equal((await authPost(call('/api/auth/sign-out', 'POST', {}, { cookie: frank.cookie }))).status, 200)
  assert.equal(await user(), null)
  assert.equal((await authGet(call('/api/auth/ok'))).status, 200)
})

test('an exchange connection works only for the user who made it', { skip }, async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ balances: [{ asset: 'USDT', free: '10' }] }))
  const heidi = await signUp('heidi@example.com')
  const ivan = await signUp('ivan@example.com')
  const send = (method: string, cookie: string, path = '', body?: unknown) =>
    new NextRequest(call('/api/exchange-connections' + path, method, body, { cookie }))
  const created = await connect(send('POST', heidi.cookie, '', {
    exchangeId: 'binance', name: 'Main', credentials: { apiKey: 'sample', apiSecret: 'sample', isTestnet: true },
  }))
  assert.equal(created.status, 201)
  const { account } = await created.json()
  const { id } = account
  const connection = created.headers.getSetCookie()[0].split(';')[0]
  const listed = async (cookie: string) => {
    const response = await connections(send('GET', cookie))
    return [(await response.json()).accounts.length, /Max-Age=0/i.test(response.headers.get('set-cookie') ?? '')]
  }

  assert.deepEqual(await listed(`${heidi.cookie}; ${connection}`), [1, false])
  // Someone else on the same browser, signed in or not, gets nothing, and the leftover cookie is deleted.
  for (const cookie of [`${ivan.cookie}; ${connection}`, connection]) {
    assert.deepEqual(await listed(cookie), [0, true])
    assert.equal((await refreshConnection(send('PATCH', cookie, '?id=' + id))).status, 404)
    assert.equal((await testOrder(send('POST', cookie, '/binance-testnet', { id, symbol: 'BTC/USDT' }))).status, 404)
  }
  assert.equal((await authPost(call('/api/auth/sign-out', 'POST', {}, { cookie: heidi.cookie }))).status, 200)
  assert.deepEqual(await listed(`${heidi.cookie}; ${connection}`), [0, true])

  // A connection made as a guest follows that person into their account, and then belongs to it.
  // Sealed directly, because the requests above use up most of this address's sign-in and connection limit.
  const guestCookie = `${exchangeCookiePrefix}${id}=` + sealConnection(exchangeCookiePrefix + id, {
    owner: null, account, credentials: { apiKey: 'sample', apiSecret: 'sample', isTestnet: true }, expiresAt: Date.now() + 60_000,
  })
  const adopted = await connections(send('GET', `${ivan.cookie}; ${guestCookie}`))
  assert.equal((await adopted.json()).accounts.length, 1)
  assert.deepEqual(await listed(adopted.headers.getSetCookie()[0].split(';')[0]), [0, true])
})

test('paper strategies trade on the server with no browser open', { skip }, async t => {
  // Users are added directly, so that these checks do not use up the sign-in limit.
  const addUser = async (id: string) => {
    await getPool().query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $1, $1 || '@example.com', false, now(), now())`, [id])
    return id
  }
  const [judy, mallory] = [await addUser('judy'), await addUser('mallory')]
  const minute = intervalMs['1m']
  let now = latestCloseTime('1m', Date.now()) + 10_000
  t.mock.method(Date, 'now', () => now)
  let print = { id: 1, price: 100 }
  t.mock.method(globalThis, 'fetch', async (input: URL) => {
    if (input.pathname.endsWith('/trades')) return Response.json([{ id: print.id, price: String(print.price), time: now }])
    const end = Number(input.searchParams.get('endTime')) + 1
    return Response.json([2, 1].map(back => [end - back * minute, '100', '100', '100', '100', '5', end - (back - 1) * minute - 1]))
  })
  const market = (id: number, price: number) => { now += 3_000; print = { id, price } } // Past the 2 second price cache.
  const compiled = compilePlainEnglish('Buy BTC on 1m when price is above 90. Use $250 and a 2% stop loss.')
  assert.ok('strategy' in compiled)

  await tradePaper(mallory, 'BUY', 'BTC/USDT', 1, 1) // Asks for a price far below the market.
  assert.equal((await advancePaperAccount(mallory)).account.positions[0].avgPrice, 100)
  await assert.rejects(tradePaper(mallory, 'BUY', 'NOT-A-PAIR', 1, 1), /No fresh price/)

  assert.equal((await deployPaperStrategy(judy, compiled.strategy)).account.activeStrategies[0].status, 'RUNNING')
  market(2, 101)
  // Several workers at once must not fill the same trade twice.
  assert.deepEqual(await Promise.all([advanceAllPaperAccounts(), advanceAllPaperAccounts(), advanceAllPaperAccounts()]), [2, 2, 2])
  const opened = (await advancePaperAccount(judy)).account
  assert.deepEqual([opened.positions.length, opened.trades.length, opened.balance], [1, 1, 99_750])

  market(3, 95)
  await advanceAllPaperAccounts()
  const stopped = (await advancePaperAccount(judy)).account
  assert.deepEqual([stopped.positions.length, stopped.trades.length], [0, 2], 'the stop loss closed the position')
  assert.ok(stopped.balance < 100_000)

  const { account: halted } = await haltPaperTrading(judy)
  assert.equal(halted.activeStrategies[0].status, 'STOPPED')
  assert.equal(await advanceAllPaperAccounts(), 1, 'only the other account still has a position')
  for (let i = 0; i < maxRunning; i++) await deployPaperStrategy(judy, compiled.strategy)
  await assert.rejects(deployPaperStrategy(judy, compiled.strategy), /at once/)
  assert.equal((await asUser(judy, db => db.query('SELECT * FROM strategy'))).rowCount, 1, 'the same strategy is saved once')

  assert.equal((await asUser(judy, db => db.query('SELECT user_id FROM paper_account'))).rowCount, 1)
  assert.equal((await asUser(judy, db => db.query(`UPDATE paper_account SET version = 0 WHERE user_id = 'mallory'`))).rowCount, 0)
  assert.equal((await paper(call('/api/paper'))).status, 401)
  assert.equal((await paperCommand(call('/api/paper', 'POST', { action: 'halt' }))).status, 401)
  assert.equal((await paperCommand(call('/api/paper', 'POST', { action: 'halt' }, { origin: 'http://evil.example' }))).status, 403)
  assert.equal((await paperTick(call('/api/paper/tick'))).status, 503)
})

test('the kill switch starts engaged, persists, and is audited', { skip }, async () => {
  const headers = { authorization: `Bearer ${adminKey}` }
  const state = async () => (await (await killSwitchState(call('/api/kill-switch', 'GET', undefined, headers))).json()).status
  assert.equal(await state(), 'ENGAGED')
  assert.equal((await killSwitch(call('/api/kill-switch', 'POST', { action: 'disengage' }, headers))).status, 200)
  await closePool() // A restart keeps the saved state.
  assert.equal(await state(), 'DISENGAGED')
  assert.equal((await killSwitch(call('/api/kill-switch', 'POST', { action: 'engage' }, headers))).status, 200)
  assert.equal(await tradingHalted(), true)
  const { rows } = await getPool().query(`SELECT action FROM audit_log WHERE actor = 'admin' ORDER BY id`)
  assert.deepEqual(rows.map(row => row.action), ['trading.resumed', 'trading.halted'])
})

test('password sign-in cannot avoid the per-account limit', { skip }, async t => {
  const hops = process.env.TRUSTED_PROXY_HOPS
  process.env.TRUSTED_PROXY_HOPS = '1'
  t.after(() => { if (hops === undefined) delete process.env.TRUSTED_PROXY_HOPS; else process.env.TRUSTED_PROXY_HOPS = hops })
  const send = (address: number, body: BodyInit, type = 'application/json', path = '/api/auth/sign-in/email') => authPost(new Request('http://localhost' + path, {
    method: 'POST', body, duplex: 'half',
    headers: { host: 'localhost', origin: 'http://localhost', 'content-type': type, 'x-forwarded-for': `198.51.100.${address}` },
  } as RequestInit))
  const guess = { email: 'grace@example.com', password: 'wrong wrong wrong' }

  assert.equal((await send(1, new URLSearchParams(guess).toString(), 'application/x-www-form-urlencoded')).status, 400)
  const oversized = new Blob([JSON.stringify({ ...guess, padding: 'x'.repeat(20_000) })]).stream()
  assert.equal((await send(2, oversized)).status, 400)
  assert.equal((await send(3, '{}', 'application/json', '/api/auth/sign-in/email/')).status, 400)

  // Ten guesses from one address, with the email written differently, then a block for that address only.
  const statuses: number[] = []
  for (let i = 0; i < 11; i++) statuses.push((await send(10, JSON.stringify({ ...guess, email: i % 2 ? guess.email : 'GRACE@example.com' }))).status)
  assert.deepEqual([...new Set(statuses.slice(0, 10))], [401])
  assert.equal(statuses[10], 429)
  assert.equal((await send(11, JSON.stringify(guess))).status, 401, 'the owner is not locked out')

  while ((await consume(limits.accountTotal, guess.email)).allowed);
  assert.equal((await send(12, JSON.stringify(guess))).status, 429, 'guessing from many addresses is capped')
})
