/** The most one testnet order may spend, in the quote stablecoin. */
export const maxTestnetOrderValue = 10_000
/** An older paper entry is skipped. Exits have no age limit. */
export const maxEntryAge = 120_000
/** Longer than a request can still reach the exchange: 10s to prepare it plus Binance's 5s receive window. */
export const retryDelay = 20_000
