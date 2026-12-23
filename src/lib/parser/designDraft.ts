import { intervalMs } from '@/lib/paper/market'
import { TimeframeSchema, type StrategyDSL, type Timeframe } from '@/lib/types/strategy'
import { compilePlainEnglish } from './plainEnglish'

const designHeader = /^(?:design|build|draft|create) (?:a )?(long(?:[- ]only)?|short(?:[- ]only)?) ([a-z0-9]{1,15}\/(?:usdt|usdc|fdusd)) breakout strategy on (\w+)(?: (?:candles|bars))? with (.+)$/i
const delegatedSettings = /[.!?]\s*(?:please )?(?:choose|pick|select|decide on) (?:the )?(?:indicator )?(?:periods|lookbacks)(?: and (?:the )?thresholds)?[.!?]?$/i
const numeric = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`
const stopLossOption = new RegExp(`^(?:a )?(${numeric})% stop[- ]loss$`, 'i')
const sizingOption = new RegExp(`^(?:a )?\\$(${numeric}) position size$`, 'i')
const timerOption = new RegExp(`^(?:a )?timed exit(?: after (${numeric}) (second|minute|hour|day|week)s?)?$`, 'i')
const secondsPerUnit = { second: 1, minute: 60, hour: 3_600, day: 86_400, week: 604_800 }
const trendFrames: Timeframe[] = ['15m', '1h', '4h', '1d', '1w']

export function designFallback(text: string, { breakoutPeriod }: { breakoutPeriod?: number } = {}):
  { strategy: StrategyDSL; assumptions: string[] } | undefined {
  const normalized = text.trim().replace(/\s+/g, ' ')
  const delegation = normalized.match(delegatedSettings)
  if (delegation?.index === undefined) return
  const header = normalized.slice(0, delegation.index).match(designHeader)
  if (!header) return
  const [, side, symbol, frame, options] = header
  const timeframe = TimeframeSchema.safeParse(frame.toLowerCase())
  if (!timeframe.success) return
  const pair = symbol.toUpperCase()
  const isShort = side.toLowerCase().startsWith('short')
  let stopLoss: string | undefined
  let size: string | undefined
  let trend: Timeframe | undefined
  let volume = false
  let timedExit: number | undefined

  for (const part of options.split(/,\s+(?:and\s+)?|,(?!\d{3}\b)|\s+and\s+/i)) {
    const option = part.trim()
    const stop = option.match(stopLossOption)
    const sizing = option.match(sizingOption)
    const timer = option.match(timerOption)
    const trendOption = option.match(/^(?:a )?([\w-]+|higher timeframe) trend filter$/i)
    if (stop && stopLoss === undefined) {
      stopLoss = stop[1]
    } else if (sizing && size === undefined) {
      size = sizing[1]
    } else if (timer && timedExit === undefined) {
      timedExit = 0
      if (timer[1] !== undefined) {
        const unit = timer[2].toLowerCase() as keyof typeof secondsPerUnit
        timedExit = Number(timer[1].replaceAll(',', '')) * secondsPerUnit[unit]
        if (!Number.isFinite(timedExit) || timedExit <= 0) return
      }
    } else if (trendOption && trend === undefined) {
      const frameOption = trendOption[1].toLowerCase().replace(' ', '-')
      const selected = frameOption === 'higher-timeframe'
        ? trendFrames.find(candidate => intervalMs[candidate] > intervalMs[timeframe.data])
        : TimeframeSchema.safeParse(frameOption).data
      if (selected === undefined) return
      trend = selected
    } else if (!volume && /^(?:a )?volume confirmation$/i.test(option)) {
      volume = true
    } else {
      return
    }
  }
  if (!stopLoss || !size) return

  const period = breakoutPeriod !== undefined && Number.isInteger(breakoutPeriod) && breakoutPeriod >= 2 && breakoutPeriod <= 500
    ? breakoutPeriod : 20
  const entry = [`close crosses ${isShort ? 'below' : 'above'} Donchian ${isShort ? 'low' : 'high'}(${period})`]
  const assumptions = [`Use a close crossing the ${isShort ? 'low' : 'high'} of the preceding ${period} candles for the breakout.`]
  if (trend) {
    entry.push(`${trend} EMA(20) ${isShort ? 'below' : 'above'} ${trend} EMA(50)`)
    assumptions.push(`Use the 20- and 50-period EMAs for the ${trend} trend filter.`)
  }
  if (volume) {
    entry.push('volume above 1.5x 20-bar average volume 1 bar ago')
    assumptions.push('Require volume above 1.5 times the average of the preceding 20 candles.')
  }
  if (timedExit === 0) {
    timedExit = 16 * intervalMs[timeframe.data] / 1000
    const hours = timedExit / 3_600
    const duration = Number.isInteger(hours) ? `${hours} hours` : `${timedExit / 60} minutes`
    assumptions.push(`Exit after ${duration} in the position.`)
  }
  assumptions.push('Use market entries with 1x leverage.')

  const compiled = compilePlainEnglish([
    `${isShort ? 'Short' : 'Buy'} ${pair} on ${timeframe.data} when ${entry.join(' and ')}.`,
    timedExit ? `Exit after ${timedExit} seconds.` : '',
    `Use $${size}. Stop loss ${stopLoss}%.`,
  ].join(' '))
  if (!('strategy' in compiled) || compiled.strategy.instruments[0].assetClass !== 'CRYPTO') return
  return {
    strategy: { ...compiled.strategy, name: `${pair} ${timeframe.data} ${isShort ? 'Short' : 'Long'} Breakout`, description: text.trim() },
    assumptions: [...assumptions, ...compiled.assumptions],
  }
}
