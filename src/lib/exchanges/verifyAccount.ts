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
    case 'bitget': {
      const path = '/api/v2/spot/account/assets'
      return {
        url: 'https://api.bitget.com' + path,
        options: { headers: {
          'ACCESS-KEY': apiKey,
          'ACCESS-SIGN': sha256(apiSecret, timestamp + 'GET' + path, 'base64'),
          'ACCESS-TIMESTAMP': timestamp,
          'ACCESS-PASSPHRASE': passphrase!,
          'Content-Type': 'application/json',
          locale: 'en-US',
        } },
        balances: data => object(data).code === '00000' ? readBalances(object(data).data, 'coin', 'available') : undefined,
      }
    }
    case 'mexc': {
      const query = new URLSearchParams({ timestamp, recvWindow: '5000' })
      return {
        url: `https://api.mexc.com/api/v3/account?${signBinanceSpot(query, apiSecret)}`,
        options: { headers: { 'X-MEXC-APIKEY': apiKey, 'Content-Type': 'application/json' } },
        balances: data => readBalances(object(data).balances, 'asset', 'free'),
      }
    }
    case 'kraken': {
      const path = '/0/private/Balance'
      const body = new URLSearchParams({ nonce: timestamp }).toString()
      const digest = createHash('sha256').update(timestamp + body).digest()
      const sign = createHmac('sha512', Buffer.from(apiSecret, 'base64')).update(Buffer.concat([Buffer.from(path), digest])).digest('base64')
      return {
        url: 'https://api.kraken.com' + path,
        options: { method: 'POST', headers: { 'API-Key': apiKey, 'API-Sign': sign, 'Content-Type': 'application/x-www-form-urlencoded' }, body },
        balances: data => {
          const { error, result } = object(data)
          if (!Array.isArray(error) || error.length || !result) return
          // Kraken calls Bitcoin XXBT or XBT.
          return readBalances(Object.entries(object(result)).map(([asset, amount]) => ({ asset: /^X?XBT$/.test(asset) ? 'BTC' : asset, amount })), 'asset', 'amount')
        },
      }
    }
    case 'bingx': {
      const query = new URLSearchParams({ recvWindow: '5000', timestamp })
      return {
        url: `https://open-api.bingx.com/openApi/spot/v1/account/balance?${signBinanceSpot(query, apiSecret)}`,
        options: { headers: { 'X-BX-APIKEY': apiKey } },
        balances: data => object(data).code === 0 ? readBalances(object(object(data).data).balances, 'asset', 'free') : undefined,
      }
    }
  }
}

type Reason = 'key' | 'secret' | 'passphrase' | 'address' | 'permission'

// Codes each exchange documents. Its own message is never shown, because it may repeat request details.
const reasons: Record<string, Reason> = {
  'binance:-2014': 'key', 'binance:-1022': 'secret',
  'mexc:10072': 'key', 'mexc:700002': 'secret', 'mexc:700006': 'address', 'mexc:700007': 'permission',
  'kucoin:400003': 'key', 'kucoin:400004': 'passphrase', 'kucoin:400005': 'secret', 'kucoin:400006': 'address', 'kucoin:400007': 'permission',
  'okx:50111': 'key', 'okx:50119': 'key', 'okx:50113': 'secret', 'okx:50105': 'passphrase', 'okx:50110': 'address',
  'bybit:10003': 'key', 'bybit:10004': 'secret', 'bybit:10005': 'permission', 'bybit:10010': 'address',
  'gateio:INVALID_KEY': 'key', 'gateio:INVALID_SIGNATURE': 'secret',
  'bitget:40006': 'key', 'bitget:40037': 'key', 'bitget:40009': 'secret', 'bitget:40012': 'passphrase', 'bitget:40014': 'permission', 'bitget:40018': 'address',
  'kraken:EAPI:Invalid key': 'key', 'kraken:EAPI:Invalid signature': 'secret', 'kraken:EGeneral:Permission denied': 'permission',
  'bingx:100413': 'key', 'bingx:100001': 'secret', 'bingx:100419': 'address', 'bingx:100004': 'permission',
  'lbank:10005': 'key',
}
const advice: Record<Reason, string> = {
  key: 'does not recognize this API key. Copy it again, and check that you chose the right network or region.',
  secret: 'did not accept the API secret. Copy it again, or create a new key if you no longer have the secret.',
  passphrase: 'did not accept the passphrase. Enter the one you set when you created this API key.',
  address: 'only allows this key from certain IP addresses. Remove the IP restriction or use a key without one.',
  permission: 'says this key cannot read your account. Turn on read permission for it.',
}

function refusal(exchange: ConnectableExchange, data: unknown) {
  const name = exchangeConnectors[exchange].name
  const { code, retCode, error_code, label, error } = object(data)
  const reason = reasons[`${exchange}:${Array.isArray(error) ? error[0] : retCode ?? error_code ?? code ?? label}`]
  return new VerificationError(reason ? `${name} ${advice[reason]}`
    : `${name} did not authorize the account check. Check the API key and secret, network, read permission, and server IP allowlist.`)
}

export async function verifyExchangeAccount(exchange: ConnectableExchange, credentials: ExchangeCredentials, signal?: AbortSignal) {
  const name = exchangeConnectors[exchange].name
  const timeout = AbortSignal.timeout(8_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout

  async function attempt(now: number) {
    const check = buildSignedAccountCheck(exchange, credentials, now)
    const start = performance.now()
    let response: Response
    try {
      response = await fetch(check.url, { ...check.options, cache: 'no-store', redirect: 'error', signal: deadline })
    } catch {
      throw new VerificationError(`${name} could not be reached. Try again shortly.`, 503)
    }
    if ([429, 418].includes(response.status)) throw new VerificationError(`${name} is rate-limiting requests. Try again shortly.`, 429)
    if (response.status === 451) throw new VerificationError(`${name} is unavailable from the AlgoText server location.`, 503)
    if (response.status >= 500) throw new VerificationError(`${name} is currently unavailable.`, 503)
    const data: unknown = await response.json().catch(() => null)
    return {
      data, balances: response.ok ? check.balances(data) : undefined,
      exchangeTime: Date.parse(response.headers.get('date') ?? ''), pingMs: Math.max(1, Math.round(performance.now() - start)),
    }
  }

  let result = await attempt(Date.now())
  // Exchanges refuse a signature whose time is off by about a second, so a wrong clock here must not fail a valid key.
  // Kraken is left out: it only needs a number that keeps rising.
  if (exchange !== 'kraken' && !result.balances && Math.abs(result.exchangeTime - Date.now()) > 1_500) result = await attempt(result.exchangeTime)
  const { balances, data, pingMs } = result
  if (!balances) throw refusal(exchange, data)
  const balance = (asset: string) => balances.filter(row => row.asset === asset).reduce((total, row) => total + row.amount, 0)
  return { balanceUsdt: balance('USDT'), balanceBtc: balance('BTC'), pingMs }
}

export function exchangeVerificationFailure(error: unknown) {
  return error instanceof VerificationError ? { error: error.message, status: error.status } : {
    error: 'The exchange connection could not be verified.',
    status: 503,
  }
}
