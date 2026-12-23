"use client"
import * as React from 'react';
import { useAuthStore } from '@/store/useAuthStore';
import { formatMarketPrice } from '@/lib/prices/marketQuote'
import { usePaperTradingStore } from '@/store/usePaperTradingStore';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Activity, ShieldAlert, Zap, TrendingUp, Settings, Briefcase } from 'lucide-react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { toast } from 'sonner';

export default function DashboardPage() {
  const { user } = useAuthStore();
  const { balance, equityHistory, activeStrategies, trades, positions, currentPrices, haltAllTrading } = usePaperTradingStore();

  const totalEquity = equityHistory.length > 0 ? equityHistory[equityHistory.length - 1].value : balance;
  const pnl = totalEquity - 100000;
  const pnlPercent = (pnl / 100000) * 100;

  return (
    <div className="min-h-screen bg-bg-base text-text-primary flex flex-col">
      {/* Top Nav */}
      <header className="h-16 border-b border-bg-border bg-bg-surface flex items-center justify-between px-8">
        <div className="font-bold text-xl flex items-center gap-2">
          <Zap className="h-5 w-5 text-accent-blue" />
          AlgoText
        </div>
        <div className="flex items-center gap-6">
          <Link href="/builder" className="text-sm font-medium hover:text-accent-blue transition-colors">Build Strategy</Link>
          <Link href="/billing" className="text-sm font-medium hover:text-accent-blue transition-colors">Plan: {user?.plan ?? 'Free'}</Link>
          <Link href="/login" aria-label={user ? 'Your account' : 'Log in'} className="h-8 w-8 rounded-full bg-accent-blue flex items-center justify-center font-bold text-white">
            {(user?.name || 'Guest').charAt(0).toUpperCase()}
          </Link>
        </div>
      </header>

      <motion.main 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
        className="flex-1 p-8 max-w-7xl mx-auto w-full flex flex-col gap-8"
      >
        
        {/* Header Stats */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="bg-bg-surface border border-bg-border p-6 rounded-xl hover:shadow-[0_4px_20px_rgba(0,0,0,0.03)] transition-all">
            <div className="flex items-center justify-between text-sm text-text-secondary mb-1">
              <span>Total Account Value</span>
              <span className="flex items-center gap-1 text-[10.5px] font-bold text-accent-green uppercase">
                <span className="h-2 w-2 rounded-full bg-accent-green animate-ping" />
                {Object.keys(currentPrices).length ? 'Live Ticks' : 'Waiting for feed'}
              </span>
            </div>
            <div className="text-3xl font-mono font-bold text-text-primary transition-all duration-300">
              ${totalEquity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div className={`text-sm mt-2 flex items-center gap-1 font-mono font-bold ${pnl >= 0 ? 'text-accent-green' : 'text-accent-red'}`}>
              <TrendingUp className="h-4 w-4"/> {pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} ({pnl >= 0 ? '+' : ''}{pnlPercent.toFixed(2)}%)
            </div>
          </div>
          <div className="bg-bg-surface border border-bg-border p-6 rounded-xl hover:shadow-[0_4px_20px_rgba(0,0,0,0.03)] transition-all">
            <div className="text-sm text-text-secondary mb-1">Active Strategies</div>
            <div className="text-3xl font-mono font-bold">{activeStrategies.filter(s => s.status === 'RUNNING').length}</div>
            <div className="text-sm text-text-tertiary mt-2">Running Live Sandbox</div>
          </div>
          <div className="bg-bg-surface border border-bg-border p-6 rounded-xl hover:shadow-[0_4px_20px_rgba(0,0,0,0.03)] transition-all">
            <div className="text-sm text-text-secondary mb-1">Open Positions</div>
            <div className="text-3xl font-mono font-bold">{positions.length}</div>
            <div className="text-sm text-text-tertiary mt-2">Available Cash: ${balance.toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
          </div>
          <div className="bg-bg-surface border border-bg-border p-6 rounded-xl flex flex-col justify-center items-start hover:shadow-[0_4px_20px_rgba(0,0,0,0.03)] transition-all">
            <button 
              className="flex items-center gap-2 text-accent-red font-bold hover:bg-accent-red/10 px-4 py-2 rounded-lg border border-accent-red/30 transition-colors w-full justify-center"
              onClick={() => {
                haltAllTrading();
                toast.error(positions.length
                  ? 'Paper strategies stopped. Open positions will close on the next fresh market trade.'
                  : 'Paper strategies stopped.');
              }}
            >
              <ShieldAlert className="h-4 w-4" />
              EMERGENCY STOP (KILL)
            </button>
            <div className="text-xs text-text-tertiary mt-2 w-full text-center">Instantly closes all active positions</div>
          </div>
        </div>

        {/* Live Charts & Strategy Feeds */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          
          <div className="lg:col-span-2 bg-bg-surface border border-bg-border rounded-xl p-6 shadow-[0_8px_30px_rgba(0,0,0,0.04)]">
            <div className="flex items-center justify-between mb-6">
              <h3 className="font-bold text-lg">Live Equity Curve (Paper Trading Sandbox)</h3>
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-accent-green animate-pulse" />
                <span className="text-xs font-mono text-text-secondary">Updates every 2s</span>
              </div>
            </div>
            <div className="h-[300px]">
              <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={240}>
                <LineChart data={equityHistory}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-bg-border)" vertical={false} />
                  <XAxis dataKey="time" stroke="#475569" fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis stroke="#475569" fontSize={11} tickLine={false} axisLine={false} domain={['auto', 'auto']} tickFormatter={(v) => `$${v.toLocaleString()}`}/>
                  <Tooltip contentStyle={{ backgroundColor: 'var(--color-bg-elevated)', borderColor: 'var(--color-bg-border)' }} />
                  <Line type="monotone" dataKey="value" stroke="#3B82F6" strokeWidth={2.5} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-bg-surface border border-bg-border rounded-xl p-6 flex flex-col shadow-[0_8px_30px_rgba(0,0,0,0.04)]">
            <h3 className="font-bold text-lg mb-6 flex items-center justify-between">
              Active Strategies
              <Link href="/builder" className="text-sm text-accent-blue font-normal hover:underline">Create New</Link>
            </h3>
            
            <div className="flex flex-col gap-3 flex-1">
              {activeStrategies.length === 0 && <div className="text-sm text-text-tertiary">No active strategies.</div>}
              {activeStrategies.map((strat) => {
                const sym = strat.strategy.instruments?.[0]?.symbol || 'BTC/USDT';
                const livePrice = currentPrices[sym];
                const stratPnl = strat.pnl || 0;
                return (
                <div key={strat.id} className="p-3.5 border border-bg-border rounded-xl flex items-center justify-between hover:border-accent-blue/50 transition-all bg-bg-base/40">
                  <div>
                    <div className="font-semibold text-sm flex items-center gap-1.5">
                      <span>{strat.name}</span>
                      <span className="text-[11px] font-mono text-text-secondary">({sym})</span>
                    </div>
                    <div className={`text-xs mt-1 flex items-center gap-2 ${strat.status === 'RUNNING' ? 'text-accent-green' : 'text-text-tertiary'}`}>
                      <span className="font-semibold">{strat.status}</span>
                      <span>•</span>
                      <span>{strat.hasTriggeredEntry ? '🟢 In Position' : '🟡 Scanning Signals'}</span>
                    </div>
                    {livePrice && (
                      <div className="text-xs mt-1.5 text-text-secondary flex items-center gap-2 font-mono">
                        <span className="font-bold">{formatMarketPrice(livePrice, sym)}</span>
                        <span className={`text-[10px] font-bold px-1.5 py-0.2 rounded ${stratPnl >= 0 ? 'bg-accent-green/10 text-accent-green' : 'bg-accent-red/10 text-accent-red'}`}>
                          {stratPnl >= 0 ? '+' : ''}${stratPnl.toFixed(2)}
                        </span>
                      </div>
                    )}
                  </div>
                  <Settings className="h-4 w-4 text-text-secondary hover:text-text-primary cursor-pointer transition-colors" />
                </div>
                );
              })}
            </div>

            <div className="mt-6 border-t border-bg-border pt-4">
              <h4 className="text-sm font-semibold text-text-secondary mb-3 flex items-center justify-between">
                <span className="flex items-center gap-2"><Briefcase className="h-4 w-4" /> Open Positions ({positions.length})</span>
              </h4>
              <div className="text-xs flex flex-col gap-2 max-h-[140px] overflow-y-auto">
                {positions.length === 0 && <span className="text-text-tertiary">No open positions currently.</span>}
                {positions.map((p, i) => {
                  const isShort = p.side === 'SHORT';
                  const val = p.qty * p.currentPrice;
                  const posPnl = p.unrealizedPnl !== undefined ? p.unrealizedPnl : (isShort ? (p.avgPrice - p.currentPrice) * p.qty : val - (p.qty * p.avgPrice));
                  const pnlPct = p.avgPrice > 0 ? (posPnl / (p.qty * p.avgPrice)) * 100 : 0;
                  return (
                    <div key={i} className="flex justify-between items-center p-2.5 rounded-lg border border-bg-border bg-bg-base/60 font-mono">
                      <div className="flex flex-col">
                        <div className="font-bold flex items-center gap-1.5 text-[12px]">
                          <span className={`px-1 rounded text-[9.5px] font-bold ${isShort ? 'bg-accent-red/15 text-accent-red' : 'bg-accent-green/15 text-accent-green'}`}>
                            {isShort ? 'SHORT' : 'LONG'}
                          </span>
                          <span>{p.qty} {p.symbol}</span>
                        </div>
                        <span className="text-[10.5px] text-text-tertiary mt-0.5">Entry: {formatMarketPrice(p.avgPrice, p.symbol)} → {currentPrices[p.symbol] ? 'Now' : 'Last'}: {formatMarketPrice(p.currentPrice, p.symbol)}</span>
                      </div>
                      <div className="text-right">
                        <div className="font-bold">${val.toFixed(2)}</div>
                        <div className={`text-[11px] font-bold ${posPnl >= 0 ? 'text-accent-green' : 'text-accent-red'}`}>
                          {posPnl >= 0 ? '+' : ''}${posPnl.toFixed(2)} ({posPnl >= 0 ? '+' : ''}{pnlPct.toFixed(2)}%)
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="mt-6 border-t border-bg-border pt-4">
              <h4 className="text-sm font-semibold text-text-secondary mb-3 flex items-center gap-2"><Activity className="h-4 w-4" /> Live Execution Stream</h4>
              <div className="text-xs text-text-tertiary flex flex-col gap-2 max-h-[140px] overflow-y-auto">
                {trades.length === 0 && <span>No trades executed yet.</span>}
                {trades.slice(0, 5).map(t => (
                  <div key={t.id} className="flex justify-between items-center border-b border-bg-border/30 pb-1.5 font-mono">
                    <span className={`font-bold flex items-center gap-1 ${t.type === 'BUY' ? 'text-accent-green' : 'text-accent-red'}`}>
                      <span className="h-1.5 w-1.5 rounded-full bg-current" />
                      {t.type} {t.qty} {t.symbol} @ ${t.price.toFixed(2)}
                    </span>
                    <span className="text-[10px] text-text-tertiary">{new Date(t.time).toLocaleTimeString()}</span>
                  </div>
                ))}
              </div>
            </div>

          </div>
        </div>
      </motion.main>
    </div>
  );
}
