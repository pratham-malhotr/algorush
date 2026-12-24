import * as React from "react"
import { useBuilderStore } from "@/store/useBuilderStore"
import { candleIndicators } from "@/lib/backtester/engine"
import { defaultSource, indicatorParameters, indicatorSettings, usesSource } from "@/lib/backtester/indicators"
import { conditionRole, conditionRoleLabel, conditionRoles } from "@/lib/builder/strategyGraph"
import { PriceSourceSchema, TimeframeSchema, type Condition, type Indicator, type IndicatorType, type RiskParameters } from "@/lib/types/strategy"

const labelClass = "text-[12px] text-text-secondary font-bold"
const fieldClass = "h-9 w-full rounded border border-bg-border bg-bg-base px-2 text-[13px] text-text-primary outline-none focus:border-accent-blue"
const smallFieldClass = "h-8 w-full rounded border border-bg-border bg-bg-base px-2 text-[12px] text-text-primary outline-none"

const parameterNames: Record<string, string> = {
  period: 'Period', multiplier: 'Multiplier', fast: 'Fast Period', slow: 'Slow Period', signal: 'Signal Period', conversion: 'Conversion Period',
  base: 'Base Period', spanB: 'Span B Period', displacement: 'Displacement', smoothK: '%K Smoothing', smoothD: '%D Smoothing',
  stochPeriod: 'Stochastic Period', lookback: 'Lookback', step: 'Step', max: 'Maximum Step',
}

const indicatorGroups: { label: string; types: IndicatorType[] }[] = [
  { label: 'Price & Averages', types: ['PRICE', 'SMA', 'EMA', 'WMA', 'HMA', 'DEMA', 'TEMA', 'VWAP', 'SESSION_VWAP', 'HIGHEST', 'LOWEST', 'CHANGE_PCT'] },
  { label: 'Momentum', types: ['RSI', 'MACD', 'MACD_SIGNAL', 'MACD_HISTOGRAM', 'STOCHASTIC_K', 'STOCHASTIC_D', 'STOCH_RSI_K', 'STOCH_RSI_D', 'CCI', 'WILLIAMS_R', 'MFI', 'RSI_DIVERGENCE'] },
  { label: 'Trend', types: ['SUPERTREND', 'ADX', 'PLUS_DI', 'MINUS_DI', 'AROON_UP', 'AROON_DOWN', 'PSAR', 'SLOPE', 'CHOPPINESS', 'ICHIMOKU_TENKAN', 'ICHIMOKU_KIJUN', 'ICHIMOKU_SENKOU_A', 'ICHIMOKU_SENKOU_B'] },
  { label: 'Volatility & Channels', types: ['BOLLINGER_UPPER', 'BOLLINGER_MIDDLE', 'BOLLINGER_LOWER', 'BOLLINGER_WIDTH', 'BOLLINGER_PERCENT_B', 'BOLLINGER_WIDTH_PERCENTILE', 'KELTNER_UPPER', 'KELTNER_MIDDLE', 'KELTNER_LOWER', 'DONCHIAN_HIGH', 'DONCHIAN_MIDDLE', 'DONCHIAN_LOW', 'CHANDELIER_LONG', 'CHANDELIER_SHORT', 'ATR', 'ATR_PERCENT', 'ATR_PERCENTILE', 'ZSCORE'] },
  { label: 'Volume', types: ['VOLUME', 'VOLUME_SMA', 'OBV', 'CMF'] },
  { label: 'Candle Patterns (1 = found)', types: ['BULLISH_ENGULFING', 'BEARISH_ENGULFING', 'HAMMER', 'SHOOTING_STAR', 'INSIDE_BAR'] },
  { label: 'Time (seconds)', types: ['TIME_SINCE_ENTRY', 'TIME_SINCE_LAST_TRADE'] },
]

function OptionalNumber({ label, value, onChange, step = '0.1', placeholder }: {
  label: string; value: number | undefined; onChange: (value: number | undefined) => void; step?: string; placeholder?: string
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className={labelClass}>{label}</label>
      <input
        type="number"
        step={step}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        placeholder={placeholder}
        className={fieldClass}
      />
    </div>
  )
}

