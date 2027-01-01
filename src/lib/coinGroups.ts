/**
 * Default peer groups for the personal Bitget desk.
 * TX / TRUMP / SPX are intentionally omitted (not used).
 * Match by base symbol (BTC, SOL, …) or common display name.
 */

export type CoinGroup =
  | "btc"
  | "eth"
  | "l1"
  | "ai"
  | "defi"
  | "payments"
  | "meme"
  | "rwa"
  | "other";

/** Groups that vote in market lean / hard gates. rwa + other do not vote. */
export const VOTING_GROUPS: CoinGroup[] = ["btc", "eth", "l1", "ai", "defi", "payments", "meme"];

export const GROUP_LABEL: Record<CoinGroup, string> = {
  btc: "BTC beta",
  eth: "ETH / L2",
  l1: "Alt L1",
  ai: "AI theme",
  defi: "DeFi / infra",
  payments: "Payments rails",
  meme: "Meme",
  rwa: "RWA / gold",
  other: "Other",
};

/** Base symbol (no quote) → group. */
export const DEFAULT_GROUP_BY_BASE: Record<string, CoinGroup> = {
  BTC: "btc",
  BCH: "btc",
  ETH: "eth",
  POL: "eth",
  STRK: "eth",
  SOL: "l1",
  BNB: "l1",
  AVAX: "l1",
  APT: "l1",
  SUI: "l1",
  NEAR: "l1",
  INJ: "l1",
  ADA: "l1",
  ALGO: "l1",
  ICP: "l1",
  HBAR: "l1",
  XTZ: "l1",
  TIA: "l1",
  RENDER: "ai",
  AAVE: "defi",
  AVE: "defi", // display alias
  UNI: "defi",
  LINK: "defi",
  HYPE: "defi",
  ASTER: "defi", // trading platform
  XRP: "payments",
  XLM: "payments",
  TRX: "payments",
  SHIB: "meme",
  XAUT: "rwa",
  ONDO: "rwa",
  QNT: "other",
};

/** Display-name overrides when the base symbol is ambiguous. */
export const DEFAULT_GROUP_BY_NAME: Record<string, CoinGroup> = {
  bitcoin: "btc",
  "bitcoin cash": "btc",
  ethereum: "eth",
  polygon: "eth",
  starknet: "eth",
  solana: "l1",
  bnb: "l1",
  avalanche: "l1",
  aptos: "l1",
  sui: "l1",
  "near protocol": "l1",
  injective: "l1",
  cardano: "l1",
  algorand: "l1",
  "internet computer": "l1",
  hedera: "l1",
  tezos: "l1",
  celestia: "l1",
  "render network": "ai",
  render: "ai",
  aave: "defi",
  uniswap: "defi",
  chainlink: "defi",
  hype: "defi",
  aster: "defi",
  ripple: "payments",
  stellar: "payments",
  tron: "payments",
  shiba: "meme",
  "shiba inu": "meme",
  ondo: "rwa",
  quant: "other",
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
  return DEFAULT_GROUP_BY_BASE[base] ?? "other";
}

export type PeerSide = "bullish" | "bearish" | "mixed";

export type GroupBreadth = {
  group: CoinGroup;
  n: number;
  bull: number;
  bear: number;
  mixed: number;
  side: PeerSide;
  /** bull share of decisive (bull+bear) names; null if none decisive */
  bullShare: number | null;
};

/**
 * Breadth from 15m labels (LONG/MONITOR LONG = bull, SHORT/MONITOR SHORT = bear).
 * Strong side = ≥65% of decisive names on one side, with at least 2 decisive.
 */
export function breadthOfGroup(
  group: CoinGroup,
  members: { label15: string }[],
): GroupBreadth {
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
  if (decisive >= 2 && bullShare != null) {
    if (bullShare >= 0.65) side = "bullish";
    else if (bullShare <= 0.35) side = "bearish";
  }
  return { group, n, bull, bear, mixed, side, bullShare };
}

export function peerHardGate(
  coinGroup: CoinGroup,
  ideaSide: "LONG" | "SHORT",
  groups: GroupBreadth[],
): { ok: boolean; reason?: string } {
  // rwa / other: no peer hard gate
  if (coinGroup === "rwa" || coinGroup === "other") return { ok: true };

  const own = groups.find((g) => g.group === coinGroup);
  if (!own || own.n < 2) return { ok: true };

  const against = ideaSide === "LONG" ? "bearish" : "bullish";
  const withUs = ideaSide === "LONG" ? "bullish" : "bearish";

  // Own cluster clearly against this idea → skip
  if (own.side === against && (own.bull + own.bear) >= 2) {
    return {
      ok: false,
      reason: `${GROUP_LABEL[coinGroup]} peers are ${own.side} (${own.bull} bull / ${own.bear} bear on 15m) — against this ${ideaSide}`,
    };
  }

  // L1 idea when L1 cluster is strongly the other way (extra explicit for SOL/BNB-style tape)
  if (coinGroup === "l1") {
    const l1 = groups.find((g) => g.group === "l1");
    if (l1 && l1.side === against && l1.bull + l1.bear >= 3) {
      return {
        ok: false,
        reason: `Alt L1 tape is ${l1.side} (${l1.bull}/${l1.bear}) — no ${ideaSide} on L1 peers`,
      };
    }
  }

  // Theme groups (ai / meme): still gate if own group is hard against
  if ((coinGroup === "ai" || coinGroup === "meme") && own.side === against) {
    return {
      ok: false,
      reason: `${GROUP_LABEL[coinGroup]} theme is ${own.side} — skip this ${ideaSide}`,
    };
  }

  // Soft pass when peers agree (caller may boost); hard gate only blocks
  void withUs;
  return { ok: true };
}
