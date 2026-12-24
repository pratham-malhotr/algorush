"use client"

import * as React from "react"
import { motion } from "framer-motion"
import { BookOpen, Terminal, Activity, ChevronRight, Copy, Check, Layers, Info, AlertTriangle, Lightbulb, Lock, Zap, Shield, Coins, BarChart3, Clock, ArrowRight, Blocks, Cpu, Dna, Percent } from "lucide-react"
import { BackButton } from "@/components/ui/BackButton"

// --- Custom Documentation UI Components ---

function Callout({ type, title, children }: { type: 'info' | 'warning' | 'tip' | 'danger', title: string, children: React.ReactNode }) {
  const styles = {
    info: 'bg-blue-50/50 border-blue-200/60 text-blue-900',
    warning: 'bg-amber-50/50 border-amber-200/60 text-amber-900',
    tip: 'bg-emerald-50/50 border-emerald-200/60 text-emerald-900',
    danger: 'bg-red-50/50 border-red-200/60 text-red-900',
  }
  const icons = {
    info: <Info className="h-5 w-5 text-blue-500" />,
    warning: <AlertTriangle className="h-5 w-5 text-amber-500" />,
    tip: <Lightbulb className="h-5 w-5 text-emerald-500" />,
    danger: <Shield className="h-5 w-5 text-red-500" />
  }
  
  return (
    <div className={`my-6 flex gap-4 rounded-2xl border p-5 shadow-sm transition-all hover:shadow-md ${styles[type]}`}>
      <div className="shrink-0 mt-0.5">{icons[type]}</div>
      <div>
        <h5 className="font-bold mb-1.5 tracking-tight">{title}</h5>
        <div className="text-sm opacity-90 leading-relaxed space-y-2">{children}</div>
      </div>
    </div>
  )
}

