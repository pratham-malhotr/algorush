import type { RiskParameters, StrategyDSL, TakeProfitTarget } from '../types/strategy';

/** Whether a stop loss is set, as a percentage or as an ATR distance. */
export function hasStopLoss(risk: RiskParameters): boolean {
  return !!(risk.stopLossPercentage || risk.stopLossAtrMultiple);
}

export function usesAtrRisk(risk: RiskParameters): boolean {
  return risk.stopLossAtrMultiple !== undefined || risk.takeProfitAtrMultiple !== undefined || risk.trailingStopAtrMultiple !== undefined;
}

/**
 * Turns ATR and R distances into percentages of the fill price, fixed for the position's life.
 * Returns nothing when a distance is unknown or cannot be reached, in which case there is no entry.
 */
export function resolveRisk(risk: RiskParameters, { atr, price, direction, leverage }: { atr: number; price: number; direction: 1 | -1; leverage: number }): RiskParameters | undefined {
  const { stopLossAtrMultiple, takeProfitAtrMultiple, trailingStopAtrMultiple, takeProfitRMultiple, ...fixed } = risk;
  if (!usesAtrRisk(risk) && takeProfitRMultiple === undefined) return fixed;
  if (usesAtrRisk(risk) && !(Number.isFinite(atr) && atr > 0 && price > 0)) return;
  const percent = (multiple: number) => multiple * atr / price * 100;
  const resolved: RiskParameters = { ...fixed };
  const liquidation = 100 / Math.max(1, leverage);
  if (stopLossAtrMultiple !== undefined) {
    resolved.stopLossPercentage = percent(stopLossAtrMultiple);
    if (!(resolved.stopLossPercentage > 0 && resolved.stopLossPercentage < liquidation)) return;
  }
  if (trailingStopAtrMultiple !== undefined) {
    resolved.trailingStopPercentage = percent(trailingStopAtrMultiple);
    // On its own a trailing stop is also the first stop, so it has to sit inside the liquidation price.
    if (!(resolved.trailingStopPercentage > 0 && resolved.trailingStopPercentage < (resolved.stopLossPercentage ? 100 : liquidation))) return;
  }
  if (takeProfitAtrMultiple !== undefined) resolved.takeProfitPercentage = percent(takeProfitAtrMultiple);
  if (takeProfitRMultiple !== undefined) {
    if (!resolved.stopLossPercentage) return;
    resolved.takeProfitPercentage = takeProfitRMultiple * resolved.stopLossPercentage;
  }
  const target = resolved.takeProfitPercentage;
  if (target !== undefined && !(target > 0 && (direction === 1 || target < 100))) return;
  return resolved;
}

export function simulationRiskError(strategy: StrategyDSL): string | undefined {
  const risk = strategy.riskParameters;
  const shorts = strategy.action.type === 'SELL' || !!strategy.oppositeSide;
  if ((risk.stopLossPercentage !== undefined && risk.stopLossAtrMultiple !== undefined) ||
      (risk.trailingStopPercentage !== undefined && risk.trailingStopAtrMultiple !== undefined)) {
    return 'The stop is set both as a percentage and as an ATR distance. Which one should it use?';
  }
  if ([risk.takeProfitPercentage, risk.takeProfitAtrMultiple, risk.takeProfitRMultiple].filter(value => value !== undefined).length > 1 ||
      (risk.takeProfitLadder?.length && (risk.takeProfitAtrMultiple !== undefined || risk.takeProfitRMultiple !== undefined))) {
    return 'The profit target is set in more than one way. Should it use a percentage, an ATR distance, a multiple of the stop, or staged targets?';
  }
  if ([risk.stopLossAtrMultiple, risk.takeProfitAtrMultiple, risk.trailingStopAtrMultiple, risk.takeProfitRMultiple]
      .some(value => value !== undefined && !(value > 0 && value <= 100))) {
    return 'Use ATR and risk-reward multiples above 0 and up to 100.';
  }
  if (risk.atrPeriod !== undefined && (!Number.isInteger(risk.atrPeriod) || risk.atrPeriod < 1 || risk.atrPeriod > 500)) {
    return 'Use a whole number from 1 to 500 candles for the ATR period.';
  }
  if (risk.takeProfitRMultiple !== undefined && !hasStopLoss(risk)) {
    return 'A target set as a multiple of the risk needs a stop loss. Where should the stop go?';
  }
  const percentages = [risk.riskPerTradePct, risk.maxDailyDrawdownPct, risk.maxPortfolioLossPct];
  const shortTargets = shorts ? [risk.takeProfitPercentage, risk.breakEvenTriggerPct] : [];
  const priceMoves = [risk.stopLossPercentage, risk.trailingStopPercentage, ...shortTargets];
  if (percentages.some(value => value !== undefined && (value <= 0 || value > 100)) ||
      priceMoves.some(value => value !== undefined && (value <= 0 || value >= 100)) ||
      [risk.maxPositionSizeUSD, risk.takeProfitPercentage, risk.breakEvenTriggerPct].some(value => value !== undefined && value <= 0)) {
    return 'Use positive dollar and percentage limits that yield attainable prices. Account risk percentages may be up to 100%.';
  }
  if (risk.maxConsecutiveLosses !== undefined && (!Number.isInteger(risk.maxConsecutiveLosses) || risk.maxConsecutiveLosses < 1)) {
    return 'Set the consecutive loss limit to a positive whole number.';
  }
  if (risk.riskPerTradePct !== undefined && !hasStopLoss(risk)) return 'Per-trade risk sizing needs a stop loss.';
  const targets = profitTargets(risk);
  if (targets.some((target, index) => target.targetPercentage <= 0 ||
      (shorts && target.targetPercentage >= 100) ||
      target.allocationPercentage <= 0 ||
      (target.trailingStopPct !== undefined && (target.trailingStopPct <= 0 || target.trailingStopPct >= 100)) ||
      (index > 0 && target.targetPercentage === targets[index - 1].targetPercentage)) ||
      targets.reduce((total, target) => total + target.allocationPercentage, 0) > 100 + 1e-9) {
    return 'Use distinct positive take-profit targets, with allocations totaling at most 100% and trailing stops below 100%.';
  }
}

