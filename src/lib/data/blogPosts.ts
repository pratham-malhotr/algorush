export interface BlogPost {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  date: string;
  readTime: string;
  author: string;
  authorRole: string;
  authorAvatar?: string;
  category: string;
  image: string;
  tags: string[];
  content: {
    introduction: string;
    sections: {
      heading: string;
      body: string;
      codeSnippet?: {
        title: string;
        language: string;
        code: string;
      };
      callout?: {
        type: 'tip' | 'info' | 'warning';
        title: string;
        text: string;
      };
    }[];
    conclusion: string;
  };
}

const team = { author: "AlgoText", authorRole: "Product Team", authorAvatar: "/brand/algotext-mark.svg" };

export const BLOG_POSTS: BlogPost[] = [
  {
    id: "1",
    slug: "introducing-algotext",
    title: "Introducing AlgoText: Describe a Strategy, See the Exact Rules",
    excerpt: "Write a trading idea in everyday language, read the rules it becomes, test them on real candles and watch them trade a simulated account.",
    date: "December 24, 2026",
    readTime: "3 min read",
    ...team,
    category: "Company",
    image: "https://images.unsplash.com/photo-1639762681485-074b7f4d2382?auto=format&fit=crop&q=80&w=2832",
    tags: ["Product", "Getting Started"],
    content: {
      introduction: "Many people have a trading idea that they have never tested, because testing it means writing code. AlgoText removes that step without hiding what happens in between.",
      sections: [
        {
          heading: "Your words become rules, not code",
          body: "You might write “buy ETH on 4h when price breaks its 20-day high, stop 2 ATR”. AlgoText turns that into a list of conditions, a position size and a stop, and shows each one on a canvas. Every default it had to choose is listed. If part of your request cannot be expressed, it asks or tells you.",
          callout: { type: "info", title: "AI suggests, the engine decides", text: "A language model may help to read unusual wording. It never places a trade. Only the rules you can see are run." }
        },
        {
          heading: "The same engine everywhere",
          body: "A backtest and a paper strategy use the same rules, the same indicators and the same fees. Paper strategies follow live Binance Spot prices. Long-only strategies can also place real orders on Binance Spot Testnet, which uses test funds."
        },
        {
          heading: "What it does not do yet",
          body: "AlgoText does not trade real money. It reads closed candles only, holds one position per strategy and covers Binance Spot crypto pairs. Grid bots, options and news signals are outside what the engine can run, and it will say so."
        }
      ],
      conclusion: "Everything described here is free to use today. Start with one sentence and check the rules it becomes."
    }
  },
  {
    id: "2",
    slug: "testing-ten-strategy-types",
    title: "We Tested Ten Popular Strategy Types. Two Held Up Best.",
    excerpt: "Settings chosen on 2021–2023 data, then judged on 2024–2026. Several favourites lost money, and the winners were not spectacular.",
    date: "December 24, 2026",
    readTime: "4 min read",
    ...team,
    category: "Research",
    image: "https://images.unsplash.com/photo-1611974789855-9c2a0a7236a3?auto=format&fit=crop&q=80&w=2832",
    tags: ["Backtesting", "Research", "Trend Following"],
    content: {
      introduction: "It is easy to find settings that look brilliant on the past. To see what survives, we chose the settings for ten strategy types on one period and judged them on a later one.",
      sections: [
        {
          heading: "How we tested",
          body: "We used Binance Spot candles for BTC, ETH, SOL, BNB and XRP. Settings were picked on September 2021 to December 2023, from 4 to 12 variants per type. The chosen one was then run on January 2024 to December 2026. Each trade risked 1.5% of the account without leverage, with a 0.1% fee and 0.05% slippage on each side."
        },
        {
          heading: "What held up",
          body: "A 4h turtle breakout, long only, returned an average of 29% per coin in 2024, 6% in 2025 and 0% in 2026. The worst drop on any coin was 17%. A 4h Supertrend strategy that trades both ways returned 15%, 2% and 15% with futures fees and funding, and its worst drop was 20%. Nearby settings gave similar results."
        },
        {
          heading: "What did not",
          body: "Buying RSI pullbacks in an uptrend and buying the lower Bollinger Band in quiet markets both lost money on average in the later period. Adding more filters to a breakout, such as volume, ADX and a daily trend, made it worse rather than better.",
          callout: { type: "warning", title: "Read this with care", text: "We looked at the later results before naming the winners, so some of their success is luck. Five coins that move together are not five independent tests. Past results do not predict future ones." }
        }
      ],
      conclusion: "The lesson is less about the two winners than about the method: choose on one period, judge on another, and expect less than the backtest shows. The AlgoText optimizer splits its data in the same way."
    }
  },
  {
    id: "3",
    slug: "how-we-protect-exchange-keys",
    title: "How We Protect Your Exchange Keys",
    excerpt: "What is stored, where, for how long, and what we ask you never to give us.",
    date: "December 24, 2026",
    readTime: "3 min read",
    ...team,
    category: "Security",
    image: "https://images.unsplash.com/photo-1563986768609-322da13575f3?auto=format&fit=crop&q=80&w=2832",
    tags: ["Security", "API Keys"],
    content: {
      introduction: "An exchange key can be worth money to someone else. The safest key is one that is never stored, so we store as few as possible.",
      sections: [
        {
          heading: "Connecting an account",
          body: "When you connect an exchange, the key goes to our server over HTTPS, is checked with the exchange, and is placed in an encrypted cookie in your browser for 12 hours. It is not written to our database. It opens only for the person who connected it."
        },
        {
          heading: "The one exception",
          body: "A Binance testnet strategy can keep trading while your browser is closed, and that needs the key. If you agree, the testnet key is encrypted with AES-256-GCM and stored with that one run. The encryption secret is kept outside the database. The key is deleted when the run ends. The database refuses keys that are not for the testnet."
        },
        {
          heading: "What you can do",
          body: "Create a separate key for AlgoText. Never allow withdrawals on it. For a real account, read-only permission is enough. Use an IP allowlist if your exchange offers one, and delete the key when you stop using it.",
          callout: { type: "tip", title: "We never ask for keys by email or chat", text: "Anyone who does is not from AlgoText." }
        }
      ],
      conclusion: "If you find a weakness, please tell us through the support page before you publish it."
    }
  }
];
