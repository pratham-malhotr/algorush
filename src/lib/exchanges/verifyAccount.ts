import { createHash, createHmac, randomBytes } from 'node:crypto'
import { binanceSpotTestnet, signBinanceSpot } from './binanceSpot'
import { exchangeConnectors, type ConnectableExchange, type ExchangeCredentials } from './connectionTypes'

class VerificationError extends Error {
  constructor(message: string, readonly status = 422) { super(message) }
}

type Balance = { asset: string; amount: number }
interface SignedCheck {
  url: string
  options: RequestInit
  balances: (data: unknown) => Balance[] | undefined
}

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
const rows = (value: unknown) => Array.isArray(value) ? value.map(object) : undefined
const sha256 = (secret: string, value: string, encoding: 'hex' | 'base64') => createHmac('sha256', secret).update(value).digest(encoding)

function readBalances(value: unknown, assetKey: string, amountKey: string): Balance[] | undefined {
  const entries = rows(value)
  if (!entries) return
  const balances: Balance[] = []
  for (const row of entries) {
    const asset = row[assetKey]
    if (typeof asset !== 'string') continue
    const raw = row[amountKey]
    if (typeof raw !== 'string' && typeof raw !== 'number') continue
    const amount = Number(raw)
    if (Number.isFinite(amount) && amount >= 0) balances.push({ asset: asset.toUpperCase(), amount })
  }
  if (entries.length && !balances.length) return
  return balances
}

export function buildSignedAccountCheck(exchange: ConnectableExchange, credentials: ExchangeCredentials, now = Date.now(), lbankNonce = randomBytes(16).toString('hex')): SignedCheck {
  const { apiKey, apiSecret, passphrase, isTestnet } = credentials
  const config = exchangeConnectors[exchange]
  if (isTestnet && !config.testnet) throw new VerificationError(`${config.name} testnet is unavailable in this connector. Choose Mainnet for a mainnet key.`)
  if (config.passphrase && !passphrase) throw new VerificationError(`Enter the ${config.name} API passphrase.`)
  const timestamp = String(now)

  switch (exchange) {
    case 'binance': {
      const query = new URLSearchParams({ timestamp, recvWindow: '5000' })
      const host = isTestnet ? binanceSpotTestnet : 'https://api.binance.com'
      return {
        url: `${host}/api/v3/account?${signBinanceSpot(query, apiSecret)}`,
        options: { headers: { 'X-MBX-APIKEY': apiKey } },
        balances: data => readBalances(object(data).balances, 'asset', 'free'),
      }
    }
    case 'kucoin': {
      const path = '/api/v1/accounts?type=trade'
      return {
        url: 'https://api.kucoin.com' + path,
        options: { headers: {
          'Content-Type': 'application/json',
          'KC-API-KEY': apiKey,
          'KC-API-TIMESTAMP': timestamp,
          'KC-API-SIGN': sha256(apiSecret, timestamp + 'GET' + path, 'base64'),
          'KC-API-PASSPHRASE': sha256(apiSecret, passphrase!, 'base64'),
          'KC-API-KEY-VERSION': credentials.keyVersion ?? '2',
        } },
        balances: data => object(data).code === '200000' ? readBalances(object(data).data, 'currency', 'available') : undefined,
      }
    }
    case 'okx': {
      const path = '/api/v5/account/balance'
      const iso = new Date(now).toISOString()
      const host = { global: 'www.okx.com', 'us-au': 'us.okx.com', eea: 'eea.okx.com' }[credentials.okxRegion ?? 'global']
      return {
        url: 'https://' + host + path,
        options: { headers: {
          'OK-ACCESS-KEY': apiKey,
          'OK-ACCESS-SIGN': sha256(apiSecret, iso + 'GET' + path, 'base64'),
          'OK-ACCESS-TIMESTAMP': iso,
          'OK-ACCESS-PASSPHRASE': passphrase!,
          ...(isTestnet ? { 'x-simulated-trading': '1' } : {}),
        } },
        balances: data => {
          const response = object(data)
          const items = rows(response.data)
          if (response.code !== '0' || !items?.length) return
          return readBalances(items[0].details, 'ccy', 'availBal')
        },
      }
    }
    case 'lbank': {
      const method = 'HmacSHA256'
      const message = `api_key=${apiKey}&echostr=${lbankNonce}&signature_method=${method}&timestamp=${timestamp}`
      const sign = sha256(apiSecret, createHash('md5').update(message).digest('hex').toUpperCase(), 'hex')
      return {
        url: 'https://api.lbank.info/v2/supplement/user_info.do',
        options: {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', timestamp, signature_method: method, echostr: lbankNonce },
          body: new URLSearchParams({ api_key: apiKey, sign }),
        },
        balances: data => {
          const response = object(data)
          return Number(response.error_code ?? response.code) === 0 && String(response.result) === 'true'
            ? readBalances(response.data, 'coin', 'usableAmt') : undefined
        },
      }
    }
    case 'bybit': {
      const query = 'accountType=UNIFIED&coin=BTC%2CUSDT'
      const receiveWindow = '5000'
      const host = isTestnet ? 'https://api-testnet.bybit.com' : 'https://api.bybit.com'
      return {
        url: `${host}/v5/account/wallet-balance?${query}`,
        options: { headers: {
          'X-BAPI-API-KEY': apiKey,
          'X-BAPI-SIGN': sha256(apiSecret, timestamp + apiKey + receiveWindow + query, 'hex'),
          'X-BAPI-TIMESTAMP': timestamp,
          'X-BAPI-RECV-WINDOW': receiveWindow,
        } },
        balances: data => {
          const response = object(data)
          const accounts = rows(object(response.result).list)
          if (response.retCode !== 0 || !accounts?.length) return
          return readBalances(accounts[0].coin, 'coin', 'walletBalance')
        },
      }
    }
    case 'gateio': {
      const path = '/api/v4/spot/accounts'
      const seconds = String(Math.floor(now / 1000))
      const message = ['GET', path, '', createHash('sha512').update('').digest('hex'), seconds].join('\n')
      return {
        url: 'https://api.gateio.ws' + path,
        options: { headers: { KEY: apiKey, Timestamp: seconds, SIGN: createHmac('sha512', apiSecret).update(message).digest('hex') } },
        balances: data => readBalances(data, 'currency', 'available'),
      }
    }
  }
}

