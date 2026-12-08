/**
 * Reference notes for each coin on the trade list (shown on the Manage page).
 *
 * - Descriptive only: NOT buy/sell signals, NOT price data.
 * - Written from general knowledge (through mid-2026), no live check.
 *   Sponsor ties, fee switches, unlocks and roadmaps can change; verify them
 *   against primary sources before relying on them.
 * - "related" = project / sector relationships (shared origin, host chain,
 *   same sector risk). It is NOT measured price correlation.
 * - Tiers live in coinPriorityTiers.ts; this file never assigns a tier.
 */

import { baseTickerFromSymbol } from "@/lib/coinPriorityTiers";

export type CoinCategory =
  | "Layer 1"
  | "Payments"
  | "DeFi"
  | "Infrastructure"
  | "RWA"
  | "Perp DEX"
  | "Meme"
  | "Anchor"
  | "Other";

export type RelatedCoin = {
  /** Base ticker, e.g. "APT" */
  base: string;
  /** Why they move together (origin, host chain, sector risk) */
  why: string;
};

export type CoinInfo = {
  category: CoinCategory;
  /** One line shown on the card at all times */
  tagline: string;
  /** What it does, in plain words */
  what: string;
  /** Main long-term risk, one line */
  risk: string;
  related: RelatedCoin[];
};

/** Display order for category filters. */
export const CATEGORY_ORDER: CoinCategory[] = [
  "Layer 1",
  "Payments",
  "DeFi",
  "Infrastructure",
  "RWA",
  "Perp DEX",
  "Meme",
  "Anchor",
  "Other",
];

/** Full class strings so Tailwind can see them at build time. */
export const CATEGORY_BADGE: Record<CoinCategory, string> = {
  "Layer 1": "bg-blue-50 text-blue-800 border-blue-200",
  Payments: "bg-teal-50 text-teal-800 border-teal-200",
  DeFi: "bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200",
  Infrastructure: "bg-cyan-50 text-cyan-800 border-cyan-200",
  RWA: "bg-lime-50 text-lime-800 border-lime-200",
  "Perp DEX": "bg-orange-50 text-orange-800 border-orange-200",
  Meme: "bg-pink-50 text-pink-800 border-pink-200",
  Anchor: "bg-violet-50 text-violet-800 border-violet-200",
  Other: "bg-slate-50 text-slate-700 border-slate-200",
};