export function calculatePositionSize(strategy: StrategyDSL, cash: number, equity: number, price: number, leverage: number) {
  const { quantityType = 'PERCENT_OF_ACCOUNT', quantityValue = 10 } = strategy.action;
  const risk = strategy.riskParameters;
  const riskPerTrade = quantityType === 'VOLATILITY_RISK_PCT'
    ? Math.min(quantityValue, risk.riskPerTradePct ?? Infinity)
    : risk.riskPerTradePct;
  if (riskPerTrade !== undefined && !(risk.stopLossPercentage && risk.stopLossPercentage > 0)) return;

  const riskLimit = riskPerTrade !== undefined && risk.stopLossPercentage
    ? equity * riskPerTrade / risk.stopLossPercentage
    : Infinity;
  let notional = equity * quantityValue / 100 * leverage;
  if (quantityType === 'FIXED_USD' || quantityType === 'USD_VALUE') notional = quantityValue;
  if (quantityType === 'SHARES') notional = quantityValue * price;
  if (quantityType === 'VOLATILITY_RISK_PCT') notional = riskLimit;
  if (quantityType === 'KELLY_CRITERION') notional = equity * Math.min(1, quantityValue) * (risk.kellyFraction ?? 1) * leverage;
  notional = Math.min(notional, cash * leverage, risk.maxPositionSizeUSD ?? Infinity, riskLimit);
  if (!(notional > 0 && price > 0 && leverage >= 1) || !Number.isFinite(notional)) return;
  return { qty: notional / price, margin: notional / leverage };
}

export interface PositionProtection {
  bestPrice: number;
  nextTarget: number;
  breakEven: boolean;
  trailingPct?: number;
}

export function profitTargets(risk: RiskParameters): TakeProfitTarget[] {
  return [...(risk.takeProfitLadder ?? [])].sort((a, b) => a.targetPercentage - b.targetPercentage);
}

export function priceAtGain(entry: number, direction: 1 | -1, percentage: number) {
  return entry * (1 + direction * percentage / 100);
}

export function adverseExit(protection: PositionProtection, risk: RiskParameters, entry: number, direction: 1 | -1, leverage: number, adverse: number) {
  const stop = protection.breakEven ? entry : risk.stopLossPercentage
    ? priceAtGain(entry, direction, -risk.stopLossPercentage)
    : undefined;
  const trailing = protection.trailingPct
    ? priceAtGain(protection.bestPrice, direction, -protection.trailingPct)
    : undefined;
  const liquidated = leverage >= 1 ? priceAtGain(entry, direction, -100 / leverage) : undefined;
  const candidates = [
    { level: stop, reason: 'STOP_LOSS' },
    { level: trailing, reason: 'TRAILING_STOP' },
    { level: liquidated, reason: 'LIQUIDATION' },
  ] as const;
  // The first crossed level is the one nearest the favorable side of the price path.
  return candidates.filter(({ level }) => level !== undefined && (adverse - level) * direction <= 1e-10)
    .sort((a, b) => (b.level! - a.level!) * direction)[0];
}

export function advanceProtection(protection: PositionProtection, risk: RiskParameters, entry: number, direction: 1 | -1, favorable: number, target?: TakeProfitTarget): PositionProtection {
  return {
    bestPrice: (favorable - protection.bestPrice) * direction > 0 ? favorable : protection.bestPrice,
    nextTarget: protection.nextTarget + Number(!!target),
    breakEven: protection.breakEven || !!target?.moveToBreakEven ||
      (risk.breakEvenTriggerPct !== undefined && (favorable - priceAtGain(entry, direction, risk.breakEvenTriggerPct)) * direction >= -1e-10),
    trailingPct: target?.trailingStopPct ?? protection.trailingPct,
  };
}

export interface AccountRiskState {
  startEquity: number;
  day: number;
  dailyPeak: number;
  dailyHalt: boolean;
  portfolioHalt: boolean;
  consecutiveLosses: number;
}

export function markAccountRisk(previous: AccountRiskState | undefined, risk: RiskParameters, equity: number, at: number): AccountRiskState {
  const day = Math.floor(at / 86_400_000);
  const startEquity = previous?.startEquity ?? equity;
  const sameDay = previous?.day === day;
  const dailyPeak = sameDay ? Math.max(equity, previous.dailyPeak) : equity;
  return {
    startEquity, day, dailyPeak,
    dailyHalt: !!(sameDay && previous.dailyHalt) ||
      (risk.maxDailyDrawdownPct !== undefined && equity <= dailyPeak * (1 - risk.maxDailyDrawdownPct / 100)),
    portfolioHalt: (previous?.portfolioHalt ?? false) ||
      (risk.maxPortfolioLossPct !== undefined && equity <= startEquity * (1 - risk.maxPortfolioLossPct / 100)),
    consecutiveLosses: previous?.consecutiveLosses ?? 0,
  };
}

export function riskAllowsEntry(state: AccountRiskState, risk: RiskParameters): boolean {
  return !state.dailyHalt && !state.portfolioHalt && state.consecutiveLosses < (risk.maxConsecutiveLosses ?? Infinity);
}