function OperandProperties({ title, operand, onChange }: { title: string; operand: Indicator; onChange: (operand: Indicator) => void }) {
  const baseTimeframe = useBuilderStore(state => state.timeframe)
  const isTimer = operand.type.startsWith('TIME_SINCE_')
  const known = candleIndicators.has(operand.type)
  const settings = indicatorSettings(operand)
  const parameters = operand.parameters ?? {}

  // Optional fields leave the rule when they go back to their default.
  const update = (changes: Partial<Indicator>) =>
    onChange(Object.fromEntries(Object.entries({ ...operand, ...changes }).filter(([, value]) => value !== undefined)) as Indicator)

  function changeType(type: IndicatorType) {
    const allowed = new Set<string>(['factor', ...indicatorParameters(type)])
    const kept = Object.entries(parameters).filter(([key]) => allowed.has(key) && !type.startsWith('TIME_SINCE_'))
    update({
      type, parameters: kept.length ? Object.fromEntries(kept) : undefined,
      ...(type.startsWith('TIME_SINCE_') ? { timeframe: undefined, source: undefined, offset: undefined } : {}),
      ...(usesSource(type) ? {} : { source: undefined }),
    })
  }

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label className={labelClass}>{title}</label>
        <select value={operand.type} onChange={(e) => changeType(e.target.value as IndicatorType)} className={fieldClass}>
          {!known && <option value={operand.type}>{operand.type.replaceAll('_', ' ')} (not testable on candles)</option>}
          {indicatorGroups.map(group => (
            <optgroup key={group.label} label={group.label}>
              {group.types.map(type => <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>)}
            </optgroup>
          ))}
        </select>
      </div>

      {!isTimer && (
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] text-text-secondary font-bold">Timeframe</label>
            <select
              value={operand.timeframe ?? ''}
              onChange={(e) => update({ timeframe: TimeframeSchema.safeParse(e.target.value).data })}
              className={smallFieldClass}
            >
              <option value="">Strategy ({baseTimeframe})</option>
              {TimeframeSchema.options.map(frame => <option key={frame} value={frame}>{frame}</option>)}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] text-text-secondary font-bold">Lookback Shift</label>
            <input
              type="number"
              min={0}
              max={100}
              value={operand.offset ?? 0}
              onChange={(e) => update({ offset: Number(e.target.value) || undefined })}
              className={smallFieldClass}
            />
          </div>
        </div>
      )}

      {known && usesSource(operand.type) && (
        <div className="flex flex-col gap-1.5">
          <label className="text-[11px] text-text-secondary font-bold">Price Source</label>
          <select
            value={operand.source ?? ''}
            onChange={(e) => update({ source: PriceSourceSchema.safeParse(e.target.value).data })}
            className={smallFieldClass}
          >
            <option value="">Default ({defaultSource(operand.type)})</option>
            {PriceSourceSchema.options.map(source => <option key={source} value={source}>{source}</option>)}
          </select>
        </div>
      )}

      {known && !isTimer && (
        <div className="grid grid-cols-2 gap-2">
          {[...indicatorParameters(operand.type), 'factor' as const].map(key => (
            <div key={key} className="flex flex-col gap-1.5">
              <label className="text-[11px] text-text-secondary font-bold">{key === 'factor' ? 'Multiply By' : parameterNames[key]}</label>
              <input
                type="number"
                step={['multiplier', 'factor'].includes(key) ? '0.1' : ['step', 'max'].includes(key) ? '0.01' : '1'}
                value={parameters[key] ?? ''}
                placeholder={String(key === 'factor' ? 1 : settings[key])}
                onChange={(e) => {
                  const { [key]: _, ...rest } = parameters
                  const next = e.target.value === '' ? rest : { ...parameters, [key]: Number(e.target.value) }
                  update({ parameters: Object.keys(next).length ? next : undefined })
                }}
                className={smallFieldClass}
              />
            </div>
          ))}
        </div>
      )}
    </>
  )
}

