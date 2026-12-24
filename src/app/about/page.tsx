"use client"

import * as React from "react"
import { motion } from "framer-motion"
import { Activity, Globe, Shield, Zap, Cpu, Award, Users, CheckCircle2, Lock, ArrowRight, Building2 } from "lucide-react"
import { BackButton } from "@/components/ui/BackButton"

const STATS = [
  { value: "$100K", label: "Paper Trading Balance" },
  { value: "10", label: "Chart Timeframes" },
  { value: "10", label: "Exchanges You Can Connect" },
  { value: "100%", label: "Read-Only Exchange Access" }
]

export default function AboutPage() {
  return (
    <div className="min-h-screen bg-white pt-2 pb-32">
      
      {/* Navigation Bar */}
      <div className="mx-auto max-w-[1200px] px-6 py-6">
        <BackButton />
      </div>

      {/* Hero Section */}
      <section className="mx-auto max-w-[950px] px-6 py-16 text-center">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-blue-50 border border-blue-200 text-blue-700 text-xs font-bold uppercase tracking-widest mb-6">
          <Building2 className="h-3.5 w-3.5 text-blue-600" />
          About AlgoText.ai
        </div>

        <h1 className="mb-6 text-5xl font-extrabold text-gray-900 md:text-7xl tracking-tight leading-tight">
          Democratizing <br className="hidden md:block" />
          <span className="text-transparent bg-clip-text bg-gradient-to-r from-blue-600 to-emerald-500">Quantitative Infrastructure</span>.
        </h1>
        
        <p className="text-xl text-gray-600 leading-relaxed mb-10 max-w-3xl mx-auto">
          Describe a trading strategy in plain language, see the exact rules, and test them on real market data without writing code.
        </p>

        {/* Company Quick Metrics */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 max-w-3xl mx-auto p-6 rounded-3xl bg-gray-50 border border-gray-200/80 shadow-sm">
          {STATS.map((stat, i) => (
            <div key={i}>
              <div className="text-2xl font-extrabold text-gray-900 font-mono">{stat.value}</div>
              <div className="text-xs text-gray-500 font-semibold uppercase tracking-wider mt-0.5">{stat.label}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Our Mission & Engineering Foundation */}
      <section className="mx-auto max-w-[1200px] px-6 py-20 border-t border-gray-100">
        <div className="grid gap-12 lg:grid-cols-2 items-center">
          
          {/* Left Decorative Architecture Diagram */}
          <div className="relative h-[480px] w-full rounded-3xl overflow-hidden border border-gray-200 bg-gradient-to-br from-gray-900 via-gray-950 to-gray-900 p-8 text-white shadow-2xl flex flex-col justify-between">
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <div className="flex items-center gap-2">
                <div className="h-3 w-3 rounded-full bg-red-500" />
                <div className="h-3 w-3 rounded-full bg-yellow-500" />
                <div className="h-3 w-3 rounded-full bg-emerald-500" />
              </div>
              <span className="text-xs font-mono text-gray-400">How a strategy runs</span>
            </div>

            <div className="space-y-4 my-auto">
              <div className="p-4 rounded-2xl bg-white/5 border border-white/10 backdrop-blur-sm flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Cpu className="h-5 w-5 text-blue-400" />
                  <span className="text-sm font-mono text-gray-200">Text to exact rules</span>
                </div>
                <span className="text-xs font-mono text-emerald-400">1</span>
              </div>

              <div className="p-4 rounded-2xl bg-white/5 border border-white/10 backdrop-blur-sm flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Activity className="h-5 w-5 text-emerald-400" />
                  <span className="text-sm font-mono text-gray-200">Backtest on real candles</span>
                </div>
                <span className="text-xs font-mono text-emerald-400">2</span>
              </div>

              <div className="p-4 rounded-2xl bg-white/5 border border-white/10 backdrop-blur-sm flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Lock className="h-5 w-5 text-purple-400" />
                  <span className="text-sm font-mono text-gray-200">Paper or testnet trading</span>
                </div>
                <span className="text-xs font-mono text-emerald-400">3</span>
              </div>
            </div>

            <div className="flex items-center justify-between pt-4 border-t border-white/10 text-xs font-mono text-gray-400">
              <span>No real-money trading yet</span>
              <span className="text-emerald-400 font-bold">We never hold funds</span>
            </div>
          </div>

          {/* Right Narrative */}
          <div className="space-y-6 text-gray-600 leading-relaxed text-base">
            <span className="text-xs font-bold uppercase tracking-widest text-blue-600 block">Our Core Philosophy</span>
            <h2 className="text-3xl md:text-4xl font-extrabold text-gray-900 tracking-tight leading-snug">
              Clear rules first, then evidence, then trading.
            </h2>
            <p>
              AlgoText was founded on a simple conviction: if a trader can describe an edge in plain language or visual block logic, they should be able to test it on real market data and watch it run before risking anything.
            </p>
            <p>
              Language models help to read what you mean. They never place a trade: the engine runs only the rules you can see, the same way in a backtest and in paper trading.
            </p>

            <div className="pt-4 grid grid-cols-2 gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-gray-900 text-sm">Non-Custodial First</h4>
                  <p className="text-xs text-gray-500">Your keys are encrypted, and we never ask for withdrawal permission.</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-gray-900 text-sm">No Cut of Your Trades</h4>
                  <p className="text-xs text-gray-500">No volume charges and no share of profits.</p>
                </div>
              </div>
            </div>
          </div>

        </div>
      </section>

      {/* Call to Action */}
      <section className="mx-auto max-w-[1000px] px-6 py-12">
        <div className="rounded-3xl bg-gradient-to-r from-gray-900 via-gray-800 to-gray-900 text-white p-10 text-center shadow-2xl flex flex-col items-center">
          <h3 className="text-3xl font-extrabold text-white mb-3">Ready to Build Your Quantitative Edge?</h3>
          <p className="text-gray-300 text-base max-w-xl mb-8">
            Describe a strategy, check its rules and test it on real market data. It is free.
          </p>
          <a 
            href="/builder" 
            className="px-8 py-4 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-base shadow-xl shadow-blue-500/30 transition-all hover:scale-105 flex items-center gap-2"
          >
            Launch Visual Builder Canvas <ArrowRight className="h-5 w-5" />
          </a>
        </div>
      </section>

    </div>
  )
}