export async function verifyExchangeAccount(exchange: ConnectableExchange, credentials: ExchangeCredentials, signal?: AbortSignal) {
  const check = buildSignedAccountCheck(exchange, credentials)
  const name = exchangeConnectors[exchange].name
  const start = performance.now()
  let response: Response
  try {
    const timeout = AbortSignal.timeout(8_000)
    response = await fetch(check.url, {
      ...check.options, cache: 'no-store', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch {
    throw new VerificationError(`${name} could not be reached. Try again shortly.`, 503)
  }
  if ([429, 418].includes(response.status)) throw new VerificationError(`${name} is rate-limiting requests. Try again shortly.`, 429)
  if (response.status === 451) throw new VerificationError(`${name} is unavailable from the AlgoText server location.`, 503)
  if (response.status >= 500) throw new VerificationError(`${name} is currently unavailable.`, 503)

  const data: unknown = await response.json().catch(() => null)
  const balances = response.ok ? check.balances(data) : undefined
  if (!balances) {
    // Upstream error messages may contain sensitive request details.
    throw new VerificationError(`${name} did not authorize the account check. Check the API key and secret, network, read permission, and server IP allowlist.`)
  }
  const balance = (asset: string) => balances.filter(row => row.asset === asset).reduce((total, row) => total + row.amount, 0)
  return { balanceUsdt: balance('USDT'), balanceBtc: balance('BTC'), pingMs: Math.max(1, Math.round(performance.now() - start)) }
}

export function exchangeVerificationFailure(error: unknown) {
  return error instanceof VerificationError ? { error: error.message, status: error.status } : {
    error: 'The exchange connection could not be verified.',
    status: 503,
  }
}