export function NodePropertiesPanel() {
  const { nodes, selectedNodeId, updateNodeData, setSelectedNodeId } = useBuilderStore()

  const selectedNode = nodes.find(n => n.id === selectedNodeId);

  if (!selectedNode) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center text-text-tertiary">
        <p className="text-[13px]">Select a node on the canvas to configure its properties.</p>
      </div>
    );
  }

  const handleUpdate = (updates: any) => {
    updateNodeData(selectedNode.id, updates);
  }

  return (
    <div className="flex h-full w-full flex-col p-5">
      <div className="flex items-center justify-between mb-6">
        <h3 className="text-[16px] font-bold text-text-primary">Node Properties</h3>
        <button 
          onClick={() => setSelectedNodeId(null)}
          className="text-[12px] text-accent-blue hover:underline"
        >
          Close
        </button>
      </div>

      {selectedNode.type === 'conditionNode' && (
        <ConditionProperties key={selectedNode.id} data={selectedNode.data} onChange={handleUpdate} />
      )}
      {selectedNode.type === 'logicGateNode' && (
        <LogicGateProperties key={selectedNode.id} data={selectedNode.data} onChange={handleUpdate} />
      )}
      {selectedNode.type === 'filterNode' && (
        <FilterProperties key={selectedNode.id} data={selectedNode.data} onChange={handleUpdate} />
      )}
      {selectedNode.type === 'takeProfitLadderNode' && (
        <TakeProfitLadderProperties key={selectedNode.id} data={selectedNode.data} onChange={handleUpdate} />
      )}
      {selectedNode.type === 'webhookNode' && (
        <WebhookProperties key={selectedNode.id} data={selectedNode.data} onChange={handleUpdate} />
      )}
      {selectedNode.type === 'executeNode' && (
        <ExecuteProperties key={selectedNode.id} data={selectedNode.data} onChange={handleUpdate} />
      )}
      {selectedNode.type === 'riskNode' && (
        <RiskProperties key={selectedNode.id} data={selectedNode.data} onChange={handleUpdate} />
      )}
      {selectedNode.type === 'triggerNode' && (
        <div className="text-[13px] text-text-secondary">
          Trigger nodes run continuously on new market data.
        </div>
      )}
    </div>
  )
}

