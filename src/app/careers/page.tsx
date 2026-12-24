"use client"

import * as React from "react"
import { Briefcase } from "lucide-react"
import { BackButton } from "@/components/ui/BackButton"

export default function CareersPage() {
  return (
    <div className="min-h-screen bg-white pt-2 pb-32">
      
      {/* Navigation Bar Area */}
      <div className="mx-auto max-w-[1200px] px-6 py-6 flex items-center justify-between">
        <BackButton />
        <div className="flex items-center gap-2 rounded-full border border-blue-200 bg-blue-50 px-3.5 py-1.5 text-xs font-bold uppercase tracking-widest text-blue-700 shadow-sm">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500"></span>
          </span>
          5 Open Roles Available
        </div>
      </div>

      {/* Hero Section */}
      <section className="mx-auto max-w-[950px] px-6 py-16 text-center">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold uppercase tracking-widest mb-6">
          <Briefcase className="h-3.5 w-3.5 text-emerald-600" />
          Careers at AlgoText.ai
        </div>
        
        <h1 className="mb-6 text-5xl font-extrabold text-gray-900 md:text-7xl tracking-tight">
          Build the infrastructure <br className="hidden md:block" />
          powering <span className="text-transparent bg-clip-text bg-gradient-to-r from-blue-600 to-emerald-500">next-gen quantitative finance</span>.
        </h1>
        
        <p className="text-xl text-gray-600 leading-relaxed mb-10 max-w-3xl mx-auto">
          We build tools that let anyone describe a trading strategy, see its exact rules and test it on real market data.
        </p>

        {/* Company Quick Metrics */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 max-w-3xl mx-auto p-6 rounded-3xl bg-gray-50 border border-gray-200/80 shadow-sm">
          <div>
            <div className="text-2xl font-extrabold text-gray-900 font-mono">10</div>
            <div className="text-xs text-gray-500 font-semibold uppercase tracking-wider mt-0.5">Chart Timeframes</div>
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900 font-mono">$100K</div>
            <div className="text-xs text-gray-500 font-semibold uppercase tracking-wider mt-0.5">Paper Balance</div>
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900 font-mono">10</div>
            <div className="text-xs text-gray-500 font-semibold uppercase tracking-wider mt-0.5">Connected Venues</div>
          </div>
          <div>
            <div className="text-2xl font-extrabold text-gray-900 font-mono">100%</div>
            <div className="text-xs text-gray-500 font-semibold uppercase tracking-wider mt-0.5">Remote Global</div>
          </div>
        </div>
      </section>

      {/* Open Roles Section */}
      <section id="open-roles" className="mx-auto max-w-[1000px] px-6 py-20 border-t border-gray-100 text-center">
        <h2 className="text-3xl md:text-4xl font-extrabold text-gray-900 mb-4 tracking-tight">Open Positions</h2>
        <p className="text-gray-600 max-w-xl mx-auto text-lg">There are no open positions right now. New roles will be listed here.</p>
      </section>

    </div>
  )
}
