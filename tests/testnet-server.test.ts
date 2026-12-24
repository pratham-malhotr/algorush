import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { NextRequest } from 'next/server'
import nodemailer from 'nodemailer'
import { Client } from 'pg'
import { migrate } from '../scripts/migrate'
import { POST as authPost, GET as authGet } from '../src/app/api/auth/[...all]/route'
import { POST as confirmPost } from '../src/app/api/auth/confirm/route'
import { DELETE as stopRun, GET as listRuns, POST as startRun } from '../src/app/api/exchange-connections/binance-testnet/runs/route'
import { exchangeCookiePrefix, sealConnection } from '../src/lib/exchanges/session'
import { fromUnits } from '../src/lib/exchanges/testnetDecimal'
import type { TestnetRun } from '../src/lib/exchanges/testnetRuns'
import { newPaperAccount } from '../src/lib/paper/account'
import { compilePlainEnglish } from '../src/lib/parser/plainEnglish'
import { asUser, closePool, getPool } from '../src/lib/server/db'
import { openTestnetKey, sealTestnetKey } from '../src/lib/server/keyVault'
import { advanceAllTestnetRuns, startServerRun, stopServerRun } from '../src/lib/server/testnetRuns'
import { credentials, FakeExchange } from './helpers/fakeBinance'

// Creates and drops its own database. Point TEST_DATABASE_URL at a local server, never at production.
const server = process.env.TEST_DATABASE_URL
const skip = server ? false : 'TEST_DATABASE_URL is not set'
const name = `algorush_testnet_${process.pid}`
const secret = 's'.repeat(40)

async function admin(sql: string) {
  const client = new Client({ connectionString: server })
  await client.connect()
  try { await client.query(sql) } finally { await client.end() }
}

before(async () => {
  process.env.EXCHANGE_KEY_SECRET = secret
  process.env.TRUSTED_PROXY_HOPS = '1'
  if (!server) return
  await admin(`CREATE DATABASE ${name}`)
  const url = new URL(server)
  url.pathname = '/' + name
  Object.assign(process.env, { DATABASE_URL: url.href, BETTER_AUTH_SECRET: 'b'.repeat(40), BETTER_AUTH_URL: 'http://localhost' })
  for (const key of ['REDIS_URL', 'SMTP_USER', 'SMTP_PASSWORD']) delete process.env[key]
  await migrate(url.href)
  await getPool().query('UPDATE trading_control SET halted = false')
})

after(async () => {
  if (!server) return
  await closePool()
  await admin(`DROP DATABASE ${name}`)
})

const compiled = compilePlainEnglish('Buy BTC/USDT on 15m when RSI(14) is below 30. Exit when RSI(14) is above 60. Use $20000. Stop loss 5%.')
assert.ok('strategy' in compiled)
const { strategy } = compiled