function ConditionProperties({ data, onChange }: { data: any, onChange: (data: any) => void }) {
  const side = useBuilderStore(state => state.strategyDSL?.action.type)
  const isScored = useBuilderStore(state => !!state.strategyDSL?.logicGates?.some(gate => gate.operator === 'WEIGHTED_SCORE'))
  const rule: Condition = data.dslCondition || { id: '', left: { type: 'PRICE' }, comparator: 'GREATER_THAN', right: 0 }
  const role = conditionRole(data.category)
  const { left, right } = rule
  const update = (changes: Partial<Condition>) =>
    onChange({ dslCondition: Object.fromEntries(Object.entries({ ...rule, ...changes }).filter(([key, value]) => value !== undefined && !(key === 'id' && !value))) })

  return (
    <div className="flex flex-col gap-4">
      {/* Category Role Selector */}
      <div className="flex flex-col gap-1.5">
        <label className="text-[11px] text-text-secondary font-bold">Condition Purpose</label>
        <select 
          value={role}
          onChange={(e) => onChange({ category: e.target.value })}
          className="h-8 w-full rounded border border-bg-border bg-bg-base px-2 text-[12px] font-bold text-accent-blue outline-none cursor-pointer"
        >
          {conditionRoles.map(option => <option key={option} value={option}>{conditionRoleLabel(option, side, true)}</option>)}
        </select>
      </div>

      <OperandProperties title="Left Indicator" operand={left} onChange={(operand) => update({ left: operand })} />

      {/* Comparator */}
      <div className="flex flex-col gap-1.5">
        <label className={labelClass}>Comparator</label>
        <select 
          value={rule.comparator}
          onChange={(e) => update({ comparator: e.target.value as Condition['comparator'] })}
          className={fieldClass}
        >
          <option value="GREATER_THAN">Greater Than {'>'}</option>
          <option value="GREATER_THAN_OR_EQUAL">At Least {'≥'}</option>
          <option value="LESS_THAN">Less Than {'<'}</option>
          <option value="LESS_THAN_OR_EQUAL">At Most {'≤'}</option>
          <option value="EQUAL">Equal To {'=='}</option>
          <option value="CROSSES_ABOVE">Crosses Above</option>
          <option value="CROSSES_BELOW">Crosses Below</option>
        </select>
      </div>

      {/* Right Target Type Toggle */}
      <div className="flex flex-col gap-1.5">
        <label className={labelClass}>Right Target</label>
        <div className="flex rounded bg-bg-elevated p-1 border border-bg-border">
          <button 
            type="button"
            onClick={() => typeof right === 'object' && update({ right: 0 })}
            className={`flex-1 text-[12px] font-semibold py-1 rounded transition-colors ${typeof right !== 'object' ? 'bg-accent-blue text-white' : 'text-text-secondary hover:text-text-primary'}`}
          >
            Value / Number
          </button>
          <button 
            type="button"
            onClick={() => typeof right !== 'object' && update({ right: { type: 'EMA', parameters: { period: 200 } } })}
            className={`flex-1 text-[12px] font-semibold py-1 rounded transition-colors ${typeof right === 'object' ? 'bg-accent-blue text-white' : 'text-text-secondary hover:text-text-primary'}`}
          >
            Secondary Indicator
          </button>
        </div>
      </div>

      {typeof right !== 'object' ? (
        <div className="flex flex-col gap-1.5">
          <label className={labelClass}>Threshold Value</label>
          <input 
            type="number"
            step="any"
            value={right}
            onChange={(e) => update({ right: Number(e.target.value) })}
            className={fieldClass}
          />
        </div>
      ) : (
        <OperandProperties title="Right Indicator" operand={right} onChange={(operand) => update({ right: operand })} />
      )}

      {/* Logical Operator */}
      <div className="flex flex-col gap-1.5">
        <label className={labelClass}>Logical Gate (Next Block)</label>
        <select 
          value={rule.logicalOperator || 'AND'}
          onChange={(e) => update({ logicalOperator: e.target.value as 'AND' | 'OR' })}
          className={fieldClass}
        >
          <option value="AND">AND (Both conditions required)</option>
          <option value="OR">OR (Either condition triggers)</option>
        </select>
      </div>

      {(isScored || rule.required) && role.includes('ENTRY') && (
        <label className="flex items-center gap-2 text-[11px] text-text-secondary cursor-pointer">
          <input
            type="checkbox"
            checked={!!rule.required}
            onChange={(e) => update({ required: e.target.checked || undefined })}
            className="rounded accent-emerald-500"
          />
          <span>Must hold, and does not count toward the score</span>
        </label>
      )}
    </div>
  );
}

