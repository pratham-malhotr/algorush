import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import type { ExchangeCredentials } from '@/lib/exchanges/connectionTypes'

// Exchange keys at rest. The secret lives outside the database, so a copy of the database alone reveals nothing.

const version = 'v1'

function derive(secret: string | undefined) {
  if (!secret || secret.length < 32) return
  const key = Buffer.from(hkdfSync('sha256', secret, '', 'algorush exchange keys ' + version, 32))
  return { key, id: createHash('sha256').update(key).digest('hex').slice(0, 8) }
}

const current = () => derive(process.env.EXCHANGE_KEY_SECRET)

export const keyVaultConfigured = () => !!current()

/** The owner is part of the seal, so a sealed key copied to another user or run cannot be opened. */
const bind = (userId: string, runId: string) => Buffer.from(JSON.stringify([version, userId, runId]))

export function sealTestnetKey(userId: string, runId: string, { apiKey, apiSecret, isTestnet }: ExchangeCredentials) {
  const secret = current()
  if (!secret) throw new Error('EXCHANGE_KEY_SECRET is not configured.')
  if (isTestnet !== true) throw new Error('Only testnet keys can be stored.')
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret.key, nonce)
  cipher.setAAD(bind(userId, runId))
  const data = Buffer.concat([cipher.update(JSON.stringify({ apiKey, apiSecret }), 'utf8'), cipher.final()])
  return [version, secret.id, Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url')].join('.')
}

/** To change the secret, move the old one to EXCHANGE_KEY_SECRET_PREVIOUS until the runs that use it have ended. */
export function openTestnetKey(userId: string, runId: string, sealed: string): ExchangeCredentials | undefined {
  const [format, id, packed] = sealed.split('.')
  const secret = [current(), derive(process.env.EXCHANGE_KEY_SECRET_PREVIOUS)].find(candidate => candidate?.id === id)
  if (format !== version || !secret || !packed) return
  try {
    const buffer = Buffer.from(packed, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', secret.key, buffer.subarray(0, 12))
    decipher.setAAD(bind(userId, runId))
    decipher.setAuthTag(buffer.subarray(12, 28))
    const { apiKey, apiSecret } = JSON.parse(Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8'))
    return { apiKey, apiSecret, isTestnet: true }
  } catch {
    // A changed or misplaced seal is treated as no key at all.
  }
}
