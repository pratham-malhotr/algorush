export const numberPattern = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`
export const timePattern = String.raw`(?:\b(?:1|3|5|15|30)[ -]?(?:m(?:in(?:ute)?s?)?)\b|\b(?:1|2|4)[ -]?(?:h(?:r|our)?s?)\b|\b1[ -]?(?:d(?:ay)?|w(?:eek)?)s?\b|\b(?:hourly|daily|weekly)\b)`
export const parseNumber = (value: string) => Number(value.replaceAll(',', ''))

/** Long whitespace runs make the rule patterns backtrack for seconds, so no pattern may see one. */
export function collapseWhitespace(text: string) {
  return text.replace(/\s+/g, run => run.includes('\n') ? '\n' : ' ')
}

const spelling: Array<[RegExp, string | ((match: string) => string)]> = [
  [/\b(?:stratergy|stratagy|startegy|stratgey|strategey|stategy|strategi|strats?)\b/g, 'strategy'],
  [/\b(?:bolinger|bollingers?|bolling?er|bollenger|boillinger)\b/g, 'bollinger'],
  [/\b(?:super[ -]?trend|supertend|supertrnd)\b/g, 'supertrend'],
  [/\b(?:mcad|macdee)\b/g, 'macd'],
  [/\b(?:ichimuko|ichimouku|ichi ?moku)\b/g, 'ichimoku'],
  [/\b(?:cros|croses|crosess|corsses|crossess)\b/g, 'crosses'],
  [/\babv\b/g, 'above'], [/\b(?:blw|belw|bellow)\b/g, 'below'],
  [/\b(?:over ?sold|oversould)\b/g, 'oversold'], [/\b(?:over ?bought|overbougt)\b/g, 'overbought'],
  [/\b(?:diver?gance|divergense)\b/g, 'divergence'],
  [/\bengulf\b/g, 'engulfing'], [/\bvolum\b/g, 'volume'], [/\bleverge\b/g, 'leverage'],
  [/\bcandel(s?)\b/g, 'candle$1'], [/\bpullbak\b/g, 'pullback'], [/\bcondtions?\b/g, 'conditions'],
  [/\bexponential moving average\b/g, 'ema'], [/\bsimple moving average\b/g, 'sma'],
  [/\brelative strength index\b/g, 'rsi'], [/\baverage true range\b/g, 'atr'],
  [/\baverage directional index\b/g, 'adx'], [/\bmoney flow index\b/g, 'mfi'],
  [/\bchaikin money flow\b/g, 'cmf'], [/\bparabolic sar\b/g, 'psar'], [/\bvol\b/g, 'volume'],
  [/\bavg\b/g, 'average'], [/\bmore than\b/g, 'above'], [/\bfewer than\b/g, 'below'],
  [/\b(?:per ?cent|pct)\b/g, '%'], [/(\d)\s+%/g, '$1%'],
  [/\bh([14])\b/g, '$1h'],
  [/\bm(1|3|5|15|30)\b/g, '$1m'], [/\bd1\b/g, '1d'],
  [/\b60[ -]?(?:m|mins?|minutes?)\b/g, '1h'], [/\b(?:one|an)[ -]hour (chart|candles?|bars?|timeframe)\b/g, '1h $1'],
  [/\bfour[ -]hours? (chart|candles?|bars?|timeframe)\b/g, '4h $1'],
  [/\bfifteen[ -]min(?:ute)?s?\b/g, '15m'], [/\bfive[ -]min(?:ute)?s?\b/g, '5m'],
  [/\b(do|does|is|are|should)n[’']?t\b/g, '$1 not'], [/\bcannot\b/g, 'can not'],
  [/\b(cross\w*) (?:upwards?|to the upside)\b/g, '$1 up'], [/\b(cross\w*) (?:downwards?|to the downside)\b/g, '$1 down'],
  [/\btriple the\b/g, '3x the'], [/\b(?:rsi|macd|stochastic) xover\b/g, match => match.replace('xover', 'crossover')],
  [/\bsar\b/g, 'psar'], [/\bwilliams ?%? ?r\b/g, 'williams r'], [/\bpsar psar\b/g, 'psar'],
  [/\b(?:purchase|accumulate|purchasing|accumulating|grab)\b/g, 'buy'], [/\b(?:offload|unload|liquidate)\b/g, 'sell'], [/\b(?:resistance|support|level) at (?=\$?\d)/g, ''],
  [/\bstop out\b/g, 'stop loss'], [/\bstoploss\b/g, 'stop loss'], [/\btakeprofit\b/g, 'take profit'],
  [/\btarget profit\b/g, 'take profit'],
]

/** Opposite swings of RSI and price are one named signal, whichever half is said first. */
const swing = String.raw`(?:keeps? |is |are )?(?:mak(?:e|es|ing)|prints?|printing|forms?|forming|sets?|setting|puts? in|putting in|has|have|shows?|showing) (?:an? )?(higher|lower|rising|falling) (lows?|highs?|bottoms?|tops?|troughs?|peaks?)`
const divergencePattern = new RegExp(`\\b(the )?(rsi|price|it) ${swing}(?:,? (?:while|but|and|as|when|whereas|yet))+ (?:the )?(rsi|price|it) (?:${swing}|(?:does not|do not|is not|fails? to)[^,.;]*)`, 'g')

function nameDivergence(text: string): string {
  return text.replace(divergencePattern, (match, _the, first: string, firstWay: string, firstSwing: string, second: string, secondWay?: string, secondSwing?: string) => {
    if (!secondWay || !secondSwing || (first === 'rsi') === (second === 'rsi')) return match
    const [rsi, price] = first === 'rsi' ? [firstWay, secondWay] : [secondWay, firstWay]
    const low = (name: string) => /^(?:low|bottom|trough)/.test(name)
    if (low(firstSwing) !== low(secondSwing)) return match
    const up = (way: string) => way === 'higher' || way === 'rising'
    if (low(firstSwing) && up(rsi) && !up(price)) return 'bullish rsi divergence'
    if (!low(firstSwing) && !up(rsi) && up(price)) return 'bearish rsi divergence'
    return match
  })
}

const operand = String.raw`(?:\d+[ -]?(?:ema|sma|ma)\b|(?:ema|sma|ma|rsi|adx|mfi|cci|supertrend)\s*\(?\d+\)?|stoch(?:astic)? ?rsi|stoch(?:astic)?|williams r|rsi|adx|mfi|cci|macd(?: line| histogram)?|signal(?: line)?|(?:current )?price|close|open|vwap|supertrend|cloud|average volume|volume|(?:upper|lower) (?:bollinger(?: band)?|bb|band)|\$?\d[\d,]*(?:\.\d+)?)`
const comparison = new RegExp(`(?<![\\w.])((?:${timePattern} )?${operand})\\s+(?:(?:ka|ki|jab)\\s+)?(?:(${timePattern})\\s+(?:pe|par|mein|me)\\s+)?(${operand})\\s+(?:se|ko|ke|k)\\s+(neeche|niche|neche|nichey|kam|upar|uper|oopar|upr|zyada|jyada|zyaada)\\b(?:\\s+(?:se\\s+)?(cross(?:es)?(?:\\s+(?:kare|kar|ho|karta|karti|karega)(?:\\s+(?:de|le|jaye|jae|hai))?)?|ho (?:jaye|jae|jata hai)|jaye|jae|jaaye|jay|jata hai|aaye|aa jaye|aaj[ae]ye|chala jaye|gire|gir jaye|girta hai|nikle|nikal jaye|tode|ho to|ho|hai|rahe|close kare|close ho))?(?!\\w)`, 'g')
const buyVerb = /\b(?:kharid(?:o|na|na hai|lo| lo| lena| do)?|khareed(?:o|na|lo| lo| lena)?|le lo|lelo|le lena|(?:go )?(?:buy|long)(?: position)? (?:karo|kar do|kardo|kar lo|karna(?: hai)?|karna chahiye|lo|le lo|lena))(?!\w)/g
const sellVerb = /\b(?:bech(?:o|na|do| do| dena| dalo)?|nikal (?:jao|jana|lo)|nikaljao|(?:sell|exit|close)(?: position)? (?:karo|kar do|kardo|kar lo|karna(?: hai)?|karna chahiye|le lo))(?!\w)/g
const shortVerb = /\bshort(?: position)? (?:karo|kar do|kardo|kar lo|karna(?: hai)?|lo|le lo)(?!\w)/g
const particles = /\b(?:pe|par|mein|mai|me|ka|ke|ki|ko|se|hi|bhi|rakho|rakhna|rakh do|lagao|lagana|laga do|lagado|karo|kar do|chahiye|bhai|yaar|zara|sirf|wala|wali)\b/g
const hinglishMarkers = /\b(?:hain|jaye|to buy|tabhi|kam|zyada|kare|hote|mere paas|munafa|nuksan|profit lo|le lena|kharid\w*|khareed\w*|bech\w*|neeche|niche|neche|upar|uper|oopar|jab|agar|jaye|jae|karo|kardo|rakho|lagao|chahiye|banao|banado|bana do|mujhe|mujhko|acchi|achhi|accha|lelo|le lo|ke liye|jaise hi|nikal)\b/

/** Rewrites common Hinglish trading phrases, whose verbs come last, into the English rule order. */
function fromHinglish(text: string): string {
  if (!hinglishMarkers.test(text)) return text
  text = text
    .replace(/\b(?:mere paas|mere pass|mera (?:capital|budget)(?: hai)?)\b/g, 'i have')
    .replace(/(\d+(?:\.\d+)?%) (?:(?:pe|par|ka|ke|ki|tak)(?: upar)? )?(?:profit|munafa|fayda) (?:pe |par )?(?:lo|le lo|lelo|lena|le lena|book karo|book kar lo|kar lo|nikal(?:o| lo| jao)|bech(?:o| do)|ho (?:to|toh|jaye to) (?:bech do|becho|nikal jao)|pe nikal jao)\b/g, 'take profit $1')
    .replace(/(\d+(?:\.\d+)?%) (?:(?:pe|par|ka|ke|ki|tak) )?(?:loss|nuksan|nuksaan|ghata) (?:pe |par |ho (?:to|toh) )?(?:nikal(?:o| lo| jao)|bech(?:o| do)|kaat do|cut karo|exit karo)\b/g, 'stop loss $1')
    .replace(/(\$?\d+(?:,\d{3})*) ?(?:dollars?|usd|usdt)? (?:hai|hain|he) (?:i have|(?:mere|mera) (?:paas|pass))\b/g, (_match, amount: string) => `i have $${amount.replace('$', '')}`).replace(/\bkam risk(?: wali| wala)?\b/g, 'low risk').replace(/\bstrategy (?:do|dedo|de do)\b/g, 'strategy')
    .replace(/(\d+(?:\.\d+)?%) (?:neeche|niche) (?:jaye|gire|aaye|ho)(?: jaye)? (?:to|toh) (?:bech do|becho|sell karo|sell|nikal jao|exit karo)(?!\w)/g, 'stop loss $1')
    .replace(/(\d+(?:\.\d+)?%) (?:upar|uper) (?:jaye|aaye|ho)(?: jaye)? (?:to|toh) (?:bech do|becho|sell karo|sell|nikal jao|exit karo)(?!\w)/g, 'take profit $1')
    .replace(/\b(?:tabhi|tab hi)\b/g, 'to').replace(/\b(macd|stochastic) (bullish|bearish) cross(?:over)?(?: (?:ho(?: jaye)?|de|kare))(?!\w)/g, '⟦$1 crosses $2⟧')
    .replace(/\b(?:to|toh) (buy|long|short|sell)(?=\s*(?:[,.]|$|aur\b))/g, 'to §$1')
    .replace(/\b(?:jaise hi|jaisehi|jab bhi|jab|agar)\b/g, 'when')
    .replace(comparison, (_match, left: string, frame: string | undefined, right: string, direction: string, verb?: string) => {
      const crosses = verb && /^(?:cross|ho j|j|aa|chala|gir|nik|tod)/.test(verb)
      return `⟦${frame ? `${frame} ` : ''}${left} ${crosses ? 'crosses ' : ''}${/^[nk]/.test(direction) ? 'below' : 'above'} ${right}⟧`
    })
    .replace(/\b(macd|stoch(?:astic)?(?: ?rsi)?)(?: ka| ki)? (?:(upar|uper|oopar|neeche|niche) cross|cross (upar|uper|oopar|up|neeche|niche|down))(?: (?:kare|kar|karega|karta|ho|jaye|de|le|hai|ho jaye))*(?!\w)/g,
      (_match, name: string, before?: string, after?: string) => `⟦${name} crosses ${/^(?:n|d)/.test(before ?? after!) ? 'down' : 'up'}⟧`)
    .replace(new RegExp(`((?:${timePattern} )?)(?:ka |ki )?(trend|supertrend) (up|down|green|red|bullish|bearish|upar|neeche)(?: mein| me)? (?:ho(?: jaye| jae)?|hai|rahe)(?!\\w)`, 'g'),
      (_match, frame: string, name: string, state: string) => `⟦${frame}${name} ${state === 'upar' ? 'up' : state === 'neeche' ? 'down' : state}⟧`)
    .replace(/\b((?:golden|death) cross|(?:bullish|bearish) (?:engulfing|divergence)|hammer|shooting star)(?: candle)? (?:ho(?: jaye| jae|ta hai|te hi)?|hote hi|bane|ban jaye|aaye|aa jaye|dikhe|mile)(?!\w)/g, '⟦$1⟧')
    .replace(/\bvolume (?:average|normal) se (\d+(?:\.\d+)?) ?(?:guna|gunna|x|times)(?: zyada| jyada| upar)?(?: (?:ho|hai|ho jaye))?(?!\w)/g, '⟦volume above $1x average⟧')
    .replace(/\b(?:lekin|magar)\b/g, 'but').replace(shortVerb, '§short').replace(buyVerb, '§buy').replace(sellVerb, '§sell')
    .replace(/\b(?:aur|or phir|phir|fir)\b/g, 'and').replace(/\bya\b/g, 'or')
    .replace(/\b(?:to|toh|tab)\s+(?=(?:and\s+)?§)/g, ' ')
    .replace(/\b(?:mujhe|mujhko|mereko)\b/g, 'i want').replace(/\b(?:ek)\b/g, 'a')
    .replace(/\b(?:acchi|achhi|accha|achha|badhiya|mast|zabardast|solid)\b/g, 'good')
    .replace(/\b(?:surakshit)\b/g, 'safe').replace(/\bke liye\b/g, 'for')
    .replace(/\b(?:banao|banado|bana do|bana de|banana hai|bana ke do|bana)\b/g, 'build')
    .replace(/(\d+(?:\.\d+)?%) (?:ka|ki|ke|pe|par) (stop|take|target|risk|sl|tp)/g, '$1 $2')
  const entry = text.match(/§(buy|short)/)
  const first = text.indexOf('⟦')
  const lead = entry ? text.slice(0, entry.index) : ''
  if (entry && first >= 0 && first < entry.index!) {
    const market = text.slice(0, first).replace(/\bwhen\b/g, ' ')
    const condition = text.slice(first, entry.index).replace(/\bwhen\b/g, ' ')
    const after = text.slice(entry.index! + entry[0].length)
    const sell = after.indexOf('§sell')
    const cover = sell >= 0 ? after.slice(0, sell).replace(/^[\s,.]*(?:and\s+)?(?:when\s+)?/, '') : ''
    const rest = sell >= 0 ? after.slice(sell + 5) : after
    const level = cover.match(/^(?:rsi\s+)?(\d+(?:\.\d+)?)\s*(?:pe|par|pr|ho|hone|tak|cross|ke|$)/)
    const band = cover.match(/^((?:upper|lower|middle) (?:bollinger(?: band)?|bb|band)|(?:golden|death) cross|(?:bullish|bearish) engulfing)\s+(?:pe|par|pr|tak|ko|chhu)/)
    if (!cover || cover.includes('⟦') || level || band || /^(?:green|red) (?:ho|hote|hone)/.test(cover)) {
      const color = cover.match(/^(green|red) (?:ho|hote|hone)/)?.[1]
      const exit = color && /supertrend/.test(condition) ? `when supertrend ${color}` : level ? `when it hits ${level[1]}` : band ? `${/^(?:u|l|m)/.test(band[1]) ? 'at' : 'on'} ${band[1]}` : `when ${cover}`
      text = `${entry[1]} ${market} when ${condition}.${cover ? ` exit ${exit}.` : ''} ${rest}`
    }
  } else if (entry && /\bwhen\b/.test(lead) === false) {
    const after = text.slice(entry.index! + entry[0].length)
    text = `${entry[1]} ${lead} ${after}`
  } else if (entry && lead.trim()) {
    // The verb still comes last when part of the condition has no Hinglish pattern, so the side must not be lost.
    const [market, ...condition] = lead.split(/\bwhen\b/)
    text = `${entry[1]} ${market} when ${condition.join(' ')}. ${text.slice(entry.index! + entry[0].length).replace(/^[\s,.]+/, '')}`
  }
  return text.replace(/§/g, '').replace(/[⟦⟧]/g, ' ').replace(particles, ' ').replace(/\s+([.,])/g, '$1')
}

/** Lowercases a request and folds slang, typos and Hinglish into the wording the rule grammar reads. */
export function normalizeRequest(prompt: string): string {
  let text = collapseWhitespace(prompt).toLowerCase()
    .replace(/[–—−]/g, '-').replace(/-{2,}/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/×/g, 'x').replace(/≥|=>/g, '>=').replace(/≤|=</g, '<=')
    .replace(/([,;])(?:\s*[,.;])+/g, '$1').replace(/\.(?:\s*[,.;])+/g, '.')
    .replace(/\n\s*(?:[-*•]|\d{1,2}[.)])\s+/g, ', ')
    .replace(/\((\d+ ?[mhdw])\)/g, ' on $1').replace(/\b(\d+(?:\.\d+)?) ?n (stop|trailing stop)\b/g, '$1 atr $2')
    .replace(/["`*]/g, '')
    .replace(/(?<!\bs)\s*&\s*/g, ' and ').replace(/\s+\+\s+/g, ' and ')
    .trim().replace(/^apply this tweak(?: to [^:]+)?:\s*/, '')
  for (const [pattern, replacement] of spelling) text = typeof replacement === 'string' ? text.replace(pattern, replacement) : text.replace(pattern, replacement)
  const amounts: Record<string, string> = { a: '1', an: '1', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', ten: '10', twelve: '12' }
  const units: Record<string, string> = { h: 'hours', d: 'days', w: 'weeks', m: 'minutes' }
  text = text.replace(/\b(two|three|four|five|six|ten) (?:times|x)\b/g, (_match, count: string) => `${amounts[count]}x`).replace(/,?\s*\b(?:please|pls|plz|thanks|thank you)\b/g, '').trim()
    .replace(/\b(?:twice|two times|2x) in a row\b/g, 'for 2 candles').replace(/\b(?:three times|thrice|3x) in a row\b/g, 'for 3 candles')
    .replace(/\b(exit|close|sell)(?: it)? (?:at the )?latest (?:after|within|by)\b|\b(exit|close|sell)(?: it)? no later than\b/g, (_match, first?: string, second?: string) => `${first ?? second} after`)
    // A length of time after these words is a duration, while "on 4h" is a chart.
    .replace(/\b(after|within|over|last|past|for|hold|(?:in|over|within) the last)( the| last| past)* (\d+) ?([hdw])\b(?! (?:chart|candles?|bars?|rsi|ema|sma|trend|timeframe))/g, (_match, word: string, _the, count: string, unit: string) => `${word} ${count} ${units[unit]}`)
    .replace(/(%(?: or more)?) in (\d+) ?([hdwm])\b/g, (_match, lead: string, count: string, unit: string) => `${lead} in ${count} ${units[unit]}`)
    .replace(/\b(after|within|over|last|past|in|for|hold|every) (an?|one|two|three|four|five|six|seven|ten|twelve) (?=(?:minutes?|hours?|days?|weeks?|candles?|bars?)\b)/g, (_match, word: string, count: string) => `${word} ${amounts[count]} `)
    .replace(/\b(have|got|with|budget of|capital of) ((?:about |around |only )?)(\d+(?:\.\d+)?)k\b/g, '$1 $2$$$3k')
    .replace(/\$\s*(\d+(?:\.\d+)?)\s*k\b/g, (_match, amount: string) => `$${Number(amount) * 1_000}`)
    .replace(new RegExp(`(?<![\\d.,$/])(${numberPattern}) ?(?:usd|usdt|dollars?|bucks)\\b(?!/)`, 'g'), '$$$1')
    .replace(/\b(ema|sma|wma|hma|dema|tema|rsi|adx|atr|mfi|cci)(\d{1,3})\b/g, '$1 $2')
    .replace(/\b(\d{1,3})(ema|sma|wma|hma|dema|tema|rsi)\b/g, '$1 $2')
    .replace(/\b(\d{1,3})[ -]?day (ema|sma|moving average|ma|rsi)\b/g, (_match, period: string, name: string) => `1d ${period} ${/^(?:ema|rsi)$/.test(name) ? name : 'sma'}`)
    .replace(/\b\d{1,3}[ -]?week (ema|sma|moving average|ma)\b/g, match => `1w ${match.match(/\d+/)![0]} ${match.split(' ').at(-1) === 'ema' ? 'ema' : 'sma'}`)
    .replace(/\bmoving averages?\b/g, 'sma').replace(/\bmas?\b(?!\w)/g, 'sma')
  return collapseWhitespace(nameDivergence(fromHinglish(text))).trim()
}