function ExecuteProperties({ data, onChange }: { data: any, onChange: (data: any) => void }) {
  const dsl = data.dslAction || { type: 'BUY', orderType: 'MARKET', quantityType: 'PERCENT_OF_ACCOUNT', quantityValue: 50 };
  const isTwoSided = useBuilderStore(state => !!state.strategyDSL?.oppositeSide)
  
  const updateDSL = (field: string, value: any) => {
    const updated = { ...dsl, [field]: value }
    if (value === undefined) delete updated[field]
    if (field === 'orderType' && value !== 'LIMIT') delete updated.limitPriceOffsetPct
    if (field === 'orderType' && value === 'LIMIT') updated.limitPriceOffsetPct ??= 0.1
    onChange({ dslAction: updated });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] text-text-secondary font-bold">Action Type</label>
        <select 
          value={dsl.type}
          onChange={(e) => updateDSL('type', e.target.value)}
          className="h-9 w-full rounded border border-bg-border bg-bg-base px-2 text-[13px] text-text-primary outline-none"
        >
          <option value="BUY">BUY (Long){isTwoSided ? ' + opposite rules short' : ''}</option>
          <option value="SELL">SELL (Short){isTwoSided ? ' + opposite rules long' : ''}</option>
          <option value="CLOSE_POSITION">CLOSE POSITION</option>
        </select>
      </div>

      {dsl.type !== 'CLOSE_POSITION' && (
        <>
          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] text-text-secondary font-bold">Order Execution Type</label>
            <select 
              value={dsl.orderType || 'MARKET'}
              onChange={(e) => updateDSL('orderType', e.target.value)}
              className="h-9 w-full rounded border border-bg-border bg-bg-base px-2 text-[13px] text-text-primary outline-none"
            >
              <option value="MARKET">Market Order</option>
              <option value="LIMIT">Limit Order</option>
              {!['MARKET', 'LIMIT', undefined].includes(dsl.orderType) && <option value={dsl.orderType}>{dsl.orderType.replaceAll('_', ' ')} (not testable)</option>}
            </select>
          </div>

          {dsl.orderType === 'LIMIT' && (
            <OptionalNumber label="Limit Offset From Close (%)" value={dsl.limitPriceOffsetPct} onChange={(value) => updateDSL('limitPriceOffsetPct', value)} />
          )}

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] text-text-secondary font-bold">Position Sizing Model</label>
            <select 
              value={dsl.quantityType || 'PERCENT_OF_ACCOUNT'}
              onChange={(e) => updateDSL('quantityType', e.target.value)}
              className="h-9 w-full rounded border border-bg-border bg-bg-base px-2 text-[13px] text-text-primary outline-none"
            >
              <option value="PERCENT_OF_ACCOUNT">Fixed Account % Allocation</option>
              <option value="VOLATILITY_RISK_PCT">Volatility Risk % per Trade</option>
              {dsl.quantityType === 'KELLY_CRITERION' && <option value="KELLY_CRITERION">Kelly Criterion Optimal Sizing</option>}
              <option value={dsl.quantityType === 'USD_VALUE' ? 'USD_VALUE' : 'FIXED_USD'}>Fixed USD Amount ($)</option>
              <option value="SHARES">Fixed Units</option>
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] text-text-secondary font-bold">Size Value ({['USD_VALUE', 'FIXED_USD'].includes(dsl.quantityType) ? '$' : dsl.quantityType === 'SHARES' ? 'units' : dsl.quantityType === 'KELLY_CRITERION' ? 'fraction' : '%'})</label>
            <input 
              type="number" 
              step="any"
              value={dsl.quantityValue ?? ''}
              onChange={(e) => updateDSL('quantityValue', e.target.value === '' ? undefined : Number(e.target.value))}
              className={fieldClass}
            />
          </div>

          <OptionalNumber label="Leverage (x)" step="1" value={dsl.leverage} onChange={(value) => updateDSL('leverage', value)} placeholder="1" />
        </>
      )}
    </div>
  );
}

type RiskUnit = { key: keyof RiskParameters; label: string; placeholder: string }

const stopUnits: RiskUnit[] = [
  { key: 'stopLossPercentage', label: '% of price', placeholder: 'e.g. 2.5' },
  { key: 'stopLossAtrMultiple', label: '× ATR', placeholder: 'e.g. 1.5' },
]
const targetUnits: RiskUnit[] = [
  { key: 'takeProfitPercentage', label: '% of price', placeholder: 'e.g. 6.0' },
  { key: 'takeProfitAtrMultiple', label: '× ATR', placeholder: 'e.g. 3' },
  { key: 'takeProfitRMultiple', label: '× stop distance (R)', placeholder: 'e.g. 2' },
]
const trailingUnits: RiskUnit[] = [
  { key: 'trailingStopPercentage', label: '% of price', placeholder: 'e.g. 1.5' },
  { key: 'trailingStopAtrMultiple', label: '× ATR', placeholder: 'e.g. 3' },
]