async function trader() {
  const userId = randomUUID()
  await getPool().query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'T', $2, true, now(), now())`, [userId, userId + '@example.test'])
  const paperStrategyId = randomUUID()
  const account = newPaperAccount()
  account.activeStrategies = [{ id: paperStrategyId, name: 'Dip buyer', strategy, status: 'RUNNING', pnl: 0 }]
  const store = () => getPool().query(`INSERT INTO paper_account (user_id, state, active) VALUES ($1, $2, true) ON CONFLICT (user_id) DO UPDATE SET state = $2`, [userId, JSON.stringify(account)])
  await store()
  return {
    userId, paperStrategyId, account, store,
    async fill(type: 'BUY' | 'SELL', qty: number) {
      await new Promise(resolve => setTimeout(resolve, 5)) // Later than the start of the run.
      account.trades.unshift({ id: randomUUID(), symbol: 'BTC/USDT', type, qty, price: 100, time: new Date().toISOString(), strategyId: paperStrategyId })
      account.positions = type === 'BUY' ? [{ symbol: 'BTC/USDT', qty, avgPrice: 100, currentPrice: 100, side: 'LONG', strategyId: paperStrategyId }] : []
      await store()
    },
  }
}

const row = async (id: string) => (await getPool().query<{ state: TestnetRun; active: boolean; sealed_key: string | null }>('SELECT state, active, sealed_key FROM testnet_run WHERE id = $1', [id])).rows[0]
/** Lets a waiting retry happen now. */
const skipWait = (id: string) => getPool().query(`UPDATE testnet_run SET state = jsonb_set(state #- '{retryAt}', '{order,attemptedAt}', '0') WHERE id = $1`, [id])

test('a sealed key opens only for its own user and run, and only testnet keys are sealed', () => {
  const sealed = sealTestnetKey('alice', 'run-1', credentials)
  assert.ok(!sealed.includes(credentials.apiSecret) && !Buffer.from(sealed.split('.')[2], 'base64url').includes(credentials.apiSecret))
  assert.notEqual(sealed, sealTestnetKey('alice', 'run-1', credentials))
  assert.deepEqual(openTestnetKey('alice', 'run-1', sealed), credentials)
  assert.equal(openTestnetKey('bob', 'run-1', sealed), undefined)
  assert.equal(openTestnetKey('alice', 'run-2', sealed), undefined)
  assert.equal(openTestnetKey('alice', 'run-1', sealed.slice(0, -4) + 'AAAA'), undefined)
  assert.throws(() => sealTestnetKey('alice', 'run-1', { ...credentials, isTestnet: false }), /testnet/)

  process.env.EXCHANGE_KEY_SECRET = 'n'.repeat(40)
  assert.equal(openTestnetKey('alice', 'run-1', sealed), undefined)
  process.env.EXCHANGE_KEY_SECRET_PREVIOUS = secret
  assert.deepEqual(openTestnetKey('alice', 'run-1', sealed), credentials)
  delete process.env.EXCHANGE_KEY_SECRET_PREVIOUS
  process.env.EXCHANGE_KEY_SECRET = secret
})

test('a run trades with no browser, once per fill, and its key is deleted when it ends', { skip }, async t => {
  const exchange = new FakeExchange().install(t)
  const user = await trader()
  const { id } = await startServerRun(user.userId, credentials, { accountId: randomUUID(), paperStrategyId: user.paperStrategyId, allocation: 50 })
  assert.ok((await row(id)).sealed_key)

  await user.fill('BUY', 200)
  await Promise.all([advanceAllTestnetRuns(), advanceAllTestnetRuns(), advanceAllTestnetRuns()])
  assert.deepEqual(exchange.orders.map(({ side, executedQty }) => [side, executedQty]), [['BUY', '10']], 'three workers send one order')
  assert.equal((await row(id)).state.position?.held, '9.99')

  await user.fill('SELL', 200)
  await advanceAllTestnetRuns()
  assert.deepEqual(exchange.orders.map(({ side }) => side), ['BUY', 'SELL'])
  assert.equal(fromUnits(exchange.balances.BTC), '1', 'the user\'s other BTC is untouched')

  user.account.activeStrategies[0].status = 'STOPPED'
  await user.store()
  await advanceAllTestnetRuns()
  const ended = await row(id)
  assert.deepEqual([ended.active, ended.sealed_key], [false, null])
  assert.equal(exchange.placements, 2)
  const { rows } = await getPool().query('SELECT action FROM audit_log WHERE actor = $1 ORDER BY id', [user.userId])
  assert.deepEqual(rows.map(({ action }) => action), ['testnet_key.stored', 'testnet_key.deleted'])
})

test('an order whose answer was lost is found again instead of being repeated', { skip }, async t => {
  const exchange = new FakeExchange().install(t)
  const user = await trader()
  const { id } = await startServerRun(user.userId, credentials, { accountId: randomUUID(), paperStrategyId: user.paperStrategyId, allocation: 50 })
  await user.fill('BUY', 200)
  exchange.faults = ['lost-after']
  const find = exchange.handle.bind(exchange)
  let lookups = 0
  t.mock.method(exchange, 'handle', (url: URL, options: RequestInit) => {
    // The first lookup after the lost answer fails too, as in a longer outage.
    if (exchange.placements === 1 && url.pathname === '/api/v3/order' && lookups++ === 0) throw new TypeError('fetch failed')
    return find(url, options)
  })
  await advanceAllTestnetRuns()
  assert.ok((await row(id)).state.order, 'the order is still open')
  await advanceAllTestnetRuns()
  assert.equal(exchange.placements, 1, 'nothing is sent while waiting')
  await skipWait(id)
  await advanceAllTestnetRuns()
  assert.equal(exchange.placements, 1)
  assert.equal((await row(id)).state.position?.held, '9.99')
  await stopServerRun(user.userId, id, true)
})

test('stopping sells what the run holds, and forgetting deletes the key at once', { skip }, async t => {
  const exchange = new FakeExchange().install(t)
  const user = await trader()
  const start = () => startServerRun(user.userId, credentials, { accountId: randomUUID(), paperStrategyId: user.paperStrategyId, allocation: 50 })
  const { id } = await start()
  await assert.rejects(start(), /already being copied/)
  await user.fill('BUY', 200)
  await advanceAllTestnetRuns()
  assert.equal(await stopServerRun(randomUUID(), id, false), false, 'a stranger cannot stop it')
  assert.equal(await stopServerRun(user.userId, id, false), true)
  await advanceAllTestnetRuns()
  assert.deepEqual(exchange.orders.map(({ side }) => side), ['BUY', 'SELL'])
  assert.deepEqual([(await row(id)).active, (await row(id)).sealed_key], [false, null])

  const second = await start()
  assert.equal(await stopServerRun(user.userId, second.id, true), true)
  assert.deepEqual([(await row(second.id)).active, (await row(second.id)).sealed_key], [false, null])
  await user.fill('BUY', 200)
  await advanceAllTestnetRuns()
  assert.equal(exchange.placements, 2, 'an ended run sends nothing')
})

test('the platform kill switch blocks purchases but not sales', { skip }, async t => {
  const exchange = new FakeExchange().install(t)
  const user = await trader()
  const { id } = await startServerRun(user.userId, credentials, { accountId: randomUUID(), paperStrategyId: user.paperStrategyId, allocation: 50 })
  await user.fill('BUY', 200)
  await advanceAllTestnetRuns()
  await getPool().query('UPDATE trading_control SET halted = true')
  await user.fill('SELL', 200)
  await advanceAllTestnetRuns()
  await user.fill('BUY', 200)
  await advanceAllTestnetRuns()
  assert.deepEqual(exchange.orders.map(({ side }) => side), ['BUY', 'SELL'])
  await getPool().query('UPDATE trading_control SET halted = false')
  await stopServerRun(user.userId, id, true)
})

test('the database keeps sealed keys from every request and refuses anything but testnet', { skip }, async t => {
  new FakeExchange().install(t)
  const [alice, bob] = [await trader(), await trader()]
  const { id } = await startServerRun(alice.userId, credentials, { accountId: randomUUID(), paperStrategyId: alice.paperStrategyId, allocation: 50 })
  await assert.rejects(asUser(alice.userId, db => db.query('SELECT sealed_key FROM testnet_run')), { code: '42501' })
  await assert.rejects(asUser(alice.userId, db => db.query('SELECT * FROM testnet_run')), { code: '42501' })
  assert.equal((await asUser(bob.userId, db => db.query('SELECT id FROM testnet_run'))).rowCount, 0)
  assert.equal((await asUser(bob.userId, db => db.query('UPDATE testnet_run SET halted = true'))).rowCount, 0)
  await assert.rejects(getPool().query('UPDATE testnet_run SET is_testnet = false WHERE id = $1', [id]), { code: '23514' })
  await assert.rejects(getPool().query('UPDATE testnet_run SET active = false WHERE id = $1', [id]), { code: '23514' }, 'a run cannot end while its key is kept')
  // A key moved into another user's run is useless there.
  const other = await startServerRun(bob.userId, credentials, { accountId: randomUUID(), paperStrategyId: bob.paperStrategyId, allocation: 50 })
  await getPool().query('UPDATE testnet_run SET sealed_key = (SELECT sealed_key FROM testnet_run WHERE id = $1) WHERE id = $2', [id, other.id])
  await advanceAllTestnetRuns()
  assert.deepEqual([(await row(other.id)).active, (await row(other.id)).sealed_key], [false, null])
  await stopServerRun(alice.userId, id, true)
})

/** What the confirmation page does with the emailed link. */
let confirming = 0
function confirm(link: string, password: string) {
  const { token, proof } = Object.fromEntries(new URLSearchParams(new URL(link).hash.slice(1)))
  return confirmPost(call('/api/auth/confirm', 'POST', { token, proof, password }, { 'x-forwarded-for': `192.0.2.${++confirming}` }))
}
const call = (path: string, method: string, body?: object, headers: Record<string, string> = {}) =>
  new NextRequest('http://localhost' + path, { method, headers: { 'Content-Type': 'application/json', origin: 'http://localhost', host: 'localhost', ...headers }, body: body && JSON.stringify(body) })

test('confirmation email opens the account, and the runs API needs a signed-in user who agreed', { skip }, async t => {
  const sent: { to: { address: string }; from: { address: string }; text: string }[] = []
  t.mock.method(nodemailer, 'createTransport', () => ({ close() {}, sendMail: async (message: typeof sent[number]) => { sent.push(message) } }))
  Object.assign(process.env, { SMTP_USER: 'sender@example.test', SMTP_PASSWORD: 'app password' })
  t.after(() => { delete process.env.SMTP_USER; delete process.env.SMTP_PASSWORD })
  const account = { name: 'Grace', email: 'grace@example.test', password: 'correct horse battery' }
  const signUp = () => authPost(call('/api/auth/sign-up/email', 'POST', account))

  const created = await signUp()
  assert.equal(created.status, 200)
  assert.equal((await created.json()).token, null)
  assert.equal(created.headers.getSetCookie().length, 0, 'no session before the address is confirmed')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(sent.map(({ to, from }) => [to.address, from.address]), [['grace@example.test', 'sender@example.test']])

  const signIn = () => authPost(call('/api/auth/sign-in/email', 'POST', { email: account.email, password: account.password }))
  assert.equal((await signIn()).status, 403)

  assert.equal((await confirm(sent[0].text.match(/http\S+/)![0], account.password)).status, 200)
  const again = await signUp()
  assert.equal(again.status, 200, 'an address that already has an account gets the same answer')
  assert.equal((await getPool().query('SELECT 1 FROM "user" WHERE email = $1 AND "emailVerified"', [account.email])).rowCount, 1, 'a confirmed account is never replaced')
  const signedIn = await signIn()
  assert.equal(signedIn.status, 200)
  const cookie = signedIn.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const { rows: [{ id: userId }] } = await getPool().query('SELECT id FROM "user" WHERE email = $1', [account.email])

  const exchange = new FakeExchange().install(t)
  const user = await trader()
  await getPool().query('UPDATE paper_account SET user_id = $1 WHERE user_id = $2', [userId, user.userId])
  const id = randomUUID()
  const cookieName = exchangeCookiePrefix + id
  const connection = sealConnection(cookieName, {
    owner: userId, credentials, expiresAt: Date.now() + 60_000,
    account: { id, exchangeId: 'binance', name: 'T', isTestnet: true, status: 'CONNECTED', balanceUsdt: 0, balanceBtc: 0, connectedAt: '', verifiedAt: '', pingMs: 0, permissions: { canRead: true, canTrade: false, canFutures: false, canWithdraw: false } },
  })
  const path = '/api/exchange-connections/binance-testnet/runs'
  const start = (body: object, headers = {}) => startRun(call(path, 'POST', { id, paperStrategyId: user.paperStrategyId, allocation: 50, ...body }, { cookie: `${cookie}; ${cookieName}=${connection}`, ...headers }))
  assert.equal((await listRuns(call(path, 'GET'))).status, 401)
  assert.equal((await start({})).status, 400, 'storing the key needs agreement')
  assert.equal((await start({ storeKey: true }, { origin: 'http://evil.example' })).status, 403)
  const started = await start({ storeKey: true })
  assert.equal(started.status, 200, await started.clone().text())
  const listed = await (await listRuns(call(path, 'GET', undefined, { cookie }))).text()
  assert.ok(listed.includes('Dip buyer') && !listed.includes(credentials.apiKey) && !listed.includes('sealed'))
  const runId = (await started.json()).id
  assert.equal((await stopRun(call(`${path}?id=${runId}&forget=1`, 'DELETE', undefined, { cookie }))).status, 200)
  assert.equal(exchange.placements, 0)
})

test('one address cannot be flooded with confirmation emails', { skip }, async t => {
  let sent = 0
  t.mock.method(nodemailer, 'createTransport', () => ({ close() {}, sendMail: async () => { sent++ } }))
  const { sendEmail } = await import('../src/lib/server/email')
  const message = { kind: 'confirm' as const, to: 'victim@example.test', subject: 's', intro: 'i', action: 'a', url: 'http://localhost', note: 'n' }
  assert.equal(await sendEmail(message), false, 'nothing is sent without a mail account')
  Object.assign(process.env, { SMTP_USER: 'other@example.test', SMTP_PASSWORD: 'x' })
  t.after(() => { delete process.env.SMTP_USER; delete process.env.SMTP_PASSWORD })
  const answers = await Promise.all(Array.from({ length: 6 }, () => sendEmail(message)))
  assert.deepEqual([answers.filter(Boolean).length, sent], [3, 3])
})

/** Connects a fake mail account and collects what would be sent. */
function mailbox(t: import('node:test').TestContext) {
  const sent: { to: string; link: string }[] = []
  t.mock.method(nodemailer, 'createTransport', () => ({ close() {}, sendMail: async (message: { to: { address: string }; text: string }) => { sent.push({ to: message.to.address, link: message.text.match(/http\S+/)![0] }) } }))
  Object.assign(process.env, { SMTP_USER: `mailbox-${randomUUID()}@example.test`, SMTP_PASSWORD: 'x' })
  t.after(() => { delete process.env.SMTP_USER; delete process.env.SMTP_PASSWORD })
  return { sent, settle: () => new Promise(resolve => setTimeout(resolve, 50)) }
}
/** Each request comes from its own address, so the per-caller limits stay out of these tests. */
let visitor = 0
const post = (path: string, body: object) => authPost(call('/api/auth/' + path, 'POST', body, { 'x-forwarded-for': `198.51.100.${++visitor}` }))

test('a stranger who signs up with someone else\'s address never gets the account', { skip }, async t => {
  const { sent, settle } = mailbox(t)
  const email = 'heidi@example.test'
  const signUp = (password: string) => post('sign-up/email', { name: 'H', email, password })
  const signIn = async (password: string) => (await post('sign-in/email', { email, password })).status
  await signUp('owner password 123')
  await signUp('stranger password 1')
  await settle()
  const [first, second] = sent.map(({ link }) => link)
  assert.equal((await confirm(first, 'owner password 123')).status, 400, 'the replaced sign-up cannot be confirmed')
  assert.equal((await confirm(second, 'owner password 123')).status, 400, 'the owner cannot confirm the password of a stranger by mistake')
  const { hash } = new URL(second)
  const oldLink = '/api/auth/verify-email?token=' + new URLSearchParams(hash.slice(1)).get('token')
  assert.equal((await authGet(new Request('http://localhost' + oldLink))).headers.get('location'), '/login?confirmed=expired', 'a link alone confirms nothing')
  assert.equal(await signIn('stranger password 1'), 403)

  await signUp('owner password 123')
  await settle()
  assert.equal((await confirm(sent[2].link, 'stranger password 1')).status, 400)
  assert.equal((await confirm(sent[2].link, 'owner password 123')).status, 200)
  assert.deepEqual([await signIn('stranger password 1'), await signIn('owner password 123')], [401, 200])
})

test('a sign-up that would be refused changes nothing', { skip }, async t => {
  const { sent, settle } = mailbox(t)
  const good = { name: 'J', email: 'judy@example.test', password: 'owner password 123' }
  await post('sign-up/email', good)
  await settle()
  assert.equal((await post('sign-up/email', { ...good, password: 'short' })).status, 400)
  const foreign = await authPost(call('/api/auth/sign-up/email', 'POST', { ...good, password: 'stranger password 1' }, { origin: 'http://evil.example', 'x-forwarded-for': '198.51.100.250' }))
  assert.equal(foreign.status, 403)
  assert.equal(sent.length, 1)
  assert.equal((await confirm(sent[0].link, good.password)).status, 200, 'the first sign-up is still there')
})

test('a password reset works once, ends every session and proves the address', { skip }, async t => {
  const { sent, settle } = mailbox(t)
  const email = 'ivan@example.test'
  await post('sign-up/email', { name: 'I', email, password: 'stranger password 1' })
  await settle()
  assert.equal((await confirm(sent[0].link, 'stranger password 1')).status, 200) // The password later leaks.
  const stranger = await post('sign-in/email', { email, password: 'stranger password 1' })
  assert.equal(stranger.status, 200)
  assert.equal((await post('request-password-reset', { email })).status, 200)
  assert.equal((await post('request-password-reset', { email: 'nobody@example.test' })).status, 200, 'unknown addresses get the same answer')
  await settle()
  assert.deepEqual(sent.map(({ to }) => to), [email, email])
  const token = new URL(sent[1].link).hash.slice(1)
  assert.equal((await post('reset-password', { token, newPassword: 'short' })).status, 400)
  assert.equal((await post('reset-password', { token, newPassword: 'owner password 123' })).status, 200)
  assert.equal((await post('reset-password', { token, newPassword: 'another password 1' })).status, 400, 'the link works once')
  assert.equal((await getPool().query('SELECT 1 FROM session s JOIN "user" u ON u.id = s."userId" WHERE u.email = $1', [email])).rowCount, 0)
  assert.equal((await post('sign-in/email', { email, password: 'stranger password 1' })).status, 401)
  assert.equal((await post('sign-in/email', { email, password: 'owner password 123' })).status, 200)
})

test('one caller cannot use up the site\'s daily emails, and sign-ups cannot block resets', async t => {
  const { allowEmailRequest, sendEmail } = await import('../src/lib/server/email')
  const from = (address: string, kind: 'confirm' | 'reset' = 'confirm') => allowEmailRequest(new Request('http://localhost', { headers: { 'x-forwarded-for': address } }), kind)
  const answers = []
  for (let i = 0; i < 12; i++) answers.push((await from('203.0.113.7'))?.status)
  assert.deepEqual(answers.slice(9), [undefined, 429, 429])
  assert.equal(await from('203.0.113.8'), undefined, 'others can still sign up')
  const wide = await Promise.all(Array.from({ length: 11 }, (_, i) => from(`2001:db8:1:${i}::1`)))
  assert.equal(wide.filter(Boolean).length, 1, 'neighbouring IPv6 networks count together')

  mailbox(t)
  const send = (kind: 'confirm' | 'reset', to: string) => sendEmail({ kind, to, subject: 's', intro: 'i', action: 'a', url: 'http://localhost', note: 'n' })
  let last = true
  for (let i = 0; i < 330 && last; i++) last = await send('confirm', `bulk-${i}@example.test`)
  assert.equal(last, false)
  assert.equal((await from('203.0.113.9'))?.status, 429, 'the person signing up is told')
  assert.equal(await from('203.0.113.10', 'reset'), undefined)
  assert.equal(await send('reset', 'owner@example.test'), true)
})
