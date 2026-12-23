import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { ExchangeCredentials, VerifiedExchangeAccount } from './connectionTypes'

export const exchangeCookiePrefix = 'algotext-connection-'
export const exchangeSessionTime = 12 * 60 * 60 * 1000

interface ExchangeSession {
  /** The user who connected the account, or null for a guest. */
  owner: string | null
  account: VerifiedExchangeAccount
  credentials: ExchangeCredentials
  expiresAt: number
}

const development = globalThis as typeof globalThis & { algotextDevExchangeSecret?: Buffer }

function encryptionKey() {
  const secret = process.env.EXCHANGE_SESSION_SECRET
  if (secret && secret.length >= 32) return createHash('sha256').update(secret).digest()
  if (process.env.NODE_ENV !== 'production') return development.algotextDevExchangeSecret ??= randomBytes(32)
  throw new Error('Exchange connection storage is not configured.')
}

export function exchangeSessionsConfigured() {
  return process.env.NODE_ENV !== 'production' || (process.env.EXCHANGE_SESSION_SECRET?.length ?? 0) >= 32
}

export function sealConnection(name: string, session: ExchangeSession) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce)
  cipher.setAAD(Buffer.from(name))
  const data = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url')
}

/** Opens a connection only for the person who made it. */
export function openConnection(name: string, packed: string, owner: string | null): ExchangeSession | undefined {
  try {
    const buffer = Buffer.from(packed, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), buffer.subarray(0, 12))
    decipher.setAAD(Buffer.from(name))
    decipher.setAuthTag(buffer.subarray(12, 28))
    const session = JSON.parse(Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8')) as ExchangeSession
    if (session.owner === owner && session.expiresAt > Date.now() && name === exchangeCookiePrefix + session.account.id) return session
  } catch {
    // Expired, rotated, oversized or invalid cookies do not establish a connection.
  }
}
