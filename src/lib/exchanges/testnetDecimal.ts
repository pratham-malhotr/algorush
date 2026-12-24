// Exchange amounts are decimal strings. Whole-number units keep them exact, where floating point would drift.

const places = 18
const unit = BigInt(10) ** BigInt(places)
const zero = BigInt(0)

export const isDecimal = (value: string) => /^\d{1,30}(\.\d{1,18})?$/.test(value)

export function toUnits(value: string): bigint {
  if (!isDecimal(value)) throw new Error('Not a decimal amount.')
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * unit + BigInt(fraction.padEnd(places, '0'))
}

export function fromUnits(value: bigint): string {
  if (value < zero) throw new Error('Amounts cannot be negative.')
  const fraction = (value % unit).toString().padStart(places, '0').replace(/0+$/, '')
  return (value / unit).toString() + (fraction && '.' + fraction)
}

export const smallest = (first: bigint, ...rest: bigint[]) => rest.reduce((least, value) => value < least ? value : least, first)

/** Rounds down to a whole number of steps. A step of zero means the exchange sets none. */
export const floorTo = (value: bigint, step: bigint) => step > zero ? value - value % step : value

export const add = (a: string, b: string) => fromUnits(toUnits(a) + toUnits(b))

/** Never goes below zero. */
export function subtract(a: string, b: string) {
  const difference = toUnits(a) - toUnits(b)
  return difference > zero ? fromUnits(difference) : '0'
}

/** The share of an exact amount given by a ratio of two approximate ones. */
export function share(amount: string, part: number, whole: number) {
  const ratio = whole > 0 ? Math.min(1, Math.max(0, part / whole)) : 0
  const scale = 1_000_000_000_000
  return fromUnits(toUnits(amount) * BigInt(Math.round(ratio * scale)) / BigInt(scale))
}

/** A calculated amount as a decimal string with at most eight places. */
export function decimal(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0'
  const rounded = value.toFixed(8)
  return isDecimal(rounded) ? fromUnits(toUnits(rounded)) : '0'
}
