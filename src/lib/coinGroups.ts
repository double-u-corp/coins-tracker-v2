/**
 * Official monitored classification (31 coins).
 * Primary group is fixed; news tags overlap and do not change the group.
 */

export type CoinGroup = "btc" | "alts" | "ai" | "quantum" | "independent" | "gold";

export type NewsTag = "ai" | "quantum";

/** Groups that vote in general alt breadth / peer hard gates for market tape. */
export const VOTING_GROUPS: CoinGroup[] = ["alts"];

/** Groups that can still produce group-scoped trade ideas when they have a clear side. */
export const IDEA_GROUPS: CoinGroup[] = ["btc", "alts", "ai", "quantum", "independent", "gold"];

/** Groups whose trade side follows BTC / market lean. */
export const BTC_LED_GROUPS: CoinGroup[] = ["btc", "alts"];

/** Groups with their own lean (no BTC hard gate on side choice). */
export const OWN_LEAN_GROUPS: CoinGroup[] = ["ai", "quantum", "independent", "gold"];


export const GROUP_LABEL: Record<CoinGroup, string> = {
  btc: "BTC (reference)",
  alts: "ALTS (general alts)",
  ai: "AI",
  quantum: "Quantum",
  independent: "Independent",
  gold: "Gold",
};

export const NEWS_TAG_LABEL: Record<NewsTag, string> = {
  ai: "AI",
  quantum: "Quantum / post-quantum",
};

/** Base symbol → primary group */
export const DEFAULT_GROUP_BY_BASE: Record<string, CoinGroup> = {
  BTC: "btc",
  ETH: "alts",
  BCH: "alts",
  BNB: "alts",
  SOL: "alts",
  XRP: "alts",
  ADA: "alts",
  AVAX: "alts",
  LINK: "alts",
  SUI: "alts",
  APT: "alts",
  NEAR: "ai",
  INJ: "alts",
  ICP: "ai",
  HBAR: "alts",
  XTZ: "alts",
  TIA: "alts",
  POL: "alts",
  UNI: "alts",
  AAVE: "alts",
  AVE: "alts",
  ASTER: "alts",
  XLM: "alts",
  QNT: "alts",
  RENDER: "ai",
  SHIB: "alts",
  ONDO: "alts",
  ALGO: "alts",
  STRK: "quantum",
  HYPE: "independent",
  TRX: "independent",
  XAUT: "gold",
};

export const DEFAULT_GROUP_BY_NAME: Record<string, CoinGroup> = {
  bitcoin: "btc",
  ethereum: "alts",
  "bitcoin cash": "alts",
  bnb: "alts",
  solana: "alts",
  ripple: "alts",
  cardano: "alts",
  avalanche: "alts",
  chainlink: "alts",
  sui: "alts",
  aptos: "alts",
  "near protocol": "ai",
  injective: "alts",
  "internet computer": "ai",
  hedera: "alts",
  tezos: "alts",
  celestia: "alts",
  polygon: "alts",
  uniswap: "alts",
  aave: "alts",
  aster: "alts",
  stellar: "alts",
  quant: "alts",
  "render network": "ai",
  render: "ai",
  shiba: "alts",
  "shiba inu": "alts",
  ondo: "alts",
  algorand: "alts",
  starknet: "quantum",
  hype: "independent",
  tron: "independent",
};

/** News tags (do not change primary group) */
export const NEWS_TAGS_BY_BASE: Record<string, NewsTag[]> = {
  RENDER: ["ai"],
  NEAR: ["ai", "quantum"],
  ICP: ["ai"],
  STRK: ["quantum"],
  ALGO: ["quantum"],
  SUI: ["quantum"],
};

export function baseOfSymbol(symbol: string): string {
  const s = symbol.toUpperCase().replace(/[-_]/g, "");
  for (const q of ["USDT", "PHP", "USD", "USDC"]) {
    if (s.endsWith(q) && s.length > q.length) return s.slice(0, -q.length);
  }
  return s;
}

export function groupOf(name: string, symbol: string): CoinGroup {
  const byName = DEFAULT_GROUP_BY_NAME[name.trim().toLowerCase()];
  if (byName) return byName;
  const base = baseOfSymbol(symbol);
  return DEFAULT_GROUP_BY_BASE[base] ?? "alts";
}

export function newsTagsOf(name: string, symbol: string): NewsTag[] {
  const base = baseOfSymbol(symbol);
  return NEWS_TAGS_BY_BASE[base] ?? [];
}

export type PeerSide = "bullish" | "bearish" | "mixed";

export type GroupBreadth = {
  group: CoinGroup;
  n: number;
  bull: number;
  bear: number;
  mixed: number;
  side: PeerSide;
  bullShare: number | null;
};

/**
 * Breadth from 15m labels.
 * Strong side = ≥65% of decisive names, with at least 2 decisive — except groups with n=1:
 * a single decisive label is enough for that group's side.
 */
export function breadthOfGroup(group: CoinGroup, members: { label15: string }[]): GroupBreadth {
  let bull = 0,
    bear = 0,
    mixed = 0;
  for (const m of members) {
    const l = m.label15 || "";
    if (l === "LONG" || l === "MONITOR LONG") bull++;
    else if (l === "SHORT" || l === "MONITOR SHORT") bear++;
    else mixed++;
  }
  const n = members.length;
  const decisive = bull + bear;
  const bullShare = decisive > 0 ? bull / decisive : null;
  let side: PeerSide = "mixed";
  if (n === 1 && decisive === 1) {
    side = bull === 1 ? "bullish" : "bearish";
  } else if (decisive >= 2 && bullShare != null) {
    if (bullShare >= 0.65) side = "bullish";
    else if (bullShare <= 0.35) side = "bearish";
  }
  return { group, n, bull, bear, mixed, side, bullShare };
}

/**
 * Hard gate for trade ideas.
 * Clear against-side within the coin's own group skips the idea.
 * ALTS with fewer than 2 decisive labels does not hard-block.
 */
export function peerHardGate(
  coinGroup: CoinGroup,
  ideaSide: "LONG" | "SHORT",
  groups: GroupBreadth[],
): { ok: boolean; reason?: string } {
  const own = groups.find((g) => g.group === coinGroup);
  if (!own || own.n < 1) return { ok: true };

  const against = ideaSide === "LONG" ? "bearish" : "bullish";

  if (own.side === against && own.bull + own.bear >= 1) {
    if (coinGroup === "alts" && own.bull + own.bear < 2) return { ok: true };
    return {
      ok: false,
      reason: `${GROUP_LABEL[coinGroup]} is ${own.side} (${own.bull} bull / ${own.bear} bear on 15m) — against this ${ideaSide}`,
    };
  }

  return { ok: true };
}