function CodeBlock({ code, language = "json", title }: { code: string, language?: string, title?: string }) {
  const [copied, setCopied] = React.useState(false)
  
  const handleCopy = () => {
    navigator.clipboard.writeText(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="relative group rounded-2xl bg-[#0D1117] border border-white/10 overflow-hidden my-6 shadow-2xl shadow-black/20 transition-all hover:border-white/20">
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/5 bg-white/[0.02]">
        <div className="flex items-center gap-4">
          <div className="flex gap-1.5">
            <div className="h-3 w-3 rounded-full bg-[#FF5F56] shadow-sm" />
            <div className="h-3 w-3 rounded-full bg-[#FFBD2E] shadow-sm" />
            <div className="h-3 w-3 rounded-full bg-[#27C93F] shadow-sm" />
          </div>
          {title && <span className="text-xs font-mono text-gray-400 font-medium">{title}</span>}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs font-mono text-gray-500 uppercase tracking-wider">{language}</span>
          <button onClick={handleCopy} className="text-gray-400 hover:text-white transition-colors p-1 rounded-md hover:bg-white/10">
            {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
          </button>
        </div>
      </div>
      <div className="p-5 overflow-x-auto text-[13px] font-mono leading-relaxed text-gray-300 custom-scrollbar">
        <pre><code dangerouslySetInnerHTML={{
          __html: code
            .replace(/("[^"]*")/g, '<span class="text-emerald-300">$1</span>')
            .replace(/([0-9]+)/g, '<span class="text-amber-300">$1</span>')
            .replace(/(true|false|null)/g, '<span class="text-blue-400">$1</span>')
            .replace(/([a-zA-Z_]+)(?=:)/g, '<span class="text-purple-300">$1</span>')
            .replace(/#.*/g, '<span class="text-gray-500 italic">$&</span>')
            .replace(/\/\/.*/g, '<span class="text-gray-500 italic">$&</span>')
        }} /></pre>
      </div>
    </div>
  )
}

function NavMenuLink({ href, title, active, icon: Icon }: { href: string, title: string, active?: boolean, icon?: React.ElementType }) {
  return (
    <a 
      href={href} 
      className={`group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-all duration-200 ${
        active 
          ? "bg-blue-50 text-blue-700 font-semibold shadow-sm border border-blue-100/50" 
          : "text-gray-600 hover:bg-gray-50 hover:text-gray-900 border border-transparent"
      }`}
    >
      {Icon && <Icon className={`h-4 w-4 ${active ? 'text-blue-600' : 'text-gray-400 group-hover:text-gray-600'}`} />}
      <span>{title}</span>
      {active && (
        <motion.div layoutId="navIndicator" className="ml-auto w-1.5 h-1.5 rounded-full bg-blue-600" />
      )}
    </a>
  )
}

function FeatureGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 my-8">
      {children}
    </div>
  )
}

function FeatureCard({ icon: Icon, title, description }: { icon: React.ElementType, title: string, description: string }) {
  return (
    <div className="p-5 rounded-2xl border border-gray-200 bg-white shadow-sm hover:shadow-md transition-shadow">
      <div className="h-10 w-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mb-4">
        <Icon className="h-5 w-5" />
      </div>
      <h4 className="font-bold text-gray-900 mb-2">{title}</h4>
      <p className="text-sm text-gray-600 leading-relaxed">{description}</p>
    </div>
  )
}

const sections = [
  { group: 'Getting Started', items: [
    { id: 'architecture', title: 'How It Works', icon: Layers },
    { id: 'prompting', title: 'Writing a Strategy', icon: Terminal },
    { id: 'advanced-strategies', title: 'Advanced Rules', icon: Zap },
  ] },
  { group: 'Testing', items: [
    { id: 'backtesting', title: 'Backtesting', icon: Clock },
    { id: 'auto-optimizer', title: 'Optimizer', icon: Dna },
    { id: 'arbitrage-engine', title: 'Arbitrage Radar', icon: Percent },
  ] },
  { group: 'Trading', items: [
    { id: 'paper-trading', title: 'Paper Trading', icon: Activity },
    { id: 'testnet', title: 'Binance Testnet', icon: Coins },
    { id: 'risk-management', title: 'Risk Settings', icon: Shield },
  ] },
  { group: 'Reference', items: [
    { id: 'security', title: 'Security', icon: Lock },
    { id: 'limits', title: 'Limits', icon: BarChart3 },
    { id: 'faq', title: 'FAQ', icon: Info },
  ] },
]

const faqs = [
  { q: 'Can AlgoText trade my real money?', a: 'Not yet. Strategies run on a simulated account at live prices, or on Binance Spot Testnet with test funds. Connecting a real exchange account only reads your balance.' },
  { q: 'Do you hold my funds?', a: 'No. There is nothing to deposit. We never ask for withdrawal permission, and you should never grant it on a key you create.' },
  { q: 'Which markets can I use?', a: 'Strategies, backtests and paper trading use Binance Spot crypto pairs quoted in USDT, USDC or FDUSD. Stocks, forex, options and futures are not supported.' },
  { q: 'Why was my strategy refused?', a: 'The engine reads closed candles only and holds one position at a time. Grid bots, martingale, arbitrage, news and order-book signals cannot be expressed that way, so we say so and suggest the nearest version instead of building something else.' },
  { q: 'Will a good backtest make money?', a: 'Nobody can promise that. A backtest shows how rules would have behaved in the past. Markets change, and results on data the rules were tuned on are usually too good.' },
]

// --- Main Page ---

export default function DocsPage() {
  const [activeSection, setActiveSection] = React.useState("architecture")

  React.useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      // Find the intersecting entry with the largest intersection ratio
      let maxRatio = 0;
      let targetId = "";
      
      entries.forEach(entry => {
        if (entry.isIntersecting && entry.intersectionRatio > maxRatio) {
          maxRatio = entry.intersectionRatio;
          targetId = entry.target.id;
        }
      })
      
      if (targetId) {
        setActiveSection(targetId)
      }
    }, { rootMargin: "-10% 0px -80% 0px", threshold: [0, 0.25, 0.5, 0.75, 1] })
    
    document.querySelectorAll("section[id]").forEach(section => observer.observe(section))
    return () => observer.disconnect()
  }, [])

  return (
    <div className="min-h-screen bg-gray-50/30 selection:bg-blue-100 selection:text-blue-900">
      
      {/* Docs Header */}
      <div className="border-b border-gray-200 bg-white/80 backdrop-blur-xl sticky top-0 z-40 transition-all shadow-sm">
        <div className="mx-auto flex max-w-[1680px] flex-col md:flex-row items-start md:items-center justify-between px-6 py-4 md:py-5 gap-4">
          <div className="flex items-center gap-5">
            <BackButton />
            <div className="h-6 w-px bg-gray-200 hidden md:block"></div>
            <div className="flex items-center gap-3 group cursor-pointer">
              <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 flex items-center justify-center shadow-lg shadow-blue-500/20 group-hover:shadow-blue-500/40 transition-all">
                <BookOpen className="h-5 w-5 text-white" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-gray-900 tracking-tight">Platform Documentation</h1>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Paper and testnet trading</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Docs Layout (3 Columns) */}
      <div className="mx-auto flex max-w-[1680px] flex-col md:flex-row px-6 py-12 gap-8 lg:gap-14 relative">
        
        {/* Left Sidebar (Navigation) */}
        <aside className="hidden md:block w-[260px] shrink-0">
          <div className="sticky top-32 flex flex-col gap-8 pr-4 max-h-[calc(100vh-8rem)] overflow-y-auto custom-scrollbar">
            {sections.map(({ group, items }) => (
              <div key={group}>
                <h3 className="mb-3 px-3 text-[11px] font-bold uppercase tracking-widest text-gray-400">{group}</h3>
                <div className="flex flex-col gap-1">
                  {items.map(({ id, title, icon }) => <NavMenuLink key={id} href={`#${id}`} title={title} icon={icon} active={activeSection === id} />)}
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* Main Content Area */}
        <main className="flex-1 min-w-0 max-w-[1160px] 2xl:max-w-[1240px] pb-32">
          
          <section id="architecture" className="scroll-mt-32 mb-28">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">How It Works</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <p>You describe a strategy in plain language. AlgoText turns it into exact rules, shows them on a canvas, tests them on real Binance candles, and runs them on a simulated account or on Binance Spot Testnet.</p>
              <FeatureGrid>
                <FeatureCard icon={Cpu} title="Text becomes rules" description="Common wording is read by our own compiler. Unusual wording goes to an AI model, whose draft must pass the same checks before you see it." />
                <FeatureCard icon={Blocks} title="Rules you can read" description="Every rule, default and assumption is listed. If something in your text cannot be expressed, we ask or say so." />
              </FeatureGrid>
              <Callout type="info" title="AI never places a trade">A model can only suggest rules. The engine runs the rules you accept, the same way in a backtest and in paper trading.</Callout>
              <p>This is what a finished strategy looks like inside. You can export it from the builder.</p>
              <CodeBlock title="Strategy" language="json" code={`{
  "name": "BTC RSI dip",
  "instruments": [{ "symbol": "BTC/USDT", "assetClass": "CRYPTO" }],
  "timeframe": "1h",
  "entryConditions": [
    { "id": "entry-1", "left": { "type": "RSI", "parameters": { "period": 14 } }, "comparator": "CROSSES_ABOVE", "right": 30 }
  ],
  "action": { "type": "BUY", "orderType": "MARKET", "quantityType": "PERCENT_OF_ACCOUNT", "quantityValue": 10, "leverage": 1 },
  "riskParameters": { "stopLossAtrMultiple": 2, "takeProfitRMultiple": 3 }
}`} />
            </div>
          </section>

          <section id="prompting" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Writing a Strategy</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <p>Name the market, the timeframe, what opens the trade, and what closes it. Anything you leave out gets a default, and the default is shown to you.</p>
              <CodeBlock title="Examples" language="text" code={`Buy BTC when the 20 EMA crosses above the 50 EMA on 15m and RSI is below 60, stop loss 2%, take profit 6%
ETH 4h long and short with Supertrend, 3 ATR stop, risk 1% per trade
Buy SOL 1h when at least 3 of these are true: RSI under 40, MACD histogram positive, price above the 200 EMA, volume 1.5x average`} />
              <p>You can then change it in the chat: “make the stop 2 ATR”, “switch to ETH”, “also short it”. Only what you ask for changes.</p>
              <Callout type="tip" title="Check the rules before you run them">Everyday language can be read in more than one way. The canvas shows exactly what will run.</Callout>
            </div>
          </section>

          <section id="advanced-strategies" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Advanced Rules</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <ul className="list-disc space-y-2 pl-6">
                <li><strong>Several timeframes:</strong> trade on 15m while the 4h trend is up.</li>
                <li><strong>Long and short:</strong> one strategy can hold either side and reverse.</li>
                <li><strong>Scoring:</strong> enter when any three of five rules hold, with some rules required.</li>
                <li><strong>ATR distances:</strong> stops, targets and trailing stops that adapt to volatility.</li>
                <li><strong>Risk-based size:</strong> each trade is sized so that its stop loses a fixed share of the account.</li>
                <li><strong>Staged targets:</strong> close in parts and move the stop to break-even.</li>
                <li><strong>Filters:</strong> weekdays, trading sessions, volatility and volume.</li>
              </ul>
              <p>Over 60 indicators are available, including RSI, MACD, Bollinger Bands, Keltner Channels, Supertrend, Ichimoku, Donchian, ADX, Stochastic RSI, VWAP, Money Flow, divergence and candle patterns.</p>
              <Callout type="warning" title="Closed candles only">Signals are checked when a candle closes, never during it. A daily rule therefore reacts once a day.</Callout>
            </div>
          </section>

          <section id="backtesting" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Backtesting</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <p>Backtests use real, closed Binance Spot candles, up to 20,000 per timeframe. The result names the exact period that was tested.</p>
              <ul className="list-disc space-y-2 pl-6">
                <li>The default fee is 0.1% per side, the standard Binance Spot rate. You can change it.</li>
                <li>Slippage is added to every market order.</li>
                <li>When one candle touches both the stop and the target, the stop is assumed to come first.</li>
                <li>Limit orders fill only when a later candle reaches the price.</li>
              </ul>
              <Callout type="info" title="What a backtest cannot know">It sees the open, high, low and close of each candle, not every trade inside it. It also assumes that your order does not move the market.</Callout>
            </div>
          </section>

          <section id="auto-optimizer" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Optimizer</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <p>The optimizer tries different values for the numbers in your own strategy, such as periods, thresholds and stops. It searches on the first 70% of the history and then shows the result on the remaining 30%, which it never used.</p>
              <Callout type="warning" title="Trust the second number">If a strategy shines in the first part and fades in the second, the settings fit the past rather than the market.</Callout>
            </div>
          </section>

          <section id="arbitrage-engine" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Arbitrage Radar</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <p>The radar compares live quotes from Binance, Bybit, KuCoin, Gate.io, OKX and Kraken. Net results use each exchange’s published base fee and only the size quoted in its order book.</p>
              <p>Funding yields come from Binance and Bybit perpetuals and assume that the current rate holds. Fills on this page are simulated. No orders are sent, and transfer costs are not included.</p>
            </div>
          </section>

          <section id="paper-trading" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Paper Trading</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <p>A paper strategy trades a simulated $100,000 account at live Binance Spot prices, with a 0.1% fee on each side.</p>
              <ul className="list-disc space-y-2 pl-6">
                <li>Signed-in users: strategies run on our servers, so you can close the browser.</li>
                <li>Guests: strategies run in the open browser tab.</li>
              </ul>
            </div>
          </section>

          <section id="testnet" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Binance Testnet</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <p>Binance Spot Testnet is a copy of the exchange with test funds. A strategy can send real orders there without risking money.</p>
              <ul className="list-disc space-y-2 pl-6">
                <li>Create a free key at <code>testnet.binance.vision</code> with trading permission.</li>
                <li>Connect it as a Binance testnet account, then deploy your strategy to Binance Spot.</li>
                <li>Strategies must be long only and without leverage, because a spot account can sell only what it bought.</li>
                <li>To trade while AlgoText is closed, agree to store the testnet key. It is encrypted and deleted when the run ends.</li>
              </ul>
            </div>
          </section>

          <section id="risk-management" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Risk Settings</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <ul className="list-disc space-y-2 pl-6">
                <li><strong>Stop loss, target and trailing stop</strong> as a percentage or an ATR distance.</li>
                <li><strong>Risk per trade</strong> as a share of the account.</li>
                <li><strong>Daily loss limit</strong> that pauses new entries until the next UTC day.</li>
                <li><strong>Total loss limit</strong> that stops the strategy for good.</li>
                <li><strong>Losing streak limit</strong> that stops after a set number of losses in a row.</li>
              </ul>
              <p>The emergency stop on the dashboard ends every strategy and closes its simulated positions at the next market price.</p>
              <Callout type="warning" title="A stop is not a guarantee">Prices can jump past a stop. The loss can then be larger than planned, in simulation as in real markets.</Callout>
            </div>
          </section>

          <section id="security" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Security</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <ul className="list-disc space-y-2 pl-6">
                <li>Exchange keys are encrypted with AES-256-GCM and are sent to our server over HTTPS.</li>
                <li>A connected account is kept in an encrypted cookie for 12 hours, not in our database.</li>
                <li>The only keys we store are testnet keys for runs that you ask us to keep going. They are deleted when the run ends.</li>
                <li>Database rules keep each user’s strategies and accounts separate.</li>
                <li>You can reset your password by email, which signs you out everywhere.</li>
              </ul>
              <Callout type="danger" title="Protect your keys">Never give a key withdrawal permission, and use an IP allowlist where your exchange offers one. For a real account, a read-only key is enough.</Callout>
            </div>
          </section>

          <section id="limits" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Limits</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-6 leading-relaxed">
              <ul className="list-disc space-y-2 pl-6">
                <li>200 saved strategies</li>
                <li>20 paper strategies running at once</li>
                <li>5 testnet strategies running around the clock</li>
                <li>10,000 in quote currency for one testnet order</li>
                <li>A daily allowance of AI requests. After that, common wording still works without AI.</li>
              </ul>
              <p>There is no public API, Python SDK or webhook service yet. This page will describe them when they open.</p>
            </div>
          </section>

          <section id="faq" className="scroll-mt-32 mb-28 border-t border-gray-100 pt-16">
            <h2 className="mb-6 text-4xl md:text-5xl font-extrabold text-gray-900 tracking-tight">Frequently Asked Questions</h2>
            <div className="prose prose-lg max-w-none text-gray-600 space-y-8 mt-10">
              {faqs.map(({ q, a }) => (
                <div key={q} className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
                  <h4 className="font-bold text-gray-900 text-xl mb-3 flex items-center gap-2"><span className="text-blue-500">Q.</span> {q}</h4>
                  <p className="text-gray-600 leading-relaxed">{a}</p>
                </div>
              ))}
            </div>
          </section>

          {/* Footer Nav */}
          <div className="mt-16 pt-8 border-t border-gray-200 flex justify-between items-center bg-gray-50/50 p-6 rounded-2xl">
            <a href="#architecture" className="flex flex-col gap-1.5 group">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-400 group-hover:text-gray-500 transition-colors">Previous</span>
              <span className="text-blue-600 font-bold text-lg group-hover:text-blue-700 transition-colors flex items-center gap-2">
                <ChevronRight className="h-4 w-4 rotate-180" /> How It Works
              </span>
            </a>
            <a href="#faq" className="flex flex-col gap-1.5 items-end group">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-400 group-hover:text-gray-500 transition-colors">Next</span>
              <span className="text-blue-600 font-bold text-lg group-hover:text-blue-700 transition-colors flex items-center gap-2">
                FAQ <ArrowRight className="h-4 w-4 group-hover:translate-x-1 transition-transform" />
              </span>
            </a>
          </div>

        </main>

        {/* Right Sidebar (Table of Contents) */}
        <aside className="hidden xl:block w-[220px] shrink-0">
          <div className="sticky top-32 border-l border-gray-200 pl-6 py-2">
            <h4 className="mb-5 text-xs font-bold uppercase tracking-widest text-gray-900">On This Page</h4>
            <ul className="space-y-3.5 text-[13px]">
              {sections.flatMap(({ items }) => items).map(({ id, title }) => (
                <li key={id}>
                  <a href={`#${id}`} className={`block transition-all duration-200 ${activeSection === id ? 'text-blue-600 font-bold -ml-px border-l-2 border-blue-600 pl-3' : 'text-gray-500 hover:text-gray-900'}`}>{title}</a>
                </li>
              ))}
            </ul>
          </div>
        </aside>

      </div>
    </div>
  )
}