const INFO_BY_BASE: Record<string, CoinInfo> = {
  // ── Layer 1 ───────────────────────────────────────────────────────────
  SOL: {
    category: "Layer 1",
    tagline: "High-throughput chain for trading, payments and consumer apps",
    what: "Fast, low-fee smart-contract chain. SOL pays fees and is staked to secure the network. A large share of on-chain trading and stablecoin transfers happens here.",
    risk: "Past outages, validator hardware costs and client diversity.",
    related: [
      { base: "RENDER", why: "Runs on Solana" },
      { base: "TRX", why: "Stablecoin-rail narrative" },
      { base: "XLM", why: "Stablecoin-rail narrative" },
      { base: "SUI", why: "Competing L1" },
      { base: "APT", why: "Competing L1" },
    ],
  },
  BNB: {
    category: "Layer 1",
    tagline: "Gas and utility token of BNB Chain and the Binance ecosystem",
    what: "Pays fees on BNB Chain and is used for exchange fee discounts and Binance-linked products. Usage is real and large, but the ecosystem is tied to one company.",
    risk: "Centralization and the sponsor's regulatory exposure.",
    related: [{ base: "ASTER", why: "Reported Binance-linked, deployed on BNB Chain (unverified)" }],
  },
  ADA: {
    category: "Layer 1",
    tagline: "Research-driven proof-of-stake chain built on formal methods",
    what: "Smart-contract chain with staking and on-chain governance. Development follows peer-reviewed research, which makes releases slower and more deliberate.",
    risk: "Slow shipping and low on-chain economic activity.",
    related: [],
  },
  AVAX: {
    category: "Layer 1",
    tagline: "Chain where institutions and apps can launch their own L1s",
    what: "Lets teams launch custom chains (formerly called subnets) that share the Avalanche validator ecosystem. Has tokenization pilots with institutions.",
    risk: "Ecosystem activity versus larger competing L1s.",
    related: [
      { base: "HBAR", why: "Institutional / tokenization positioning" },
      { base: "ALGO", why: "Institutional / tokenization positioning" },
      { base: "SOL", why: "Competing L1" },
    ],
  },
  SUI: {
    category: "Layer 1",
    tagline: "Move-language chain with object-based parallel execution",
    what: "Fast transactions for apps and games. SUI pays gas and secures the chain through staking.",
    risk: "Token unlock overhang and thin organic usage (unverified).",
    related: [{ base: "APT", why: "Shared Diem / Move-language origin, closest sibling" }],
  },
  APT: {
    category: "Layer 1",
    tagline: "Move-language chain aimed at high-throughput apps and payments",
    what: "Sibling of SUI from the same Diem-era engineering lineage. APT pays gas and is staked to secure the network.",
    risk: "Token unlocks and a crowded Move-chain niche.",
    related: [{ base: "SUI", why: "Shared Diem / Move-language origin, closest sibling" }],
  },
  NEAR: {
    category: "Layer 1",
    tagline: "Sharded chain with simple accounts and chain abstraction",
    what: "Smart-contract chain focused on easy onboarding and using one account across chains. Also positions itself for AI-agent use.",
    risk: "Narrative pivots and an adoption gap.",
    related: [
      { base: "SUI", why: "Competing L1" },
      { base: "APT", why: "Competing L1" },
      { base: "RENDER", why: "AI-narrative overlap" },
    ],
  },
  DOT: {
    category: "Layer 1",
    tagline: "Multichain network where chains share one security layer",
    what: "Parachains plug into Polkadot's shared security and can talk to each other. DOT is used for staking and governance.",
    risk: "Limited uptake of the parachain model.",
    related: [],
  },
  ICP: {
    category: "Layer 1",
    tagline: "Runs full apps and storage on-chain, not just transactions",
    what: "Internet Computer hosts web services and backends directly on its network instead of on cloud servers.",
    risk: "Low adoption relative to the ambition; token dynamics.",
    related: [],
  },
  ALGO: {
    category: "Layer 1",
    tagline: "Pure proof-of-stake chain with fast finality",
    what: "Fast-finality chain with enterprise and tokenization pilots. Reported post-quantum signature work (Falcon) is one of its distinctive points.",
    risk: "Declining activity and mindshare.",
    related: [
      { base: "HBAR", why: "Enterprise / tokenization positioning" },
      { base: "AVAX", why: "Enterprise / tokenization positioning" },
    ],
  },
  HBAR: {
    category: "Layer 1",
    tagline: "Council-governed enterprise ledger (Hedera hashgraph)",
    what: "Network for payments, tokenization and data services, run under a governing council of large organizations.",
    risk: "Permissioned governance and limited open-ecosystem activity.",
    related: [
      { base: "ALGO", why: "Enterprise / tokenization positioning" },
      { base: "AVAX", why: "Enterprise / tokenization positioning" },
    ],
  },
  INJ: {
    category: "Layer 1",
    tagline: "Finance-focused chain with on-chain order books",
    what: "Built with the Cosmos SDK for trading, derivatives and market infrastructure. INJ pays fees and is staked.",
    risk: "Competition from perp DEXs and larger L1s.",
    related: [
      { base: "HYPE", why: "Competes in on-chain perps" },
      { base: "ASTER", why: "Competes in on-chain perps" },
    ],
  },
  TRX: {
    category: "Layer 1",
    tagline: "Chain that carries a large share of USDT transfers",
    what: "Cheap, fast settlement for stablecoins, especially USDT. TRX pays network resource fees.",
    risk: "Founder centralization and dependence on USDT and its regulation.",
    related: [
      { base: "SOL", why: "Stablecoin-rail narrative" },
      { base: "XLM", why: "Stablecoin-rail narrative" },
    ],
  },
  CRO: {
    category: "Layer 1",
    tagline: "Crypto.com Cronos chain — EVM sidechain tied to the exchange",
    what: "EVM-compatible chain used for Crypto.com ecosystem apps, DeFi and payments experiments. CRO is the gas and staking token.",
    risk: "Heavy dependence on Crypto.com as sponsor; regulatory and centralization exposure.",
    related: [
      { base: "BNB", why: "Exchange-linked L1 / utility token pattern" },
      { base: "POL", why: "EVM sidechain / L2 family competition" },
    ],
  },
  TIA: {
    category: "Layer 1",
    tagline: "Modular data-availability layer for other chains",
    what: "Celestia publishes and samples data so rollups and app-chains can verify availability without running full nodes. TIA is used for fees and staking.",
    risk: "Short history versus older L1s; competition from Ethereum DA and other modular stacks; token capture depends on real rollup demand.",
    related: [
      { base: "STRK", why: "ZK / modular scaling stack competition" },
      { base: "ETH", why: "Ethereum DA / blob competition" },
    ],
  },
  XTZ: {
    category: "Layer 1",
    tagline: "Long-running proof-of-stake L1 with on-chain governance",
    what: "Tezos emphasizes formal methods, self-amendment and baking (staking). XTZ pays fees and is staked by bakers.",
    risk: "Declining mindshare versus SOL / ETH ecosystems; weak retail narrative despite longevity.",
    related: [
      { base: "ADA", why: "Research-heavy PoS L1 positioning" },
      { base: "ALGO", why: "Older PoS L1 with enterprise / research tilt" },
    ],
  },

  // ── Payments ──────────────────────────────────────────────────────────
  XRP: {
    category: "Payments",
    tagline: "Ledger built for cross-border settlement and liquidity",
    what: "Fast, cheap settlement and currency bridging, with ties to banks and payment firms. Whether the token itself is necessary for payments is debated (unverified).",
    risk: "Escrow supply concentration; token versus rails and stablecoins.",
    related: [{ base: "XLM", why: "Stellar began as a fork of Ripple's code" }],
  },
  XLM: {
    category: "Payments",
    tagline: "Low-cost payments and stablecoin issuance network",
    what: "Stellar connects anchors, wallets and stablecoins for cheap transfers. The token mostly pays fees.",
    risk: "Weak token value capture.",
    related: [
      { base: "XRP", why: "Shared Ripple code origin, payments focus" },
      { base: "TRX", why: "Stablecoin-rail narrative" },
      { base: "SOL", why: "Stablecoin-rail narrative" },
    ],
  },
  LTC: {
    category: "Payments",
    tagline: "Early Bitcoin-derived coin for faster, cheaper payments",
    what: "Proof-of-work payments coin, often called digital silver. Stable and long-lived, but with no clear growth driver.",
    risk: "Differentiation versus stablecoins and Bitcoin; shared key-exposure risk.",
    related: [{ base: "BCH", why: "Bitcoin lineage: PoW, UTXO design, quantum exposure" }],
  },
  BCH: {
    category: "Payments",
    tagline: "2017 Bitcoin fork with larger blocks for everyday payments",
    what: "Proof-of-work payments coin that split from Bitcoin to allow bigger blocks.",
    risk: "Little development momentum and a small ecosystem.",
    related: [{ base: "LTC", why: "Bitcoin lineage: PoW, UTXO design, quantum exposure" }],
  },

  // ── DeFi ──────────────────────────────────────────────────────────────
  AAVE: {
    category: "DeFi",
    tagline: "Largest on-chain lending market",
    what: "Governance and safety-module token of a protocol where users lend and borrow crypto without a bank. Earns fee revenue through the protocol.",
    risk: "Smart-contract and oracle risk; DeFi regulation.",
    related: [
      { base: "LINK", why: "Lending relies on price oracles" },
      { base: "UNI", why: "Shares DEX liquidity and DeFi sentiment" },
    ],
  },
  UNI: {
    category: "DeFi",
    tagline: "Leading decentralized exchange (AMM)",
    what: "Governance token of Uniswap, which swaps tokens without an order book. Fee-switch status for token holders is unverified.",
    risk: "Governance-token value capture; aggregator and MEV competition.",
    related: [
      { base: "AAVE", why: "Tightly coupled DeFi stack" },
      { base: "LINK", why: "Tightly coupled DeFi stack" },
    ],
  },
  POL: {
    category: "DeFi",
    tagline: "Staking and gas token of the Polygon chain family",
    what: "Replaced MATIC. Secures and powers Polygon chains. The overall strategy has shifted more than once.",
    risk: "Roadmap churn and an unclear token role.",
    related: [],
  },

  // ── Infrastructure ────────────────────────────────────────────────────
  LINK: {
    category: "Infrastructure",
    tagline: "Oracle and cross-chain messaging network",
    what: "Delivers outside data (prices, proofs) and cross-chain messages (CCIP) to smart contracts. Many DeFi apps depend on it.",
    risk: "Competing oracles; token value capture is indirect.",
    related: [
      { base: "AAVE", why: "Depends on oracle prices" },
      { base: "UNI", why: "Part of the same DeFi stack" },
    ],
  },
  RENDER: {
    category: "Infrastructure",
    tagline: "Decentralized GPU compute for rendering and AI",
    what: "Connects people who need GPU power with providers who have spare capacity.",
    risk: "Cost competitiveness against centralized cloud; demand durability.",
    related: [
      { base: "SOL", why: "Runs on Solana" },
      { base: "NEAR", why: "AI-narrative overlap" },
    ],
  },
  QNT: {
    category: "Infrastructure",
    tagline: "Enterprise multi-chain interoperability (Overledger)",
    what: "Quant's Overledger aims to connect banks and institutions across different ledgers. QNT is used for platform access and licensing-style utility (details vary by product).",
    risk: "Enterprise sales cycles; token value capture depends on adoption of paid network access.",
    related: [
      { base: "DOT", why: "Interoperability narrative" },
      { base: "LINK", why: "Cross-chain / messaging infrastructure narrative" },
    ],
  },
  STRK: {
    category: "Infrastructure",
    tagline: "Starknet — ZK rollup scaling Ethereum",
    what: "Layer-2 network using STARK proofs to scale Ethereum apps. STRK is used for fees, staking and governance on Starknet.",
    risk: "L2 competition; token demand vs ETH fee dynamics; roadmap and unlock schedules (verify primary sources).",
    related: [
      { base: "ETH", why: "Settles to Ethereum" },
      { base: "POL", why: "Competing Ethereum scaling stack" },
    ],
  },

  // ── RWA ───────────────────────────────────────────────────────────────
  ONDO: {
    category: "RWA",
    tagline: "Tokenized Treasuries and real-world assets",
    what: "Governance token of a protocol that tokenizes short-term government debt products. The token's own role is thin (unverified).",
    risk: "Regulation, value capture and token unlocks.",
    related: [
      { base: "AAVE", why: "DeFi integrations (unverified)" },
      { base: "AVAX", why: "Tokenization narrative" },
      { base: "HBAR", why: "Tokenization narrative" },
    ],
  },

  // ── Perp DEX ──────────────────────────────────────────────────────────
  HYPE: {
    category: "Perp DEX",
    tagline: "On-chain perpetual futures exchange with its own chain",
    what: "Hyperliquid runs a perp DEX on its own L1. The token is tied to platform fees and the ecosystem. Track record is short (unverified).",
    risk: "Team and validator concentration, unlocks, perps regulation.",
    related: [
      { base: "ASTER", why: "Same sector and regulatory risk" },
      { base: "INJ", why: "Same sector" },
    ],
  },
  ASTER: {
    category: "Perp DEX",
    tagline: "Decentralized perpetual futures exchange",
    what: "On-chain perps trading with a very short history (unverified).",
    risk: "Thin track record, a single large sponsor, sector competition.",
    related: [
      { base: "HYPE", why: "Same sector and regulatory risk" },
      { base: "INJ", why: "Same sector" },
      { base: "BNB", why: "Reported Binance link (unverified)" },
    ],
  },

  // ── Meme ──────────────────────────────────────────────────────────────
  SHIB: {
    category: "Meme",
    tagline: "Community meme token with a side ecosystem",
    what: "Meme coin with its own Shibarium chain. No core production use case.",
    risk: "Pure narrative and supply concentration.",
    related: [{ base: "ETH", why: "Originated as an Ethereum token" }],
  },

  // ── Direction anchors (trend only, not traded) ────────────────────────
  BTC: {
    category: "Anchor",
    tagline: "Market direction anchor, not a trade-tier coin",
    what: "Largest crypto asset. Used here only as a trend reference.",
    risk: "Not applicable: not ranked for trades.",
    related: [
      { base: "LTC", why: "Bitcoin lineage" },
      { base: "BCH", why: "Bitcoin lineage" },
    ],
  },
  ETH: {
    category: "Anchor",
    tagline: "Market direction anchor, not a trade-tier coin",
    what: "Largest smart-contract platform. Used here only as a trend reference.",
    risk: "Not applicable: not ranked for trades.",
    related: [
      { base: "AAVE", why: "DeFi built on Ethereum" },
      { base: "UNI", why: "DeFi built on Ethereum" },
      { base: "LINK", why: "Oracle network born on Ethereum" },
    ],
  },
  XAUT: {
    category: "Anchor",
    tagline: "Gold-backed token used as a trend reference",
    what: "Tether Gold, a token backed by physical gold. Used here only as a trend reference.",
    risk: "Not applicable: not ranked for trades.",
    related: [],
  },
};

/** Reference notes for a coin, or null when none are written yet. */
export function getCoinInfo(symbolOrBase: string): CoinInfo | null {
  return INFO_BY_BASE[baseTickerFromSymbol(symbolOrBase)] ?? null;
}

/** Category for filtering. Coins without notes fall into "Other". */
export function getCoinCategory(symbolOrBase: string): CoinCategory {
  return getCoinInfo(symbolOrBase)?.category ?? "Other";
}