function RiskDistance({ label, units, risk, onChange }: {
  label: string; units: RiskUnit[]; risk: RiskParameters; onChange: (changes: Partial<RiskParameters>) => void
}) {
  const [emptyUnit, setEmptyUnit] = React.useState(units[0].key)
  const unit = units.find(({ key }) => risk[key] !== undefined) ?? units.find(({ key }) => key === emptyUnit)!
  const value = risk[unit.key] as number | undefined
  // Only one unit may be set, so the others are cleared with every change.
  const write = (key: keyof RiskParameters, next: number | undefined) =>
    onChange({ ...Object.fromEntries(units.map(option => [option.key, undefined])), [key]: next })

  return (
    <div className="flex flex-col gap-1.5">
      <label className={labelClass}>{label}</label>
      <div className="grid grid-cols-2 gap-2">
        <input
          type="number"
          step="0.1"
          value={value ?? ''}
          onChange={(e) => write(unit.key, e.target.value === '' ? undefined : Number(e.target.value))}
          placeholder={unit.placeholder}
          className={fieldClass}
        />
        <select
          value={unit.key}
          onChange={(e) => {
            const key = e.target.value as keyof RiskParameters
            setEmptyUnit(key)
            // A number means something else in another unit, so it is not carried over.
            if (value !== undefined) write(key, undefined)
          }}
          className={fieldClass}
        >
          {units.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
        </select>
      </div>
    </div>
  )
}

function RiskProperties({ data, onChange }: { data: any, onChange: (data: any) => void }) {
  const risk: RiskParameters = data.dslRisk || {}
  const update = (changes: Partial<RiskParameters>) =>
    onChange({ dslRisk: Object.fromEntries(Object.entries({ ...risk, ...changes }).filter(([, value]) => value !== undefined)) })
  const usesAtr = [risk.stopLossAtrMultiple, risk.takeProfitAtrMultiple, risk.trailingStopAtrMultiple].some(value => value !== undefined)

  return (
    <div className="flex flex-col gap-4">
      <RiskDistance label="Stop Loss" units={stopUnits} risk={risk} onChange={update} />
      <RiskDistance label="Take Profit" units={targetUnits} risk={risk} onChange={update} />
      <RiskDistance label="Trailing Stop Loss" units={trailingUnits} risk={risk} onChange={update} />
      {(usesAtr || risk.atrPeriod !== undefined) && (
        <OptionalNumber label="ATR Period (candles)" step="1" value={risk.atrPeriod} onChange={(value) => update({ atrPeriod: value })} placeholder="14" />
      )}
      <OptionalNumber label="Risk Per Trade (% Account)" value={risk.riskPerTradePct} onChange={(value) => update({ riskPerTradePct: value })} placeholder="e.g. 1.0" />
      <OptionalNumber label="Move Stop to Break-Even At (%)" value={risk.breakEvenTriggerPct} onChange={(value) => update({ breakEvenTriggerPct: value })} placeholder="e.g. 1.0" />
      <OptionalNumber label="Max Position Size ($)" step="any" value={risk.maxPositionSizeUSD} onChange={(value) => update({ maxPositionSizeUSD: value })} placeholder="e.g. 5000" />
      <OptionalNumber label="Max Daily Drawdown Limit (%)" step="0.5" value={risk.maxDailyDrawdownPct} onChange={(value) => update({ maxDailyDrawdownPct: value })} placeholder="e.g. 5.0" />
      <OptionalNumber label="Max Account Loss (%)" step="0.5" value={risk.maxPortfolioLossPct} onChange={(value) => update({ maxPortfolioLossPct: value })} placeholder="e.g. 20" />
      <OptionalNumber label="Stop After Losses in a Row" step="1" value={risk.maxConsecutiveLosses} onChange={(value) => update({ maxConsecutiveLosses: value })} placeholder="e.g. 4" />
    </div>
  );
}

function LogicGateProperties({ data, onChange }: { data: any, onChange: (data: any) => void }) {
  const gate = data.dslGate || { operator: 'ALL_TRUE', threshold: 2 };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] text-text-secondary font-bold">Confluence Logic Operator</label>
        <select 
          value={gate.operator || 'ALL_TRUE'}
          onChange={(e) => onChange({ dslGate: { ...gate, operator: e.target.value } })}
          className="h-9 w-full rounded border border-bg-border bg-bg-base px-2 text-[13px] text-text-primary outline-none"
        >
          <option value="ALL_TRUE">ALL_TRUE (Conjunction AND - All branch conditions required)</option>
          <option value="ANY_TRUE">ANY_TRUE (Disjunction OR - Any branch condition fires)</option>
          <option value="WEIGHTED_SCORE">WEIGHTED_SCORE (Required rules plus a minimum number of the others)</option>
        </select>
      </div>

      {gate.operator === 'WEIGHTED_SCORE' && (
        <div className="flex flex-col gap-1.5">
          <label className="text-[12px] text-text-secondary font-bold">Minimum Score Threshold</label>
          <input 
            type="number"
            min={1}
            value={gate.threshold || 2}
            onChange={(e) => onChange({ dslGate: { ...gate, threshold: Number(e.target.value) } })}
            className="h-9 w-full rounded border border-bg-border bg-bg-base px-2 text-[13px] text-text-primary outline-none focus:border-accent-blue"
          />
        </div>
      )}
    </div>
  );
}

