export type MarketType = 'CRYPTO';

export type MarketSegment = 
  | 'Layer 1' 
  | 'Layer 2' 
  | 'DeFi' 
  | 'AI & Big Data' 
  | 'Meme' 
  | 'DePIN' 
  | 'RWA' 
  | 'Gaming' 
  | 'Infrastructure'
  | 'Payments';

/** What a coin is. Prices, supply and rank change, so they always come from a live source and are never stored here. */
export interface Asset {
  symbol: string;
  name: string;
  market: MarketType;
  segment?: MarketSegment;
  description?: string;
}

export const CRYPTO_ASSETS: Asset[] = [
  // Top 10
  {
    symbol: 'BTC/USDT', name: 'Bitcoin', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Decentralized peer-to-peer store of value and digital gold protocol secured by Proof of Work consensus.',
  },
  {
    symbol: 'ETH/USDT', name: 'Ethereum', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Primary smart contract platform hosting decentralized finance, layer 2 rollups, and Web3 infrastructure.',
  },
  {
    symbol: 'SOL/USDT', name: 'Solana', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Ultra-high-throughput blockchain utilizing Proof of History, low transaction fees, and high-frequency trading apps.',
  },
  {
    symbol: 'BNB/USDT', name: 'BNB', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Ecosystem token powering BNB Chain, trading fee rebates on Binance, and decentralized application execution.',
  },
  {
    symbol: 'XRP/USDT', name: 'XRP', market: 'CRYPTO',
    segment: 'Payments',
    description: 'Enterprise cross-border settlement token designed for instant financial institution liquidity and remittances.',
  },
  {
    symbol: 'DOGE/USDT', name: 'Dogecoin', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Pioneering community-driven meme cryptocurrency with scrypt proof-of-work algorithm and worldwide brand recognition.',
  },
  {
    symbol: 'ADA/USDT', name: 'Cardano', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Peer-reviewed proof-of-stake blockchain platform engineered with formal verification and Haskell foundation.',
  },
  {
    symbol: 'AVAX/USDT', name: 'Avalanche', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Scalable smart contracts platform with sub-second finality and customizable subnet architecture for enterprises.',
  },
  {
    symbol: 'SUI/USDT', name: 'Sui', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Move-powered object-centric Layer 1 blockchain built by former Meta engineers for high-throughput gaming and DeFi.',
  },
  {
    symbol: 'TON/USDT', name: 'Toncoin', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'The Open Network blockchain tightly integrated into Telegram ecosystem for mass consumer mini-apps and Web3 payments.',
  },

  // Rank 11-20
  {
    symbol: 'TRX/USDT', name: 'TRON', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'High-volume stablecoin settlement network processing the majority of global USDT peer-to-peer transfers.',
  },
  {
    symbol: 'LINK/USDT', name: 'Chainlink', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Industry-standard decentralized oracle network and CCIP cross-chain interoperability protocol connecting smart contracts with real-world data.',
  },
  {
    symbol: 'DOT/USDT', name: 'Polkadot', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Heterogeneous multi-chain architecture connecting specialized parachains under a shared security relay chain.',
  },
  {
    symbol: 'NEAR/USDT', name: 'NEAR Protocol', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Nightshade sharding blockchain platform focused on Chain Abstraction, user-friendly account models, and AI agent workloads.',
  },
  {
    symbol: 'SHIB/USDT', name: 'Shiba Inu', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Decentralized meme ecosystem expanded with Shibarium Layer 2, ShibaSwap DEX, and metaverse utility.',
  },
  {
    symbol: 'PEPE/USDT', name: 'Pepe', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Leading Ethereum meme token paying homage to the Pepe the Frog internet meme, characterized by zero taxes and deflationary burning.',
  },
  {
    symbol: 'LTC/USDT', name: 'Litecoin', market: 'CRYPTO',
    segment: 'Payments',
    description: 'Long-standing Bitcoin hard fork designed for lightweight payments, 2.5-minute blocks, and MWEB privacy.',
  },
  {
    symbol: 'BCH/USDT', name: 'Bitcoin Cash', market: 'CRYPTO',
    segment: 'Payments',
    description: 'Electronic peer-to-peer cash network preserving on-chain capacity scaling through 32MB block sizes.',
  },
  {
    symbol: 'UNI/USDT', name: 'Uniswap', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Leading decentralized automated market maker (AMM) protocol governing Uniswap v2, v3, and v4 liquidity.',
  },
  {
    symbol: 'APT/USDT', name: 'Aptos', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Block-STM parallel execution engine utilizing Move programming language for deterministic high-speed contract processing.',
  },

  // Rank 21-35: AI, DePIN & Infrastructure
  {
    symbol: 'TAO/USDT', name: 'Bittensor', market: 'CRYPTO',
    segment: 'AI & Big Data',
    description: 'Decentralized machine intelligence marketplace incentivizing competitive neural network subnets and machine learning compute.',
  },
  {
    symbol: 'FET/USDT', name: 'Artificial Superintelligence', market: 'CRYPTO',
    segment: 'AI & Big Data',
    description: 'Alliance uniting Fetch.ai, SingularityNET, and Ocean Protocol building decentralized artificial general intelligence infrastructure.',
  },
  {
    symbol: 'RENDER/USDT', name: 'Render Network', market: 'CRYPTO',
    segment: 'DePIN',
    description: 'Distributed GPU rendering network connecting digital artists and AI developers with idle cloud graphics processing power.',
  },
  {
    symbol: 'KAS/USDT', name: 'Kaspa', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Proof of work cryptocurrency implementing GHOSTDAG protocol for sub-second block validation without orphan blocks.',
  },
  {
    symbol: 'ICP/USDT', name: 'Internet Computer', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Decentralized cloud computing architecture hosting tamperproof web applications directly on sovereign blockchain nodes.',
  },
  {
    symbol: 'STX/USDT', name: 'Stacks', market: 'CRYPTO',
    segment: 'Layer 2',
    description: 'Bitcoin Layer 2 enabling smart contracts, sBTC non-custodial bridging, and DeFi with 100% Bitcoin finality settlement.',
  },
  {
    symbol: 'INJ/USDT', name: 'Injective', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Cosmos-based Layer 1 built for financial applications with on-chain order book primitives and MEV-resistant trading.',
  },
  {
    symbol: 'TIA/USDT', name: 'Celestia', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Pioneering modular data availability blockchain decoupling execution from consensus for rollup scaling.',
  },
  {
    symbol: 'ARB/USDT', name: 'Arbitrum', market: 'CRYPTO',
    segment: 'Layer 2',
    description: 'Leading Ethereum optimistic rollup network boasting the deepest decentralized liquidity and lowest transaction fees.',
  },
  {
    symbol: 'OP/USDT', name: 'Optimism', market: 'CRYPTO',
    segment: 'Layer 2',
    description: 'Superchain collective architecture running the open-source OP Stack framework adopted by Base, Zora, and World Chain.',
  },

  // Rank 31-50: DeFi, Gaming & Enterprise
  {
    symbol: 'POL/USDT', name: 'Polygon Ecosystem Token', market: 'CRYPTO',
    segment: 'Layer 2',
    description: 'AggLayer aggregation architecture linking ZK-powered chains for cross-chain atomic liquidity settlement.',
  },
  {
    symbol: 'XLM/USDT', name: 'Stellar', market: 'CRYPTO',
    segment: 'Payments',
    description: 'Open network that allows money to be moved and stored with smart contracts enabled via Soroban Rust engine.',
  },
  {
    symbol: 'FIL/USDT', name: 'Filecoin', market: 'CRYPTO',
    segment: 'DePIN',
    description: 'Decentralized storage network turning cloud storage into an algorithmic marketplace powered by the Filecoin Virtual Machine (FVM).',
  },
  {
    symbol: 'ATOM/USDT', name: 'Cosmos Hub', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Heart of the Inter-Blockchain Communication (IBC) protocol connecting independent sovereign application-specific blockchains.',
  },
  {
    symbol: 'IMX/USDT', name: 'Immutable', market: 'CRYPTO',
    segment: 'Gaming',
    description: 'First layer-2 scaling solution for web3 gaming and NFTs on Ethereum with zero gas fees and passport login wallet.',
  },
  {
    symbol: 'HBAR/USDT', name: 'Hedera', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Enterprise-grade public hashgraph distributed ledger governed by global consortium of industry leaders including Google and IBM.',
  },
  {
    symbol: 'VET/USDT', name: 'VeChain', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Enterprise smart contract platform focused on supply chain tracking, carbon credit verification, and IoT asset passports.',
  },
  {
    symbol: 'SKY/USDT', name: 'Sky', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Governance token of the Sky/MakerDAO protocol generating and backing the USDS and DAI decentralized stablecoins.',
  },
  {
    symbol: 'AAVE/USDT', name: 'Aave', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Non-custodial liquidity protocol enabling users to supply, borrow crypto assets, and execute flash loans across chains.',
  },
  {
    symbol: 'WIF/USDT', name: 'dogwifhat', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Premier Solana meme token capturing viral Web3 culture, symbolizing community resilience and frictionless decentralized trade.',
  },
  {
    symbol: 'BONK/USDT', name: 'Bonk', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Community dog token of Solana airdropped across developers, NFT collectors, and DeFi participants to rejuvenate ecosystem activity.',
  },
  {
    symbol: 'FLOKI/USDT', name: 'Floki', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Utility meme ecosystem spanning Valhalla NFT metaverse game, FlokiFi locker, and crypto educational university.',
  },
  {
    symbol: 'ONDO/USDT', name: 'Ondo Finance', market: 'CRYPTO',
    segment: 'RWA',
    description: 'Decentralized institutional finance protocol tokenizing real-world financial assets including US Treasuries (OUSG) and USDY.',
  },
  {
    symbol: 'PENDLE/USDT', name: 'Pendle', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Yield-trading DeFi protocol tokenizing future yield into Principal Tokens (PT) and Yield Tokens (YT) for fixed-rate yield trading.',
  },
  {
    symbol: 'LDO/USDT', name: 'Lido DAO', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Liquid staking solution for Ethereum allowing users to earn beacon chain staking rewards while maintaining liquidity through stETH.',
  },
  {
    symbol: 'ENA/USDT', name: 'Ethena', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Synthetic dollar protocol generating USDe through delta-hedged ETH and BTC perpetual short collateralization.',
  },
  {
    symbol: 'SEI/USDT', name: 'Sei', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'High-speed parallelized EVM Layer 1 blockchain engineered with twin-turbo consensus and built-in order book matching engine.',
  },
  {
    symbol: 'RUNE/USDT', name: 'THORChain', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Decentralized liquidity network that allows users to swap native Bitcoin, Ethereum, and BNB without wrapped tokens.',
  },
  {
    symbol: 'GRT/USDT', name: 'The Graph', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Indexing and query protocol powering Web3 data access via open GraphQL subgraphs for smart contract analytics.',
  },
  {
    symbol: 'S/USDT', name: 'Sonic', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Sonic EVM upgrade delivering 10,000 TPS, sub-second finality, and native developer fee monetization.',
  },

  // Rank 51-75: DePIN, Memes & Scaling
  {
    symbol: 'ALGO/USDT', name: 'Algorand', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Pure proof-of-stake blockchain invented by Turing award laureate Silvio Micali ensuring mathematical finality without forks.',
  },
  {
    symbol: 'THETA/USDT', name: 'Theta Network', market: 'CRYPTO',
    segment: 'DePIN',
    description: 'Decentralized video delivery and EdgeCloud AI computing network reducing CDN bandwidth costs through peer sharing.',
  },
  {
    symbol: 'FLOW/USDT', name: 'Flow', market: 'CRYPTO',
    segment: 'Gaming',
    description: 'Consumer-scale blockchain engineered by Dapper Labs for mainstream sports, digital collectibles, and EVM compatibility.',
  },
  {
    symbol: 'PYTH/USDT', name: 'Pyth Network', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Specialized financial oracle publishing sub-second market data directly from major trading firms, market makers, and exchanges.',
  },
  {
    symbol: 'JUP/USDT', name: 'Jupiter', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Premier decentralized trading engine on Solana providing routing aggregation, limit orders, DCA, and perpetual leverage.',
  },
  {
    symbol: 'BRETT/USDT', name: 'Brett', market: 'CRYPTO',
    segment: 'Meme',
    description: 'The flagship mascot and community meme token of Coinbase Base blockchain ecosystem.',
  },
  {
    symbol: 'POPCAT/USDT', name: 'Popcat', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Viral cat-themed Solana meme sensation supported by dedicated global community clicks and trading velocity.',
  },
  {
    symbol: 'BEAMX/USDT', name: 'Beam', market: 'CRYPTO',
    segment: 'Gaming',
    description: 'Gaming network ecosystem initiated by Merit Circle DAO running on specialized Avalanche subnet infrastructure.',
  },
  {
    symbol: 'CRV/USDT', name: 'Curve DAO', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Deep liquidity decentralized exchange optimized for extremely low slippage stablecoin and pegged asset swaps.',
  },
  {
    symbol: 'DYDX/USDT', name: 'dYdX', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Decentralized perpetual exchange running a dedicated Cosmos app-chain with off-chain order matching and 100% on-chain settlement.',
  },
  {
    symbol: 'SNX/USDT', name: 'Synthetix', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Decentralized synthetic asset liquidity layer enabling multi-collateral perpetual futures trading via Synthetix v3.',
  },
  {
    symbol: 'GALA/USDT', name: 'Gala', market: 'CRYPTO',
    segment: 'Gaming',
    description: 'Web3 entertainment platform spanning Gala Games, Gala Music, and Gala Film running on custom GalaChain L1.',
  },
  {
    symbol: 'SAND/USDT', name: 'The Sandbox', market: 'CRYPTO',
    segment: 'Gaming',
    description: 'User-generated voxel metaverse platform allowing creators to monetize 3D virtual real estate LAND and gaming experiences.',
  },
  {
    symbol: 'MANA/USDT', name: 'Decentraland', market: 'CRYPTO',
    segment: 'Gaming',
    description: 'Virtual world powered by Ethereum where participants purchase LAND plots, build decentralized scenes, and socialize.',
  },
  {
    symbol: 'AXS/USDT', name: 'Axie Infinity', market: 'CRYPTO',
    segment: 'Gaming',
    description: 'Turn-based pet battling strategy game pioneering Play-to-Earn mechanics built on Ronin Network sidechain.',
  },
  {
    symbol: 'CHZ/USDT', name: 'Chiliz', market: 'CRYPTO',
    segment: 'Gaming',
    description: 'Sports and fan engagement blockchain network powering Socios.com fan tokens for top international soccer clubs.',
  },
  {
    symbol: 'STRK/USDT', name: 'Starknet', market: 'CRYPTO',
    segment: 'Layer 2',
    description: 'Permissionless validity rollup scaling Ethereum using STARK cryptographic proofs and native account abstraction.',
  },
  {
    symbol: 'ZK/USDT', name: 'ZKsync', market: 'CRYPTO',
    segment: 'Layer 2',
    description: 'Zero-knowledge rollup utilizing ZK-Credo principles to scale Ethereum with hyperchain interoperability.',
  },
  {
    symbol: 'W/USDT', name: 'Wormhole', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Interoperability platform connecting over 30 leading blockchains for secure cross-chain messaging and liquidity transfer.',
  },
  {
    symbol: 'AEVO/USDT', name: 'Aevo', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'High-performance decentralized options and perpetual futures exchange built on custom OP Stack rollup.',
  },
  {
    symbol: 'NOT/USDT', name: 'Notcoin', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Viral Telegram tap-to-earn community onboarding game transitioning into an explore-to-earn web3 gateway.',
  },
  {
    symbol: 'BOME/USDT', name: 'Book of Meme', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Experimental digital compendium immortally recording internet memes on Arweave, IPFS, and Solana inscriptions.',
  },
  {
    symbol: 'MEW/USDT', name: 'cat in a dogs world', market: 'CRYPTO',
    segment: 'Meme',
    description: 'Premier Solana feline meme currency disrupting canine domination with high-production artistic animations.',
  },
  {
    symbol: 'TURBO/USDT', name: 'Turbo', market: 'CRYPTO',
    segment: 'AI & Big Data',
    description: 'First ever AI-created cryptocurrency designed entirely by GPT-4 with a modest starting budget of $69.',
  },
  {
    symbol: 'JASMY/USDT', name: 'JasmyCoin', market: 'CRYPTO',
    segment: 'DePIN',
    description: 'Tokyo-based IoT data monetization platform restoring personal sovereign data ownership to device users.',
  },

  // Rank 76-105: Proven Web3 Infrastructure, DePIN & Ecosystem L1s
  {
    symbol: 'IOTA/USDT', name: 'IOTA', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Feeless distributed ledger using Directed Acyclic Graph (Tangle) architecture optimized for machine-to-machine micropayments.',
  },
  {
    symbol: 'NEO/USDT', name: 'NEO', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Smart economy platform utilizing delegated Byzantine Fault Tolerance (dBFT) supporting multiple programming languages.',
  },
  {
    symbol: 'A/USDT', name: 'Vaulta', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Antelope framework layer-1 offering zero transaction fees and sub-second deterministic block confirmations.',
  },
  {
    symbol: 'KAVA/USDT', name: 'Kava', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Co-chain architecture uniting the flexibility of Ethereum smart contracts with the speed and interoperability of Cosmos.',
  },
  {
    symbol: 'GNO/USDT', name: 'Gnosis', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Decentralized collective pioneering Gnosis Safe multi-sig treasury, CoW Swap batch auctions, and resilient Gnosis Chain.',
  },
  {
    symbol: 'QNT/USDT', name: 'Quant', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Overledger blockchain operating system interoperating enterprise banking rails with distributed ledger technology.',
  },
  {
    symbol: 'CFX/USDT', name: 'Conflux', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Regulatory-compliant public blockchain in China operating Tree-Graph consensus for high-speed cross-border commerce.',
  },
  {
    symbol: 'ROSE/USDT', name: 'Oasis Network', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Privacy-focused Layer 1 modular architecture featuring Sapphire confidential EVM runtime and trusted execution environments.',
  },
  {
    symbol: 'MINA/USDT', name: 'Mina Protocol', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Succinct 22KB constant-size blockchain utilizing recursive zk-SNARK cryptographic proofs to verify entire chain state.',
  },
  {
    symbol: 'AKT/USDT', name: 'Akash Network', market: 'CRYPTO',
    segment: 'DePIN',
    description: 'Open-source decentralized Supercloud compute marketplace allowing anyone to lease server and high-end AI GPU clusters.',
  },
  {
    symbol: 'WLD/USDT', name: 'Worldcoin', market: 'CRYPTO',
    segment: 'AI & Big Data',
    description: 'Privacy-preserving biometric proof-of-personhood protocol founded by Sam Altman issuing World ID and global universal basic income.',
  },
  {
    symbol: 'CORE/USDT', name: 'Core', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Satoshi Plus consensus network combining delegated Bitcoin proof-of-work hashrate with delegated proof-of-stake.',
  },
  {
    symbol: 'EGLD/USDT', name: 'MultiversX', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Adaptive state sharding blockchain processing 30,000+ transactions per second with WASM virtual machine smart contracts.',
  },
  {
    symbol: 'TWT/USDT', name: 'Trust Wallet', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Utility token providing governance votes and in-app purchase discounts across the multi-million user self-custody Trust Wallet.',
  },
  {
    symbol: 'OSMO/USDT', name: 'Osmosis', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Premier decentralized exchange and cross-chain liquidity hub of the Cosmos interchain ecosystem.',
  },
  {
    symbol: 'ASTR/USDT', name: 'Astar', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'Multi-virtual machine smart contract hub in Japan connecting Polkadot parachain security with Polygon CDK rollups.',
  },
  {
    symbol: 'AR/USDT', name: 'Arweave', market: 'CRYPTO',
    segment: 'DePIN',
    description: 'Permanent decentralized hard-drive network implementing blockweave proof-of-access storage and AO hyper-parallel computer.',
  },
  {
    symbol: '1INCH/USDT', name: '1inch', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Leading decentralized DEX aggregator splitting order routes across hundreds of liquidity pools for minimal slippage.',
  },
  {
    symbol: 'COMP/USDT', name: 'Compound', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Autonomous interest rate protocol that unlocked algorithmic money markets and yield farming on Ethereum.',
  },
  {
    symbol: 'ZIL/USDT', name: 'Zilliqa', market: 'CRYPTO',
    segment: 'Layer 1',
    description: 'First public blockchain architecture to successfully implement linear network sharding at consensus layer.',
  },
  {
    symbol: 'ENS/USDT', name: 'Ethereum Name Service', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Decentralized open domain naming standard mapping human-readable names (.eth) to alphanumeric blockchain addresses.',
  },
  {
    symbol: 'BLUR/USDT', name: 'Blur', market: 'CRYPTO',
    segment: 'DeFi',
    description: 'Pro NFT trading marketplace with real-time portfolio tracking, floor sweeping sweeps, and Blast L2 staking ties.',
  },
  {
    symbol: 'SUPER/USDT', name: 'SuperVerse', market: 'CRYPTO',
    segment: 'Gaming',
    description: 'Unified gaming and entertainment ecosystem deploying cross-game social protocols and GigaChad web3 arcade tournaments.',
  },
  {
    symbol: 'LPT/USDT', name: 'Livepeer', market: 'CRYPTO',
    segment: 'AI & Big Data',
    description: 'Decentralized video infrastructure network utilizing distributed orchestrator nodes for scalable AI video transcoding and diffusion.',
  },
  {
    symbol: 'AUDIO/USDT', name: 'Audius', market: 'CRYPTO',
    segment: 'DePIN',
    description: 'Decentralized music streaming platform connecting artists directly with fans without traditional record label intermediaries.',
  },
  {
    symbol: 'DCR/USDT', name: 'Decred', market: 'CRYPTO',
    segment: 'Payments',
    description: 'Hybrid PoW/PoS cryptocurrency placing governance power in the hands of ticket holders through Politeia decision engine.',
  },
  {
    symbol: 'BAT/USDT', name: 'Basic Attention Token', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Digital advertising token powering private reward monetization inside the Brave web browser ecosystem.',
  },
  {
    symbol: 'HOT/USDT', name: 'Holo', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Peer-to-peer distributed hosting platform bridging agent-centric Holochain applications with the traditional World Wide Web.',
  },
  {
    symbol: 'ANKR/USDT', name: 'Ankr', market: 'CRYPTO',
    segment: 'Infrastructure',
    description: 'Decentralized web3 RPC endpoint provider and Neura blockchain uniting AI compute with decentralized liquid staking.',
  },
  {
    symbol: 'GLM/USDT', name: 'Golem', market: 'CRYPTO',
    segment: 'DePIN',
    description: 'Decentralized open-source compute network enabling users to rent computational processing capacity for AI inference and scientific rendering.',
  }
];
export const ALL_ASSETS: Asset[] = [
  ...CRYPTO_ASSETS
];