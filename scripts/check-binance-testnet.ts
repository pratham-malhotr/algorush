import { BinanceTestnetError, pingBinanceSpotTestnet, validateBinanceSpotTestOrder } from '../src/lib/exchanges/binanceSpot'
import { exchangeVerificationFailure, verifyExchangeAccount } from '../src/lib/exchanges/verifyAccount'

async function main() {
  await pingBinanceSpotTestnet()
  console.log('Binance Spot Testnet public ping passed.')

  const apiKey = process.env.BINANCE_TESTNET_API_KEY?.trim()
  const apiSecret = process.env.BINANCE_TESTNET_API_SECRET?.trim()
  if (!apiKey || !apiSecret) {
    console.error('Signed checks require BINANCE_TESTNET_API_KEY and BINANCE_TESTNET_API_SECRET.')
    process.exitCode = 1
    return
  }

  const credentials = { apiKey, apiSecret, isTestnet: true }
  await verifyExchangeAccount('binance', credentials)
  console.log('Signed account read passed.')

  const order = await validateBinanceSpotTestOrder(credentials, process.argv[2] ?? 'BTCUSDT')
  console.log(`Binance validated a sample ${order.symbol} BUY for ${order.quoteOrderQty} ${order.quoteAsset}. No order was placed.`)
}

main().catch(error => {
  console.error(error instanceof BinanceTestnetError ? error.message : exchangeVerificationFailure(error).error)
  process.exitCode = 1
})