function FilterProperties({ data, onChange }: { data: any, onChange: (data: any) => void }) {
  const filter = data.dslFilter || {};
  const update = (changes: Record<string, unknown>) =>
    onChange({ dslFilter: Object.fromEntries(Object.entries({ ...filter, ...changes }).filter(([, value]) => value !== undefined)) })
  const days: number[] = filter.daysOfWeek ?? []

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] text-text-secondary font-bold">Active Trading Sessions</label>
        <div className="grid grid-cols-2 gap-2 text-[12px]">
          {['NEW_YORK', 'LONDON', 'TOKYO', 'SYDNEY', 'OVERLAP'].map((sess) => {
            const hasSess = filter.sessions?.includes(sess);
            return (
              <button
                key={sess}
                type="button"
                onClick={() => {
                  const updated = hasSess 
                    ? filter.sessions.filter((s: string) => s !== sess)
                    : [...(filter.sessions || []), sess];
                  onChange({ dslFilter: { ...filter, sessions: updated } });
                }}
                className={`py-1.5 px-2 rounded-lg border text-center font-semibold transition-all ${
                  hasSess 
                    ? 'border-teal-500 bg-teal-500/20 text-teal-300' 
                    : 'border-bg-border bg-bg-base text-text-secondary'
                }`}
              >
                {sess}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className={labelClass}>Trading Days (UTC)</label>
        <div className="grid grid-cols-7 gap-1 text-[11px]">
          {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((name, index) => {
            const day = index + 1
            const active = days.includes(day)
            return (
              <button
                key={name}
                type="button"
                onClick={() => {
                  const next = active ? days.filter(value => value !== day) : [...days, day].sort()
                  update({ daysOfWeek: next.length ? next : undefined })
                }}
                className={`py-1.5 rounded-lg border text-center font-semibold transition-all ${
                  active ? 'border-teal-500 bg-teal-500/20 text-teal-300' : 'border-bg-border bg-bg-base text-text-secondary'
                }`}
              >
                {name}
              </button>
            )
          })}
        </div>
      </div>

      <OptionalNumber label="Minimum Volatility (ATR %)" value={filter.minVolatilityATR} onChange={(value) => update({ minVolatilityATR: value })} placeholder="e.g. 0.5" />
      <OptionalNumber label="Maximum Volatility (ATR %)" value={filter.maxVolatilityATR} onChange={(value) => update({ maxVolatilityATR: value })} placeholder="e.g. 4" />
      <OptionalNumber label="Minimum Volume (× 20-Bar Average)" value={filter.volumeFilterMinSMA} onChange={(value) => update({ volumeFilterMinSMA: value })} placeholder="e.g. 1.5" />
    </div>
  );
}

function TakeProfitLadderProperties({ data, onChange }: { data: any, onChange: (data: any) => void }) {
  const ladder = Array.isArray(data.dslLadder) ? data.dslLadder : [
    { targetPercentage: 2.5, allocationPercentage: 50, moveToBreakEven: true },
    { targetPercentage: 5.0, allocationPercentage: 30 },
    { targetPercentage: 8.0, allocationPercentage: 20, trailingStopPct: 1.5 }
  ];

  const updateTier = (idx: number, field: string, value: any) => {
    const updated = [...ladder];
    updated[idx] = { ...updated[idx], [field]: value };
    onChange({ dslLadder: updated });
  };

  return (
    <div className="flex flex-col gap-4">
      <span className="text-[12px] text-text-secondary font-bold">Staged Take Profit Targets</span>
      {ladder.map((tier: any, idx: number) => (
        <div key={idx} className="p-3 rounded-xl border border-bg-border bg-bg-base flex flex-col gap-2">
          <div className="flex items-center justify-between text-[11px] font-bold text-emerald-400">
            <span>Tier {idx + 1} Target</span>
            <span>Alloc: {tier.allocationPercentage}%</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] text-text-tertiary">Target Gain (%)</label>
              <input 
                type="number"
                step="0.1"
                value={tier.targetPercentage}
                onChange={(e) => updateTier(idx, 'targetPercentage', Number(e.target.value))}
                className="h-8 w-full rounded border border-bg-border bg-bg-surface px-2 text-[12px] text-text-primary"
              />
            </div>
            <div>
              <label className="text-[10px] text-text-tertiary">Position % Exit</label>
              <input 
                type="number"
                value={tier.allocationPercentage}
                onChange={(e) => updateTier(idx, 'allocationPercentage', Number(e.target.value))}
                className="h-8 w-full rounded border border-bg-border bg-bg-surface px-2 text-[12px] text-text-primary"
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-[11px] text-text-secondary cursor-pointer mt-1">
            <input 
              type="checkbox"
              checked={!!tier.moveToBreakEven}
              onChange={(e) => updateTier(idx, 'moveToBreakEven', e.target.checked)}
              className="rounded accent-emerald-500"
            />
            <span>Move Stop Loss to Break-Even on Hit</span>
          </label>
          <div>
            <label className="text-[10px] text-text-tertiary">Then Trail the Rest By (%)</label>
            <input
              type="number"
              step="0.1"
              value={tier.trailingStopPct ?? ''}
              onChange={(e) => {
                const { trailingStopPct: _, ...rest } = tier
                onChange({ dslLadder: ladder.map((item: any, index: number) => index !== idx ? item : e.target.value === '' ? rest : { ...tier, trailingStopPct: Number(e.target.value) }) })
              }}
              className="h-8 w-full rounded border border-bg-border bg-bg-surface px-2 text-[12px] text-text-primary"
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function WebhookProperties({ data, onChange }: { data: any, onChange: (data: any) => void }) {
  const webhook = data.dslWebhook || { channel: 'DISCORD', url: '', triggerEvents: ['ORDER_FILLED', 'SL_HIT', 'TP_HIT'] };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] text-text-secondary font-bold">Alert Channel</label>
        <select 
          value={webhook.channel || 'DISCORD'}
          onChange={(e) => onChange({ dslWebhook: { ...webhook, channel: e.target.value } })}
          className="h-9 w-full rounded border border-bg-border bg-bg-base px-2 text-[13px] text-text-primary outline-none"
        >
          <option value="DISCORD">Discord Webhook</option>
          <option value="TELEGRAM">Telegram Bot API</option>
          <option value="CUSTOM_WEBHOOK">Custom REST Endpoint</option>
          <option value="SLACK">Slack Incoming Webhook</option>
        </select>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] text-text-secondary font-bold">Webhook URL / Bot Token</label>
        <input 
          type="text"
          value={webhook.url || ''}
          onChange={(e) => onChange({ dslWebhook: { ...webhook, url: e.target.value } })}
          placeholder="https://discord.com/api/webhooks/..."
          className="h-9 w-full rounded border border-bg-border bg-bg-base px-2 text-[12px] text-text-primary outline-none focus:border-accent-blue font-mono"
        />
      </div>
    </div>
  );
}

