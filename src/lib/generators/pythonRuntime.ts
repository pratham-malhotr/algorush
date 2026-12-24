/** The part of the exported Python script that is the same for every strategy. It mirrors src/lib/backtester. */
export const pythonRuntime = String.raw`import json
import math
import time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

MINUTE = 60_000
DAY = 1440 * MINUTE
INTERVAL = {"1m": MINUTE, "3m": 3 * MINUTE, "5m": 5 * MINUTE, "15m": 15 * MINUTE, "30m": 30 * MINUTE,
            "1h": 60 * MINUTE, "2h": 120 * MINUTE, "4h": 240 * MINUTE, "1d": DAY, "1w": 7 * DAY}
NAN = float("nan")
BASE = STRATEGY.get("timeframe") or "15m"
ACTION = STRATEGY["action"]
RISK = STRATEGY["riskParameters"]
OPPOSITE = STRATEGY.get("oppositeSide")
PRIMARY = -1 if ACTION["type"] == "SELL" else 1
LEVERAGE = ACTION.get("leverage") or RISK.get("leverage") or 1


# ---------------------------------------------------------------- indicators
# Every series has one value per closed candle and never looks ahead.

def sma(v, n):
    out = []
    for i in range(len(v)):
        start = max(0, i - n + 1)
        out.append(sum(v[start:i + 1]) / (i - start + 1))
    return out


def ema(v, n, start=0):
    k, total, out = 2 / (n + 1), 0.0, []
    for i, x in enumerate(v):
        if i < start:
            out.append(x)
        elif i < start + n:
            total += x
            out.append(total / (i - start + 1))
        else:
            out.append(x * k + out[-1] * (1 - k))
    return out


def wma(v, n):
    out = []
    for i in range(len(v)):
        c = min(n, i + 1)
        out.append(sum(v[i - c + 1 + j] * (j + 1) for j in range(c)) / (c * (c + 1) / 2))
    return out


def hma(v, n):
    n = max(2, n)
    half, full = wma(v, n // 2), wma(v, n)
    return wma([2 * a - b for a, b in zip(half, full)], int(math.sqrt(n)))


def share(gain, loss):
    if loss == 0:
        return 50.0 if gain == 0 else 100.0
    return 100 * gain / (gain + loss)


def rsi(v, n):
    out, gain, loss = [50.0] * len(v), 0.0, 0.0
    for i in range(1, len(v)):
        change = v[i] - v[i - 1]
        up, down = max(0, change), max(0, -change)
        if i <= n:
            gain += up / n
            loss += down / n
        else:
            gain = (gain * (n - 1) + up) / n
            loss = (loss * (n - 1) + down) / n
        if i >= n:
            out[i] = share(gain, loss)
    return out


def true_ranges(h, l, c):
    return [h[i] - l[i] if i == 0 else max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1])) for i in range(len(c))]


def atr(h, l, c, n):
    out, total = [], 0.0
    for i, r in enumerate(true_ranges(h, l, c)):
        total += r
        out.append(total / (i + 1) if i < n else (out[-1] * (n - 1) + r) / n)
    return out


def deviations(v, means, n):
    out = []
    for i, m in enumerate(means):
        start = max(0, i - n + 1)
        d = math.sqrt(sum((x - m) ** 2 for x in v[start:i + 1]) / (i - start + 1))
        out.append(d if d > abs(m) * 1e-12 else 0.0)
    return out


def bands(v, n, m):
    n = max(2, n)
    mid = sma(v, n)
    dev = deviations(v, mid, n)
    return mid, [a + m * d for a, d in zip(mid, dev)], [a - m * d for a, d in zip(mid, dev)]


def band_width(v, n, m):
    mid, up, low = bands(v, n, m)
    return [(u - l) / a if a > 0 else 0.0 for a, u, l in zip(mid, up, low)]


def slope(v, n):
    middle, spread, avg, out = (n - 1) / 2, n * (n ** 2 - 1) / 12, sma(v, n), []
    for i in range(len(v)):
        if i < n - 1:
            out.append(NAN)
        else:
            s = sum((j - middle) * (v[i - n + 1 + j] - avg[i]) for j in range(n))
            out.append(s / spread / avg[i] * 100)
    return out


def macd(v, fast, slow, signal):
    line = [a - b for a, b in zip(ema(v, fast), ema(v, slow))]
    sig = ema(line, signal, max(fast, slow) - 1)
    return line, sig, [a - b for a, b in zip(line, sig)]


def session_vwap(bars):
    day, volume, value, out = None, 0.0, 0.0, []
    for b in bars:
        current = b["t"] // DAY
        if current != day:
            day = current if b["t"] % DAY == 0 else None
            volume = value = 0.0
        if day is None:
            out.append(NAN)
            continue
        typical = (b["h"] + b["l"] + b["c"]) / 3
        volume += b["v"]
        value += typical * b["v"]
        out.append(value / volume if volume > 0 else typical)
    return out


def supertrend(h, l, c, n, m):
    ranges, out = atr(h, l, c, n), [NAN] * len(c)
    upper, lower, rising = math.inf, -math.inf, False
    for i in range(n - 1, len(c)):
        middle = (h[i] + l[i]) / 2
        up, low = middle + m * ranges[i], middle - m * ranges[i]
        before = c[i - 1] if i > 0 else NAN
        if up < upper or before > upper:
            upper = up
        if low > lower or before < lower:
            lower = low
        rising = c[i] >= lower if rising else c[i] > upper
        out[i] = lower if rising else upper
    return out


def highest(v, n):
    return [max(v[max(0, i - n + 1):i + 1]) for i in range(len(v))]


def lowest(v, n):
    return [min(v[max(0, i - n + 1):i + 1]) for i in range(len(v))]


def channel(h, l, c, n):
    return [50.0 if t == b else (x - b) / (t - b) * 100 for x, t, b in zip(c, highest(h, n), lowest(l, n))]


def directional(h, l, c, n):
    n, ranges = max(2, n), true_ranges(h, l, c)
    plus, minus, adx = [NAN] * len(c), [NAN] * len(c), [NAN] * len(c)
    span = up = down = initial = 0.0
    for i in range(1, len(c)):
        rise, fall = h[i] - h[i - 1], l[i - 1] - l[i]
        decay = (n - 1) / n if i > n else 1
        span = span * decay + ranges[i]
        up = up * decay + (rise if rise > max(0, fall) else 0)
        down = down * decay + (fall if fall > max(0, rise) else 0)
        if i < n:
            continue
        plus[i] = up / span * 100 if span > 0 else 0.0
        minus[i] = down / span * 100 if span > 0 else 0.0
        total = plus[i] + minus[i]
        dx = 100 * abs(plus[i] - minus[i]) / total if total > 0 else 0.0
        if i < 2 * n:
            initial += dx
        if i == 2 * n - 1:
            adx[i] = initial / n
        if i >= 2 * n:
            adx[i] = (adx[i - 1] * (n - 1) + dx) / n
    return plus, minus, adx


def cci(h, l, c, n):
    n = max(2, n)
    typical = [(a + b + x) / 3 for a, b, x in zip(h, l, c)]
    avg, out = sma(typical, n), []
    for i, p in enumerate(typical):
        start = max(0, i - n + 1)
        d = sum(abs(x - avg[i]) for x in typical[start:i + 1]) / (i - start + 1)
        out.append((p - avg[i]) / (0.015 * d) if d > abs(avg[i]) * 1e-12 else 0.0)
    return out


def obv(c, v):
    total, out = 0.0, []
    for i in range(len(c)):
        if i:
            total += v[i] * ((c[i] > c[i - 1]) - (c[i] < c[i - 1]))
        out.append(total)
    return out


def mfi(h, l, c, v, n):
    typical, out = [(a + b + x) / 3 for a, b, x in zip(h, l, c)], []
    for i in range(len(c)):
        inflow = outflow = 0.0
        for j in range(max(1, i - n + 1), i + 1):
            if typical[j] > typical[j - 1]:
                inflow += typical[j] * v[j]
            elif typical[j] < typical[j - 1]:
                outflow += typical[j] * v[j]
        out.append(share(inflow, outflow))
    return out


def cmf(h, l, c, v, n):
    flow = [0.0 if a == b else (2 * x - a - b) / (a - b) * w for a, b, x, w in zip(h, l, c, v)]
    return [f / w if w > 0 else 0.0 for f, w in zip(sma(flow, n), sma(v, n))]


def choppiness(h, l, c, n):
    return [100.0 if t == b else 100 * math.log10(r * n / (t - b)) / math.log10(n)
            for r, t, b in zip(sma(true_ranges(h, l, c), n), highest(h, n), lowest(l, n))]


def aroon(v, n, sign):
    out = []
    for i in range(len(v)):
        best = max(0, i - n)
        for j in range(best + 1, i + 1):
            if (v[j] - v[best]) * sign >= 0:
                best = j
        out.append(100 * (n - (i - best)) / n)
    return out


def rank(v, lookback):
    return [NAN if i < lookback else sum(1 for y in v[i - lookback:i] if y <= x) / lookback * 100 for i, x in enumerate(v)]


def psar(h, l, step, top):
    out = [NAN] * len(h)
    if len(h) < 2:
        return out
    rising = h[1] - h[0] >= l[0] - l[1]
    stop, extreme, speed = (l[0], h[1], step) if rising else (h[0], l[1], step)
    for i in range(1, len(h)):
        if i > 1:
            stop += speed * (extreme - stop)
            stop = min(stop, l[i - 1], l[i - 2]) if rising else max(stop, h[i - 1], h[i - 2])
        if (l[i] < stop) if rising else (h[i] > stop):
            rising = not rising
            stop = min(extreme, l[i], l[i - 1]) if rising else max(extreme, h[i], h[i - 1])
            extreme, speed = (h[i] if rising else l[i]), step
        elif i > 1 and ((h[i] > extreme) if rising else (l[i] < extreme)):
            extreme, speed = (h[i] if rising else l[i]), min(top, speed + step)
        out[i] = stop
    return out


def rsi_divergence(h, l, c, n, lookback):
    strength, r, out = 3, rsi(c, n), [0] * len(c)
    for sign, v in ((1, l), (-1, h)):
        previous = None
        for i in range(n + 2 * strength, len(v)):
            p = i - strength
            if any((v[p - j] - v[p]) * sign <= 0 or (v[p + j] - v[p]) * sign < 0 for j in range(1, strength + 1)):
                continue
            if previous is not None and p - previous <= lookback and (v[p] - v[previous]) * sign < 0 and (r[p] - r[previous]) * sign > 0:
                out[i] += sign
            previous = p
    return out


def pattern(kind, bars):
    out = []
    for i, b in enumerate(bars):
        body, span = abs(b["c"] - b["o"]), b["h"] - b["l"]
        if kind in ("HAMMER", "SHOOTING_STAR"):
            top, bottom = b["h"] - max(b["o"], b["c"]), min(b["o"], b["c"]) - b["l"]
            tail, nose = (bottom, top) if kind == "HAMMER" else (top, bottom)
            out.append(int(span > 0 and tail >= 2 * body and nose <= span * 0.1))
            continue
        if i == 0:
            out.append(NAN)
            continue
        q = bars[i - 1]
        if kind == "INSIDE_BAR":
            out.append(int(b["h"] <= q["h"] and b["l"] >= q["l"] and span < q["h"] - q["l"]))
            continue
        sign = 1 if kind == "BULLISH_ENGULFING" else -1
        prior = (q["o"] - q["c"]) * sign
        out.append(int(prior > 0 and (b["c"] - q["o"]) * sign >= 0 and (q["c"] - b["o"]) * sign >= -0.05 * prior
                       and (b["c"] - b["o"]) * sign > prior))
    return out


def shifted(v, n):
    return [NAN if i < n else v[i - n] for i in range(len(v))]


SOURCES = {"open": lambda b: b["o"], "high": lambda b: b["h"], "low": lambda b: b["l"], "close": lambda b: b["c"],
           "hl2": lambda b: (b["h"] + b["l"]) / 2, "hlc3": lambda b: (b["h"] + b["l"] + b["c"]) / 3,
           "ohlc4": lambda b: (b["o"] + b["h"] + b["l"] + b["c"]) / 4}


def calculate(spec, bars):
    """The series for one operand, before its offset and factor."""
    kind, p = spec["type"], spec["settings"]
    n, m, base = p.get("period"), p.get("multiplier"), p.get("base")
    source = spec.get("source") or {"HIGHEST": "high", "LOWEST": "low"}.get(kind, "close")
    x = [SOURCES[source](b) for b in bars]
    h, l, c, v = ([b[key] for b in bars] for key in "hlcv")

    def midpoint(length):
        return [(a + b) / 2 for a, b in zip(highest(h, length), lowest(l, length))]

    if kind == "PRICE": return x
    if kind == "VOLUME": return v
    if kind == "SMA": return sma(x, n)
    if kind in ("EMA", "KELTNER_MIDDLE"): return ema(x, n)
    if kind == "WMA": return wma(x, n)
    if kind == "HMA": return hma(x, n)
    if kind in ("DEMA", "TEMA"):
        one = ema(x, n)
        two = ema(one, n, n - 1)
        if kind == "DEMA": return [2 * a - b for a, b in zip(one, two)]
        return [3 * a - 3 * b + d for a, b, d in zip(one, two, ema(two, n, 2 * (n - 1)))]
    if kind == "RSI": return rsi(x, n)
    if kind == "ATR": return atr(h, l, c, n)
    if kind == "ATR_PERCENT": return [a / b * 100 for a, b in zip(atr(h, l, c, n), c)]
    if kind == "ATR_PERCENTILE": return rank([NAN if i < n - 1 else a / c[i] for i, a in enumerate(atr(h, l, c, n))], p["lookback"])
    if kind == "VOLUME_SMA": return sma(v, n)
    if kind == "BOLLINGER_MIDDLE": return bands(x, n, m)[0]
    if kind == "BOLLINGER_UPPER": return bands(x, n, m)[1]
    if kind == "BOLLINGER_LOWER": return bands(x, n, m)[2]
    if kind == "BOLLINGER_WIDTH": return [w * 100 for w in band_width(x, n, m)]
    if kind == "BOLLINGER_WIDTH_PERCENTILE": return rank(band_width(x, n, m), p["lookback"])
    if kind == "BOLLINGER_PERCENT_B":
        _, up, low = bands(x, n, m)
        return [0.5 if a == b else (y - b) / (a - b) for y, a, b in zip(x, up, low)]
    if kind.startswith("MACD"):
        return macd(x, p["fast"], p["slow"], p["signal"])[{"MACD": 0, "MACD_SIGNAL": 1, "MACD_HISTOGRAM": 2}[kind]]
    if kind in ("VWAP", "SESSION_VWAP"): return session_vwap(bars)
    if kind == "SUPERTREND": return supertrend(h, l, c, n, m)
    if kind.startswith("STOCHASTIC") or kind.startswith("STOCH_RSI"):
        r = rsi(x, n)
        raw = channel(h, l, c, max(2, n)) if kind.startswith("STOCHASTIC") else channel(r, r, r, max(2, p["stochPeriod"]))
        k = sma(raw, p["smoothK"])
        return k if kind.endswith("K") else sma(k, p["smoothD"])
    if kind == "PLUS_DI": return directional(h, l, c, n)[0]
    if kind == "MINUS_DI": return directional(h, l, c, n)[1]
    if kind == "ADX": return directional(h, l, c, n)[2]
    if kind == "CCI": return cci(h, l, c, n)
    if kind == "OBV": return obv(c, v)
    if kind == "WILLIAMS_R": return [y - 100 for y in channel(h, l, c, max(2, n))]
    if kind == "MFI": return mfi(h, l, c, v, n)
    if kind == "CMF": return cmf(h, l, c, v, n)
    if kind == "CHOPPINESS": return choppiness(h, l, c, n)
    if kind == "AROON_UP": return aroon(h, n, 1)
    if kind == "AROON_DOWN": return aroon(l, n, -1)
    if kind == "ZSCORE":
        avg = sma(x, n)
        return [(y - a) / d if d else 0.0 for y, a, d in zip(x, avg, deviations(x, avg, n))]
    if kind == "SLOPE": return slope(x, n)
    if kind == "CHANGE_PCT": return [NAN if i < n else (y / x[i - n] - 1) * 100 for i, y in enumerate(x)]
    if kind == "HIGHEST": return highest(x, n)
    if kind == "LOWEST": return lowest(x, n)
    if kind == "DONCHIAN_HIGH": return shifted(highest(h, n), 1)
    if kind == "DONCHIAN_LOW": return shifted(lowest(l, n), 1)
    if kind == "DONCHIAN_MIDDLE": return shifted(midpoint(n), 1)
    if kind in ("KELTNER_UPPER", "KELTNER_LOWER"):
        sign = 1 if kind == "KELTNER_UPPER" else -1
        return [a + sign * m * r for a, r in zip(ema(x, n), atr(h, l, c, n))]
    if kind == "CHANDELIER_LONG": return [a - m * r for a, r in zip(highest(h, n), atr(h, l, c, n))]
    if kind == "CHANDELIER_SHORT": return [a + m * r for a, r in zip(lowest(l, n), atr(h, l, c, n))]
    if kind == "ICHIMOKU_TENKAN": return midpoint(p["conversion"])
    if kind == "ICHIMOKU_KIJUN": return midpoint(base)
    if kind == "ICHIMOKU_SENKOU_A": return shifted([(a + b) / 2 for a, b in zip(midpoint(p["conversion"]), midpoint(base))], p["displacement"])
    if kind == "ICHIMOKU_SENKOU_B": return shifted(midpoint(p["spanB"]), p["displacement"])
    if kind == "PSAR": return psar(h, l, p["step"], p["max"])
    if kind == "RSI_DIVERGENCE": return rsi_divergence(h, l, c, n, p["lookback"])
    if kind in ("BULLISH_ENGULFING", "BEARISH_ENGULFING", "HAMMER", "SHOOTING_STAR", "INSIDE_BAR"): return pattern(kind, bars)
    raise ValueError(f"{kind} is not supported by this script")


# ---------------------------------------------------------------- rules

HOURS = {"LONDON": ("Europe/London", 8, 17), "NEW_YORK": ("America/New_York", 8, 17),
         "TOKYO": ("Asia/Tokyo", 9, 18), "SYDNEY": ("Australia/Sydney", 8, 17)}


def session_open(name, at):
    if name == "OVERLAP":
        return session_open("LONDON", at) and session_open("NEW_YORK", at)
    zone, start, end = HOURS[name]
    return start <= datetime.fromtimestamp(at / 1000, ZoneInfo(zone)).hour < end


class Rules:
    """Evaluates the strategy on closed candles. frames maps a timeframe to its candles, oldest first."""

    def __init__(self, frames):
        self.frames, self.bars, self.cache = frames, frames[BASE], {}
        self.ends = {name: [b["t"] + INTERVAL[name] for b in bars] for name, bars in frames.items()}

    def last_closed(self, frame, at):
        ends, low, high = self.ends[frame], 0, len(self.ends[frame])
        while low < high:
            mid = (low + high) // 2
            if ends[mid] <= at:
                low = mid + 1
            else:
                high = mid
        if low == 0 or at - self.frames[frame][low - 1]["t"] >= 2 * INTERVAL[frame]:
            return None
        return low - 1

    def value(self, operand, at, state):
        if not isinstance(operand, dict):
            return float(operand)
        kind, factor = operand["type"], (operand.get("parameters") or {}).get("factor", 1)
        if kind.startswith("TIME_SINCE_"):
            start = state.get("entered_at" if kind == "TIME_SINCE_ENTRY" else "last_trade_at")
            return NAN if start is None or at < start else (at - start) / 1000 * factor
        frame, offset = operand.get("timeframe") or BASE, operand.get("offset", 0)
        index = self.last_closed(frame, at)
        if index is None or index - offset < operand["warmup"] - 1:
            return NAN
        key = json.dumps([frame, kind, operand.get("source"), operand["settings"]], sort_keys=True)
        if key not in self.cache:
            self.cache[key] = calculate(operand, self.frames[frame])
        return self.cache[key][index - offset] * factor

    def holds(self, rule, at, state, entering=False):
        left, right, how = rule["left"], rule["right"], rule["comparator"]
        a, b = self.value(left, at, state), self.value(right, at, state)
        if entering and state.get("last_trade_at") is None:
            # A cooldown between trades does not delay the first trade.
            if left["type"] == "TIME_SINCE_LAST_TRADE" and math.isfinite(b) and how.startswith("GREATER"):
                return True
            if isinstance(right, dict) and right["type"] == "TIME_SINCE_LAST_TRADE" and math.isfinite(a) and how.startswith("LESS"):
                return True
        if not (math.isfinite(a) and math.isfinite(b)):
            return False
        if how == "GREATER_THAN": return a > b
        if how == "LESS_THAN": return a < b
        if how == "GREATER_THAN_OR_EQUAL": return a >= b
        if how == "LESS_THAN_OR_EQUAL": return a <= b
        if how == "EQUAL": return a == b or abs(a - b) < 1e-8 * min(1, max(abs(a), abs(b)))
        frames = [left.get("timeframe") or BASE, BASE] + ([right.get("timeframe") or BASE] if isinstance(right, dict) else [])
        before = at - min(INTERVAL[f] for f in frames)
        c, d = self.value(left, before, state), self.value(right, before, state)
        if not (math.isfinite(c) and math.isfinite(d)):
            return False
        return (c <= d and a > b) if how == "CROSSES_ABOVE" else (c >= d and a < b)

    def all_hold(self, rules, at, state, gate=None, entering=False):
        if not rules:
            return False
        if gate and gate["operator"] == "WEIGHTED_SCORE":
            needed = gate.get("threshold", 2)
            if not all(self.holds(r, at, state, entering) for r in rules if r.get("required")):
                return False
            return needed > 0 and sum(self.holds(r, at, state, entering) for r in rules if not r.get("required")) >= needed
        if gate and gate["operator"] == "ANY_TRUE":
            return any(self.holds(r, at, state, entering) for r in rules)
        group = True
        for i, rule in enumerate(rules):  # AND binds tighter than OR
            group = group and self.holds(rule, at, state, entering)
            if i == len(rules) - 1 or rule.get("logicalOperator") == "OR":
                if group:
                    return True
                group = True
        return False

    def side(self, direction):
        return STRATEGY if direction == PRIMARY else (OPPOSITE or {})

    def filters_pass(self, index, at):
        day = datetime.fromtimestamp(at / 1000, timezone.utc).isoweekday()
        for f in STRATEGY.get("filters") or []:
            if f.get("daysOfWeek") and day not in f["daysOfWeek"]:
                return False
            if f.get("sessions") and not any(session_open(name, at) for name in f["sessions"]):
                return False
            low, high, volume = f.get("minVolatilityATR"), f.get("maxVolatilityATR"), f.get("volumeFilterMinSMA")
            if low is not None or high is not None:
                size, close = self.atr(index, 14) * 100, self.bars[index]["c"]
                if not math.isfinite(size) or (low is not None and size < close * low) or (high is not None and size > close * high):
                    return False
            if volume is not None:
                if index < 20 or self.bars[index]["v"] < sum(b["v"] for b in self.bars[index - 20:index]) / 20 * volume:
                    return False
        return True

    def signal(self, index, state):
        """1 to go long, -1 to go short, 0 for no entry. Both at once cancel out."""
        at = self.bars[index]["t"] + INTERVAL[BASE]
        gates = STRATEGY.get("logicGates") or []
        gate = next((g for g in gates if g["operator"] == "WEIGHTED_SCORE"), None) or next((g for g in gates if g["operator"] == "ANY_TRUE"), None)
        go_long, go_short = (self.all_hold(self.side(d).get("entryConditions") or [], at, state, gate, True) for d in (1, -1))
        if go_long == go_short or not self.filters_pass(index, at):
            return 0
        return 1 if go_long else -1

    def exits(self, index, state, direction):
        at = self.bars[index]["t"] + INTERVAL[BASE]
        return self.all_hold(self.side(direction).get("exitConditions") or [], at, state)

    def atr(self, index, period):
        key = ("atr", period)
        if key not in self.cache:
            self.cache[key] = atr(*([b[k] for b in self.bars] for k in "hlc"), period)
        return NAN if index < period - 1 else self.cache[key][index]


# ---------------------------------------------------------------- paper account

def resolve_risk(price, direction, size):
    """Turns ATR and R distances into percentages of the fill price. None when a stop cannot be placed."""
    risk = dict(RISK)
    distances = [RISK.get(k) for k in ("stopLossAtrMultiple", "takeProfitAtrMultiple", "trailingStopAtrMultiple")]
    if any(d is not None for d in distances) and not (math.isfinite(size) and size > 0):
        return None
    stop, target, trail = (None if d is None else d * size / price * 100 for d in distances)
    liquidation = 100 / max(1, LEVERAGE)
    if stop is not None:
        if not 0 < stop < liquidation: return None
        risk["stopLossPercentage"] = stop
    if trail is not None:
        if not 0 < trail < (100 if risk.get("stopLossPercentage") else liquidation): return None
        risk["trailingStopPercentage"] = trail
    if target is not None:
        risk["takeProfitPercentage"] = target
    if RISK.get("takeProfitRMultiple") is not None:
        if not risk.get("stopLossPercentage"): return None
        risk["takeProfitPercentage"] = RISK["takeProfitRMultiple"] * risk["stopLossPercentage"]
    goal = risk.get("takeProfitPercentage")
    if goal is not None and not (goal > 0 and (direction == 1 or goal < 100)):
        return None
    return risk


def position_quantity(risk, equity, price):
    kind, amount = ACTION.get("quantityType") or "PERCENT_OF_ACCOUNT", ACTION.get("quantityValue", 10)
    per_trade = risk.get("riskPerTradePct")
    if kind == "VOLATILITY_RISK_PCT":
        per_trade = min(amount, per_trade) if per_trade is not None else amount
    limit = math.inf
    if per_trade is not None:
        if not risk.get("stopLossPercentage"): return 0
        limit = equity * per_trade / risk["stopLossPercentage"]
    notional = equity * amount / 100 * LEVERAGE
    if kind in ("FIXED_USD", "USD_VALUE"): notional = amount
    if kind == "SHARES": notional = amount * price
    if kind == "VOLATILITY_RISK_PCT": notional = limit
    if kind == "KELLY_CRITERION": notional = equity * min(1, amount) * risk.get("kellyFraction", 1) * LEVERAGE
    return max(0, min(notional, equity * LEVERAGE, risk.get("maxPositionSizeUSD", math.inf), limit)) / price


class PaperTrader:
    """Fills orders on closed candles with the same order of events as the AlgoRush backtester."""

    def __init__(self, capital, log=print):
        self.cash, self.log, self.trades, self.open, self.pending, self.last_trade_at = capital, log, [], None, None, None
        self.start, self.day, self.day_peak = capital, None, capital
        self.day_halt = self.halt = False
        self.losses = 0
        self.targets = sorted(RISK.get("takeProfitLadder") or [], key=lambda t: t["targetPercentage"])
        self.limit = ACTION.get("orderType") == "LIMIT"

    def equity(self, price):
        if not self.open: return self.cash
        p = self.open
        return max(0, self.cash + max(-p["entry"] * p["qty"] / LEVERAGE, (price - p["entry"]) * p["qty"] * p["side"]))

    def mark(self, price, at):
        equity, day = self.equity(price), at // DAY
        if day != self.day:
            self.day, self.day_peak, self.day_halt = day, equity, False
        self.day_peak = max(self.day_peak, equity)
        daily, total = RISK.get("maxDailyDrawdownPct"), RISK.get("maxPortfolioLossPct")
        self.day_halt = self.day_halt or (daily is not None and equity <= self.day_peak * (1 - daily / 100))
        self.halt = self.halt or (total is not None and equity <= self.start * (1 - total / 100))

    def may_enter(self):
        return not self.day_halt and not self.halt and self.losses < RISK.get("maxConsecutiveLosses", math.inf)

    def enter(self, at, price, side, size):
        entry = price if self.limit else price * (1 + side * SLIPPAGE)
        risk = resolve_risk(entry, side, size)
        qty = position_quantity(risk, self.cash, entry) if risk else 0
        if not qty > 0:
            self.log(f"{stamp(at)} signal skipped, the stop or size cannot be placed")
            return
        self.open = {"side": side, "risk": risk, "entry": entry, "qty": qty, "size": qty, "at": at, "best": entry, "tier": 0,
                     "even": False, "trail": risk.get("trailingStopPercentage"), "pnl": 0.0}
        self.last_trade_at = at

        def level(pct, sign):
            return f"{entry * (1 + sign * side * pct / 100):.8g}" if pct else "none"
        goals = ", ".join(level(t["targetPercentage"], 1) for t in self.targets) or level(risk.get("takeProfitPercentage"), 1)
        self.log(f"{stamp(at)} {'LONG' if side == 1 else 'SHORT'} {qty:.8g} at {entry:.8g}, stop {level(risk.get('stopLossPercentage'), -1)}, target {goals}")

    def leave(self, at, price, qty, reason):
        p = self.open
        qty = min(qty, p["qty"])
        exit_price = price * (1 - p["side"] * SLIPPAGE)
        fee = qty * (p["entry"] * (min(FEE, 0.0002) if self.limit else FEE) + exit_price * FEE)
        pnl = max(-p["entry"] * qty / LEVERAGE - fee, (exit_price - p["entry"]) * qty * p["side"] - fee)
        self.cash = max(0, self.cash + pnl)
        p["qty"] -= qty
        p["pnl"] += pnl
        self.last_trade_at = at
        self.trades.append({"side": p["side"], "entry": p["entry"], "exit": exit_price, "qty": qty, "pnl": pnl, "reason": reason, "at": at})
        self.log(f"{stamp(at)} {reason} {qty:.8g} at {exit_price:.8g}, result {pnl:+.2f}, balance {self.cash:.2f}")
        if p["qty"] <= p["size"] * 1e-12:
            self.losses = self.losses + 1 if p["pnl"] < 0 else 0
            self.open = None

    def advance(self, favorable, tier=None):
        p = self.open
        side, trigger = p["side"], p["risk"].get("breakEvenTriggerPct")
        if (favorable - p["best"]) * side > 0:
            p["best"] = favorable
        if trigger is not None and (favorable - p["entry"] * (1 + side * trigger / 100)) * side >= -1e-10:
            p["even"] = True
        if tier:
            p["tier"] += 1
            p["even"] = p["even"] or bool(tier.get("moveToBreakEven"))
            p["trail"] = tier.get("trailingStopPct") or p["trail"]

    def step(self, rules, index):
        bar = rules.bars[index]
        at = bar["t"] + INTERVAL[BASE]
        side = self.open["side"] if self.open else PRIMARY
        adverse, favorable = (bar["l"], bar["h"]) if side == 1 else (bar["h"], bar["l"])
        self.mark(bar["o"], bar["t"])
        if not self.may_enter():
            self.pending = None
        if self.pending and (adverse - self.pending[0]) * side <= 0:
            price, size = self.pending
            fill = bar["o"] if (bar["o"] - price) * side < 0 else price
            self.enter(bar["t"], fill, side, size)
            if (bar["o"] - price) * side > 0:
                favorable = bar["c"] if (bar["c"] - fill) * side > 0 else fill
            self.pending = None
        if self.open and (self.day_halt or self.halt):
            self.leave(bar["t"], bar["o"], self.open["qty"], "RISK_LIMIT")
        if self.open:  # when one candle holds both the stop and the target, the stop counts
            p = self.open
            stop = p["risk"].get("stopLossPercentage")
            levels = [(p["entry"] if p["even"] else p["entry"] * (1 - side * stop / 100) if stop else None, "STOP_LOSS"),
                      (p["best"] * (1 - side * p["trail"] / 100) if p["trail"] else None, "TRAILING_STOP"),
                      (p["entry"] * (1 - side / LEVERAGE), "LIQUIDATION")]
            hit = [x for x in levels if x[0] is not None and (adverse - x[0]) * side <= 1e-10]
            if hit:
                level, reason = max(hit, key=lambda x: x[0] * side)
                self.leave(at, bar["o"] if (bar["o"] - level) * side < 0 else level, p["qty"], reason)
        while self.open and self.open["tier"] < len(self.targets):
            tier = self.targets[self.open["tier"]]
            level = self.open["entry"] * (1 + side * tier["targetPercentage"] / 100)
            if (favorable - level) * side < -1e-10:
                break
            self.advance(level, tier)
            self.leave(at, level, self.open["size"] * tier["allocationPercentage"] / 100, "TAKE_PROFIT")
        if self.open and not self.targets and self.open["risk"].get("takeProfitPercentage"):
            level = self.open["entry"] * (1 + side * self.open["risk"]["takeProfitPercentage"] / 100)
            if (favorable - level) * side >= -1e-10:
                self.leave(at, level, self.open["qty"], "TAKE_PROFIT")
        self.mark(bar["c"], at)
        if self.open:
            self.advance(favorable)
            state = {"entered_at": self.open["at"], "last_trade_at": self.last_trade_at}
            reverse = bool(OPPOSITE) and rules.signal(index, state) == -side
            if self.day_halt or self.halt:
                self.leave(at, bar["c"], self.open["qty"], "RISK_LIMIT")
            elif reverse or rules.exits(index, state, side):
                self.leave(at, bar["c"], self.open["qty"], "SIGNAL_EXIT")
                self.mark(bar["c"], at)
                if reverse and self.may_enter():
                    self.enter(at, bar["c"], -side, rules.atr(index, RISK.get("atrPeriod", 14)))
        elif not self.pending and self.may_enter():
            signal = rules.signal(index, {"last_trade_at": self.last_trade_at})
            size = rules.atr(index, RISK.get("atrPeriod", 14))
            if signal and self.limit:
                self.pending = (bar["c"] * (1 - signal * max(0, ACTION.get("limitPriceOffsetPct", 0)) / 100), size)
                self.log(f"{stamp(at)} limit order waiting at {self.pending[0]:.8g}")
            elif signal:
                self.enter(at, bar["c"], signal, size)


def stamp(at):
    return datetime.fromtimestamp(at / 1000, timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


# ---------------------------------------------------------------- live candles

def timeframes():
    found = {BASE}
    for side in (STRATEGY, OPPOSITE or {}):
        for rule in (side.get("entryConditions") or []) + (side.get("exitConditions") or []):
            found.update(o["timeframe"] for o in (rule["left"], rule["right"]) if isinstance(o, dict) and o.get("timeframe"))
    return found


def closed_candles(exchange, symbol, frame):
    now = exchange.milliseconds()
    rows = exchange.fetch_ohlcv(symbol, frame, limit=1000)
    return [dict(zip("tohlcv", row)) for row in rows if row[0] + INTERVAL[frame] <= now]


def main():
    import ccxt  # pip install ccxt
    exchange = ccxt.binance({"enableRateLimit": True})
    symbol = STRATEGY["instruments"][0]["symbol"]
    trader, done = PaperTrader(CAPITAL), None
    print(f"Paper trading {STRATEGY['name']} on {symbol} {BASE}. No orders are sent.")
    while True:
        try:
            frames = {name: closed_candles(exchange, symbol, name) for name in timeframes()}
            rules, bars = Rules(frames), frames[BASE]
            if done is None:
                done = bars[-1]["t"]  # history only warms up the indicators
            for index, bar in enumerate(bars):
                if bar["t"] > done:
                    trader.step(rules, index)
                    done = bar["t"]
        except ccxt.NetworkError as error:
            print("Market data unavailable, retrying:", error)
        time.sleep(15)


if __name__ == "__main__":
    main()
`
