/**
 * Research / monitoring priority for PHP spot (trade list only).
 * NOT buy signals — use when a technical setup already exists.
 * Pause (trackingEnabled=false) still overrides display in scans.
 *
 * Re-rank (Dec 2026): use-case + ~10y relevance + light PQ weight.
 * S = SOL, LINK, AAVE only. BTC/ETH/XAUT are trend context — not trade tiers.
 */

export type CoinTier = "S" | "A" | "B" | "C";

export type TierMeta = {
  tier: CoinTier;
  label: string;
  short: string;
  /** Lower = higher priority in lists */
  rank: number;
  badgeClass: string;
};

const TIER_META: Record<CoinTier, Omit<TierMeta, "tier">> = {
  S: {
    label: "S · Core",
    short: "Strongest long-horizon use case on the trade list — always worth research attention",
    rank: 0,
    badgeClass: "bg-amber-100 text-amber-950 border-amber-300",
  },
  A: {
    label: "A · Priority",
    short: "Solid multi-year use case — first in line for entry research when a setup appears",
    rank: 1,
    badgeClass: "bg-emerald-100 text-emerald-900 border-emerald-300",
  },
  B: {
    label: "B · Conditional",
    short: "Real niche but weaker decade proof — OK if held; pause poll if no bag / no thesis",
    rank: 2,
    badgeClass: "bg-sky-100 text-sky-900 border-sky-300",
  },
  C: {
    label: "C · Low / pause",
    short: "Weakest relative use case, meme, or closed — do not prioritize new buys",
    rank: 3,
    badgeClass: "bg-slate-200 text-slate-700 border-slate-400",
  },
};

/**
 * Base ticker → tier (defaults to B if unknown).
 * BTC / ETH / XAUT intentionally omitted — price-trend only, not ranked for trades.
 */
const BY_BASE: Record<string, CoinTier> = {
  // S — trade core (S=3)
  SOL: "S",
  LINK: "S",
  AAVE: "S",

  // A — priority research when setup exists
  BNB: "A",
  XRP: "A",
  TRX: "A",
  UNI: "A",
  AVAX: "A",

  // B — conditional / niche / shorter history
  ADA: "B",
  SUI: "B",
  APT: "B",
  NEAR: "B",
  HBAR: "B",
  XLM: "B",
  POL: "B",
  ONDO: "B",
  RENDER: "B",
  INJ: "B",
  ICP: "B",
  HYPE: "B",
  ALGO: "B", // mainnet opt-in PQ helps vs C; product case still not A
  CRO: "B", // Cronos / Crypto.com L1 — real usage, sponsor-linked (like softer BNB)
  QNT: "B", // Quant Overledger — enterprise interoperability niche
  STRK: "B", // Starknet ZK L2 — strong tech; token capture + history keep below A
  TIA: "B", // Celestia modular DA — real niche; short history keeps it under A
  XTZ: "B", // Tezos long-lived PoS L1; weak mindshare vs SOL / ETH family

  // C — weakest on list / closed / safe to drop if no bag
  DOT: "C", // parachain uptake thin — OK to delete if not held
  LTC: "C", // legacy payments — OK to delete if not held
  BCH: "C",
  SHIB: "C",
  ASTER: "C",
  SPX: "C",
  TRUMP: "C",
  TX: "C",

  // Removed from monitoring (if row still exists) — keep low
  GRAM: "C",
  BGB: "C",
  WEMIX: "C",
  XDC: "C",
  SKY: "C",
  VIRTUAL: "C",
  RON: "C",
  ENA: "C",
  XPL: "C",
};

export function baseTickerFromSymbol(symbol: string): string {
  const s = String(symbol || "").toUpperCase().trim();
  if (s.endsWith("PHP")) return s.slice(0, -3);
  return s;
}

/**
 * Hide from Manage UI by default — does NOT pause 3h polling or delete history.
 * - TRUMP / TX / SPX: closed or delisted trade names
 * - BTC / ETH / XAUT: direction anchors only (still polled; not trade-tiered)
 * Keep trackingEnabled = true on these rows so cron / 3h prices continue.
 */
const HIDDEN_FROM_MANAGE_BASES = new Set([
  "TRUMP",
  "TX",
  "SPX",
  "BTC",
  "ETH",
  "XAUT",
]);

/** Trend context only — never S/A/B/C trade priority. Still monitored for price. */
const DIRECTION_ONLY_BASES = new Set(["BTC", "ETH", "XAUT"]);

export function isHiddenFromManage(symbolOrBase: string): boolean {
  return HIDDEN_FROM_MANAGE_BASES.has(baseTickerFromSymbol(symbolOrBase));
}

export function isDirectionOnlyAnchor(symbolOrBase: string): boolean {
  return DIRECTION_ONLY_BASES.has(baseTickerFromSymbol(symbolOrBase));
}

export function getCoinTier(symbolOrBase: string): CoinTier {
  const base = baseTickerFromSymbol(symbolOrBase);
  // Direction anchors are not in BY_BASE trade map; avoid implying A/B priority
  if (DIRECTION_ONLY_BASES.has(base)) return "C";
  return BY_BASE[base] ?? "B";
}

export function getTierMeta(tier: CoinTier): TierMeta {
  return { tier, ...TIER_META[tier] };
}

/** Badge / label for a coin. Direction anchors get a non-trade tier label. */
export function getCoinTierMeta(symbolOrBase: string): TierMeta {
  if (isDirectionOnlyAnchor(symbolOrBase)) {
    return {
      tier: "C",
      label: "— · Direction",
      short: "BTC/ETH/XAUT — price trend only; not ranked for buys; still 3h-polled",
      rank: 99,
      badgeClass: "bg-violet-100 text-violet-900 border-violet-300",
    };
  }
  return getTierMeta(getCoinTier(symbolOrBase));
}

/** Sort helper: S → A → B → C, then name. */
export function compareByTier(
  aSym: string,
  bSym: string,
  aName?: string,
  bName?: string
): number {
  const ra = getCoinTierMeta(aSym).rank;
  const rb = getCoinTierMeta(bSym).rank;
  if (ra !== rb) return ra - rb;
  return String(aName || aSym).localeCompare(String(bName || bSym));
}
