import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { isConnectableExchange, type VerifiedExchangeAccount } from '@/lib/exchanges/connectionTypes'
import { isSameOriginExchangeRequest } from '@/lib/exchanges/sameOrigin'
import { exchangeCookiePrefix, exchangeSessionsConfigured, exchangeSessionTime, openConnection, sealConnection } from '@/lib/exchanges/session'
import { exchangeVerificationFailure, verifyExchangeAccount } from '@/lib/exchanges/verifyAccount'
import { currentUserId } from '@/lib/server/auth'
import { readJson } from '@/lib/server/body'
import { limited, limits } from '@/lib/server/rateLimit'

const routePath = '/api/exchange-connections'
const headers = { 'Cache-Control': 'no-store' }
const cookie = { path: routePath, httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const }
const token = z.string().trim().min(1).max(200).regex(/^[\x21-\x7E]+$/)
const newConnection = z.object({
  exchangeId: z.string().refine(isConnectableExchange, 'Account verification is unavailable for this exchange.'),
  name: z.string().trim().min(1).max(80),
  credentials: z.object({
    apiKey: token,
    apiSecret: token,
    passphrase: z.string().trim().max(160).regex(/^[\x20-\x7E]*$/).optional(),
    keyVersion: z.enum(['2', '3']).optional(),
    okxRegion: z.enum(['global', 'us-au', 'eea']).optional(),
    isTestnet: z.boolean(),
  }),
})

function response(body: object, status = 200) {
  return NextResponse.json(body, { headers, status })
}

const connectionCookies = (request: NextRequest) => request.cookies.getAll().filter(({ name }) => name.startsWith(exchangeCookiePrefix))

/** Splits the browser's connections into this person's accounts, ones they made as a guest before signing in, and leftovers. */
function connections(request: NextRequest, owner: string | null) {
  const accounts: VerifiedExchangeAccount[] = []
  const stale: string[] = []
  const adopted: { name: string; sealed: string }[] = []
  for (const { name, value } of connectionCookies(request)) {
    const session = openConnection(name, value, owner)
    const guest = !session && owner !== null ? openConnection(name, value, null) : undefined
    if (guest) adopted.push({ name, sealed: sealConnection(name, { ...guest, owner }) })
    if (session || guest) accounts.push((session ?? guest)!.account)
    else stale.push(name)
  }
  return { accounts, stale, adopted }
}

function removeCookies(result: NextResponse, names: string[]) {
  for (const name of names) result.cookies.set(name, '', { ...cookie, maxAge: 0 })
  return result
}

/** Finds who is asking. If that cannot be checked, the request is refused instead of being treated as a guest's. */
async function identify(request: NextRequest): Promise<{ owner: string | null } | { denied: NextResponse }> {
  try {
    return { owner: await currentUserId(request) }
  } catch {
    return { denied: response({ error: 'Your session could not be checked. Try again shortly.' }, 503) }
  }
}

export async function GET(request: NextRequest) {
  if (!connectionCookies(request).length) return response({ accounts: [] })
  const identity = await identify(request)
  if ('denied' in identity) return identity.denied
  const { accounts, stale, adopted } = connections(request, identity.owner)
  const result = removeCookies(response({ accounts }), stale)
  for (const { name, sealed } of adopted) result.cookies.set(name, sealed, cookie)
  return result
}

export async function POST(request: NextRequest) {
  const denied = await limited(request, limits.credentials)
  if (denied) return denied
  if (!isSameOriginExchangeRequest(request)) return response({ error: 'Open the connection form from AlgoText.' }, 403)
  if (!exchangeSessionsConfigured()) return response({ error: 'Exchange session storage is unavailable on this deployment.' }, 503)
  const parsed = newConnection.safeParse(await readJson(request))
  if (!parsed.success) return response({ error: 'Enter valid credentials for a supported exchange.' }, 400)
  const identity = await identify(request)
  if ('denied' in identity) return identity.denied
  const { owner } = identity
  const { accounts, stale } = connections(request, owner)
  if (accounts.length >= 6) return response({ error: 'Disconnect an existing account before adding another.' }, 409)

  const { exchangeId, name, credentials } = parsed.data
  if (!isConnectableExchange(exchangeId)) return response({ error: 'Unsupported exchange.' }, 400)
  try {
    const verified = await verifyExchangeAccount(exchangeId, credentials, request.signal)
    const now = new Date().toISOString()
    const account: VerifiedExchangeAccount = {
      id: randomUUID(), exchangeId, name, isTestnet: credentials.isTestnet, status: 'CONNECTED',
      ...verified, connectedAt: now, verifiedAt: now,
      permissions: { canRead: true, canTrade: false, canFutures: false, canWithdraw: false },
    }
    const result = removeCookies(response({ account }, 201), stale)
    const nameOnWire = exchangeCookiePrefix + account.id
    result.cookies.set(nameOnWire, sealConnection(nameOnWire, {
      owner, credentials, account, expiresAt: Date.now() + exchangeSessionTime,
    }), cookie)
    return result
  } catch (error) {
    const failure = exchangeVerificationFailure(error)
    return response({ error: failure.error }, failure.status)
  }
}

function accountId(request: NextRequest) {
  const id = z.uuid().safeParse(request.nextUrl.searchParams.get('id'))
  return id.success ? exchangeCookiePrefix + id.data : undefined
}

export async function PATCH(request: NextRequest) {
  const denied = await limited(request, limits.credentials)
  if (denied) return denied
  if (!isSameOriginExchangeRequest(request)) return response({ error: 'Open the connection form from AlgoText.' }, 403)
  const name = accountId(request)
  const existing = name ? request.cookies.get(name) : undefined
  const identity = await identify(request)
  if ('denied' in identity) return identity.denied
  const session = existing && openConnection(existing.name, existing.value, identity.owner)
  if (!session || !name) return response({ error: 'The account session expired. Connect it again.' }, 404)

  try {
    const verified = await verifyExchangeAccount(session.account.exchangeId, session.credentials, request.signal)
    const account: VerifiedExchangeAccount = { ...session.account, ...verified, status: 'CONNECTED', verifiedAt: new Date().toISOString(), permissions: { ...session.account.permissions, canRead: true } }
    const result = response({ account })
    result.cookies.set(name, sealConnection(name, { ...session, account }), cookie)
    return result
  } catch (error) {
    const failure = exchangeVerificationFailure(error)
    const account: VerifiedExchangeAccount = {
      ...session.account, status: 'ERROR', permissions: { ...session.account.permissions, canRead: false },
    }
    const result = response({ error: failure.error, account }, failure.status)
    result.cookies.set(name, sealConnection(name, { ...session, account }), cookie)
    return result
  }
}

export function DELETE(request: NextRequest) {
  if (!isSameOriginExchangeRequest(request)) return response({ error: 'Open the connection form from AlgoText.' }, 403)
  const name = accountId(request)
  if (!name) return response({ error: 'Invalid connection ID.' }, 400)
  return removeCookies(response({ success: true }), [name])
}
