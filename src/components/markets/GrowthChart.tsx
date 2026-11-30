"use client"

import * as React from "react"
import { AreaChart, Area, Tooltip, ResponsiveContainer } from "recharts"

import type { MarketQuote } from '@/lib/prices/marketQuote'

export function GrowthChart({ quotes }: { quotes?: Record<string, MarketQuote> }) {
  const [mounted, setMounted] = React.useState(false)
  const [history, setHistory] = React.useState<{ asOf: number; date: string; value: number }[]>([])

  React.useEffect(() => setMounted(true), [])
  React.useEffect(() => {
    const values = Object.values(quotes ?? {})
    if (values.length === 0) return
    const asOf = Math.max(...values.map(quote => quote.asOf))
    const advancing = values.filter(quote => quote.change24h > 0).length
    setHistory(previous => (previous.at(-1)?.asOf ?? 0) >= asOf ? previous : [...previous.slice(-59), {
      asOf,
      date: new Date(asOf).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      value: Math.round(100 * advancing / values.length),
    }])
  }, [quotes])

  if (!mounted) {
    return <div className="h-full w-full bg-bg-elevated/50 rounded-md animate-pulse" />
  }

  return (
    <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={100}>
      <AreaChart data={history}>
        <defs>
          <linearGradient id="colorValue" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#3B82F6" stopOpacity={0.3}/>
            <stop offset="95%" stopColor="#3B82F6" stopOpacity={0}/>
          </linearGradient>
        </defs>
        <Tooltip
          labelFormatter={(_, payload) => payload[0]?.payload?.date ?? ''}
          formatter={value => [`${value}%`, 'Pairs up over 24h']}
          contentStyle={{ backgroundColor: 'var(--color-bg-elevated)', border: '1px solid var(--color-bg-border)', borderRadius: '6px' }}
          itemStyle={{ color: '#F8FAFC' }}
        />
        <Area type="linear" dataKey="value" stroke="#3B82F6" fillOpacity={1} fill="url(#colorValue)" dot={history.length === 1} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  )
}
