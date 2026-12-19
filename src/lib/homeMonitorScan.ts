/**
 * One bulk scan for Home Monitor board:
 * Near 30d support · RSI oversold · Near 20 SMA · Spot LONG · Bullish · Bearish — top 8 each, then UI merges/dedupes.
 * Bullish / Bearish use the same computeConfluenceSignal bias as the Spot page (LONG* / SHORT*).
 * Results stored in CatalystLog — Home loads snapshot (1 read) unless user re-runs.
 */
import prisma from "@/lib/prisma";
import {
  calculateRSIAt,
  calculateSMAAt,
  computeConfluenceSignal,
  getSupportResistance,
  resolveVolatilityATR,
} from "@/features/chart/Technicals";
import type { ChartPoint } from "@/validators/recordSchema";

export const HOME_MONITOR_PROMPT_ID = "home-monitor-scan";
export const HOME_MONITOR_CATEGORY = "HomeMonitor";

const DAYS = 100;

export type MonitorTag =
  | "support"
  | "rsi"
  | "sma20"
  | "long"
  | "bullish"
  | "bearish"
  | "direction";

export type TradeSide = "long" | "short";

/** Suggested levels for monitor (spot or short) — not auto-orders. */
export type MonitorTradePlan = {
  side: TradeSide;
  entry: number;
  stop: number;
  /** Optional take-profit reference */
  target: number | null;
  note: string;
};

export type MonitorHitBase = {
  symbol: string;
  name: string;
  /** First price when this coin entered the board streak (frozen while it keeps appearing). */
  priceAtScan: number;
  detail: string;
  score: number;
  /**
   * How many consecutive monitor runs this coin has stayed on the board (any tag).
   * 1 = first appearance this streak; increments only while it remains on successive runs.
   */
  stayCount?: number;
  /** Suggested entry / stop from scan (recomputed each run). */
  tradePlan?: MonitorTradePlan;
};

export type NearSupportHit = MonitorHitBase & {
  support: number;
  resistance: number;
  positionPct: number;
};

export type FastPumpHit = MonitorHitBase & {
  sma20: number;
  extensionPct: number;
  oneDayLiftPct: number;
};

export type RsiOversoldHit = MonitorHitBase & {
  rsi: number;
  sma20: number | null;
};

/** Price near / touching 20 SMA — possible cross (prefer from below or fresh touch). */
export type NearSma20Hit = MonitorHitBase & {
  sma20: number;
  distPct: number;
};

/** Spot confluence LONG / STRONG LONG (same engine as Spot page). */
export type LongBiasHit = MonitorHitBase & {
  bias: string;
  confluenceScore: number;
  maxPossibleScore: number;
};

/** Spot confluence SHORT / STRONG SHORT — risk-off / bearish (hold cash; never a short trade). */
export type ShortBiasHit = MonitorHitBase & {
  bias: string;
  confluenceScore: number;
  maxPossibleScore: number;
};

/** BTC / ETH / XAUT — always stored for Home → Market direction anchors. */
export type DirectionAnchorHit = MonitorHitBase & {
  tags: MonitorTag[];
  bias?: string;
  confluenceScore?: number;
  maxPossibleScore?: number;
};

export type HomeMonitorSnapshot = {
  scannedAt: string; // ISO
  scannedAtManila?: string;
  coinCount: number;
  nearSupport: NearSupportHit[];
  fastPump: FastPumpHit[];
  rsiOversold: RsiOversoldHit[];
  /** Top 8 near/touching 20 SMA (added for merged board). */
  nearSma20?: NearSma20Hit[];
  /** Top 8 Spot LONG / STRONG LONG (same confluence as chart). */
  longBias?: LongBiasHit[];
  /**
   * Top 8 bullish (LONG / STRONG LONG) — same hits as longBias; stored for explicit filter.
   * Prefer reading longBias; UI also tags these as "bullish".
   */
  bullishBias?: LongBiasHit[];
  /** Top 8 Spot SHORT / STRONG SHORT (risk-off). */
  shortBias?: ShortBiasHit[];
  /** Always BTC / ETH / XAUT when tracked — market direction flow only. */
  directionAnchors?: DirectionAnchorHit[];
};

function manilaLabel(d = new Date()): string {
  return d.toLocaleString("en-US", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function toDailyPoints(
  rows: { price: number; createdAt: Date }[]
): ChartPoint[] {
  const byDay = new Map<
    string,
    { high: number; low: number; close: number; period: string }
  >();
  for (const r of rows) {
    const m = new Date(r.createdAt.getTime() + 8 * 3600_000);
    const day = m.toISOString().slice(0, 10);
    const p = r.price;
    if (!(p > 0)) continue;
    const prev = byDay.get(day);
    if (!prev) {
      byDay.set(day, { high: p, low: p, close: p, period: day });
    } else {
      prev.high = Math.max(prev.high, p);
      prev.low = Math.min(prev.low, p);
      prev.close = p;
    }
  }
  return [...byDay.values()]
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((b) => ({
      period: b.period,
      label: b.period,
      high: b.high,
      low: b.low,
      close: b.close,
    }));
}


/**
 * Suggest side + entry/stop using Spot confluence + 30d range (same engine as chart).
 * - Bearish bias → short plan
 * - Bullish bias → long plan
 * - Support / RSI oversold without bias → lean long (discount)
 * - Extended upper range without bias → lean short
 */
function suggestTradePlan(
  points: ChartPoint[],
  hint: "support" | "rsi" | "sma20" | "long" | "short" | "neutral" = "neutral"
): MonitorTradePlan | null {
  if (points.length < 8) return null;
  const last = points[points.length - 1];
  const price = last.close ?? last.high;
  if (!(price > 0)) return null;

  const sr = getSupportResistance(points, 30);
  const support = sr?.support ?? null;
  const resistance = sr?.resistance ?? null;
  const atr = resolveVolatilityATR(points, 14);
  const atrBuf =
    atr != null && atr > 0
      ? atr * 1.5
      : support != null && support > 0
        ? support * 0.03
        : price * 0.03;

  let bias = "NEUTRAL";
  let confScore = 0;
  if (points.length >= 20) {
    try {
      const c = computeConfluenceSignal(points, { currentPrice: price, mode: "spot" });
      bias = c.bias || "NEUTRAL";
      confScore = c.score ?? 0;
    } catch {
      /* keep neutral */
    }
  }

  const range =
    support != null && resistance != null && resistance > support
      ? resistance - support
      : null;
  const posInRange =
    range != null && support != null ? (price - support) / range : 0.5;

  let side: TradeSide;
  if (bias.includes("SHORT") || hint === "short") {
    side = "short";
  } else if (bias.includes("LONG") || hint === "long") {
    side = "long";
  } else if (hint === "support" || hint === "rsi") {
    // Discount zone → prefer long unless clearly upper range
    side = posInRange > 0.66 ? "short" : "long";
  } else if (hint === "sma20") {
    side = confScore < 0 || posInRange > 0.6 ? "short" : "long";
  } else {
    side = confScore < 0 || posInRange > 0.55 ? "short" : "long";
  }

  if (side === "long") {
    const entry =
      support != null && support > 0
        ? Math.min(price, support * 1.01)
        : price;
    const stopRaw =
      support != null && support > 0 ? support - atrBuf : price - atrBuf;
    const stop = Math.min(stopRaw, entry * 0.985);
    const target =
      resistance != null && resistance > entry ? resistance : null;
    const note =
      bias.includes("LONG")
        ? `Spot bias ${bias} · long near support`
        : hint === "support" || hint === "rsi"
          ? `Discount zone (${hint}) · lean long · bias ${bias}`
          : `Lean long · bias ${bias}`;
    return {
      side: "long",
      entry: Number(entry.toFixed(6)),
      stop: Number(Math.max(stop, 0).toFixed(6)),
      target: target != null ? Number(target.toFixed(6)) : null,
      note,
    };
  }

  // short
  const entry =
    resistance != null && resistance > 0
      ? Math.max(price, resistance * 0.99)
      : price;
  const stopRaw =
    resistance != null && resistance > 0
      ? resistance + atrBuf
      : price + atrBuf;
  const stop = Math.max(stopRaw, entry * 1.015);
  const target =
    support != null && support < entry ? support : null;
  const note =
    bias.includes("SHORT")
      ? `Spot bias ${bias} · short / risk-off plan`
      : `Lean short · bias ${bias} · upper/weak zone`;
  return {
    side: "short",
    entry: Number(entry.toFixed(6)),
    stop: Number(stop.toFixed(6)),
    target: target != null ? Number(target.toFixed(6)) : null,
    note,
  };
}

function scoreNearSupport(points: ChartPoint[]): Omit<NearSupportHit, "symbol" | "name"> | null {
  if (points.length < 8) return null;
  const slice = points.slice(-30);
  if (slice.length < 8) return null;
  const last = slice[slice.length - 1];
  const price = last.close ?? last.high;
  if (!(price > 0)) return null;
  const prior = slice.length > 1 ? slice.slice(0, -1) : slice;
  const support = Math.min(...prior.map((p) => p.low));
  const resistance = Math.max(...slice.map((p) => p.high));
  if (!(support > 0) || !(resistance > support)) return null;
  const range = resistance - support;
  if (range / support < 0.002) return null;
  const position = (price - support) / range;
  const positionPct = position * 100;
  if (position > 0.33 && position >= 0) return null;
  let detail: string;
  if (position < 0) detail = `Below prior support (${Math.abs(positionPct).toFixed(0)}% under)`;
  else detail = `Near range support (${positionPct.toFixed(0)}% of 30d range)`;
  const score = position < 0 ? 100 + Math.abs(positionPct) : 33 - positionPct;
  return {
    priceAtScan: price,
    support,
    resistance,
    positionPct,
    detail,
    score,
  };
}

function scoreFastPump(points: ChartPoint[]): Omit<FastPumpHit, "symbol" | "name"> | null {
  if (points.length < 22) return null;
  const chartPts = points;
  const i = chartPts.length - 1;
  const price = chartPts[i].close ?? chartPts[i].high;
  const sma20 = calculateSMAAt(chartPts, 20, 0);
  if (sma20 == null || !(sma20 > 0) || !(price > 0) || price <= sma20) return null;
  const extensionPct = ((price - sma20) / sma20) * 100;
  const prev1 = chartPts[Math.max(0, i - 1)].close ?? chartPts[Math.max(0, i - 1)].high;
  const prev3 = chartPts[Math.max(0, i - 3)].close ?? chartPts[Math.max(0, i - 3)].high;
  const oneDayLiftPct = prev1 > 0 ? ((price - prev1) / prev1) * 100 : 0;
  const quickLiftPct = prev3 > 0 ? ((price - prev3) / prev3) * 100 : 0;
  let freshCross = false;
  for (let k = 1; k <= 3; k++) {
    const j = i - k;
    if (j < 0) break;
    const s = calculateSMAAt(chartPts, 20, k);
    const pj = chartPts[j].close ?? chartPts[j].high;
    if (s != null && pj <= s) {
      freshCross = true;
      break;
    }
  }
  const hasImpulse = oneDayLiftPct >= 1.2 || quickLiftPct >= 2.5 || freshCross;
  if (!hasImpulse) return null;
  let score = oneDayLiftPct * 4 + Math.max(0, quickLiftPct) * 1.5;
  if (freshCross) score += 6;
  score += Math.min(Math.max(extensionPct, 0), 8) * 0.4;
  const detail =
    oneDayLiftPct >= 2
      ? `Fast +${oneDayLiftPct.toFixed(1)}% day above 20 SMA — watch cool-down`
      : `Above 20 SMA · +${extensionPct.toFixed(1)}% vs SMA`;
  return {
    priceAtScan: price,
    sma20,
    extensionPct,
    oneDayLiftPct,
    detail,
    score,
  };
}

function scoreRsi(points: ChartPoint[]): Omit<RsiOversoldHit, "symbol" | "name"> | null {
  if (points.length < 20) return null;
  const rsi = calculateRSIAt(points, 14, 0);
  if (rsi == null || rsi > 40) return null;
  const price = points[points.length - 1].close ?? points[points.length - 1].high;
  if (!(price > 0)) return null;
  const sma20 = calculateSMAAt(points, 20, 0);
  const pctBelowSma20 =
    sma20 != null && sma20 > 0 ? ((sma20 - price) / sma20) * 100 : null;
  let score = 40 - rsi;
  if (pctBelowSma20 != null && pctBelowSma20 > 0) score += Math.min(pctBelowSma20, 8) * 0.15;
  const zone = rsi <= 30 ? "oversold" : "leaning oversold";
  const detail =
    pctBelowSma20 != null && pctBelowSma20 > 0
      ? `RSI ${rsi.toFixed(0)} — ${zone} · ${pctBelowSma20.toFixed(1)}% below 20 SMA`
      : `RSI ${rsi.toFixed(0)} — ${zone}`;
  return { priceAtScan: price, rsi, sma20, detail, score };
}

/**
 * Near / touch 20 SMA for possible crossover watch.
 * Band (daily closes): up to ~8% below SMA, or ≤ ~2% above (fresh touch / just crossed).
 * Wider than a pure "touch" so oversold / support names still surface when approaching SMA.
 * Prefer flat-to-rising; de-prioritize already extended above without a fresh cross.
 */
function scoreNearSma20(points: ChartPoint[]): Omit<NearSma20Hit, "symbol" | "name"> | null {
  if (points.length < 20) return null;
  const i = points.length - 1;
  const price = points[i].close ?? points[i].high;
  const sma20 = calculateSMAAt(points, 20, 0);
  if (sma20 == null || !(sma20 > 0) || !(price > 0)) return null;

  const distPct = ((price - sma20) / sma20) * 100;
  // Outside approach band
  if (distPct < -8 || distPct > 2) return null;

  const prev = points[Math.max(0, i - 1)].close ?? points[Math.max(0, i - 1)].high;
  const rising = prev > 0 && price >= prev * 0.997;

  let freshFromBelow = distPct <= 0.2;
  if (distPct > 0) {
    const s1 = calculateSMAAt(points, 20, 1);
    if (s1 != null && prev > 0 && prev <= s1) freshFromBelow = true;
  }
  // Parked above SMA without a recent cross → skip
  if (distPct > 0.8 && !freshFromBelow) return null;

  const absDist = Math.abs(distPct);
  // Closer to the line scores higher (max when ~0%)
  let score = Math.max(0, 8 - absDist) * 10;
  if (rising) score += 5;
  if (distPct >= -1.5 && distPct <= 1) score += 12; // true near-touch
  if (freshFromBelow && distPct > 0) score += 8; // just crossed up
  if (distPct < -5 && !rising) score *= 0.6; // lagging under SMA

  let detail: string;
  if (distPct < -0.25) {
    detail = `${Math.abs(distPct).toFixed(1)}% below 20 SMA — approaching cross`;
  } else if (distPct <= 0.5) {
    detail = `At / touching 20 SMA (${distPct >= 0 ? "+" : ""}${distPct.toFixed(1)}%)`;
  } else {
    detail = `Just above 20 SMA (+${distPct.toFixed(1)}%) — fresh touch zone`;
  }

  return {
    priceAtScan: price,
    sma20,
    distPct,
    detail,
    score,
  };
}

/**
 * Spot LONG / STRONG LONG via the same computeConfluenceSignal as the chart page.
 * Daily bars from poll aggregates; no intraday swing series here (structure is context-only on Spot score anyway).
 */
function scoreLongBias(points: ChartPoint[]): Omit<LongBiasHit, "symbol" | "name"> | null {
  if (points.length < 20) return null;
  const price = points[points.length - 1].close ?? points[points.length - 1].high;
  if (!(price > 0)) return null;
  const c = computeConfluenceSignal(points, { currentPrice: price, mode: "spot" });
  if (!c.bias.includes("LONG")) return null;
  // Prefer stronger scores; STRONG LONG ranks above LONG at same numeric score
  const strongBonus = c.bias === "STRONG LONG" ? 20 : 0;
  const score = c.score * 10 + strongBonus + (c.confidence || 0) * 5;
  const detail =
    c.bias === "STRONG LONG"
      ? `STRONG LONG · score ${c.score >= 0 ? "+" : ""}${c.score}/±${c.maxPossibleScore}`
      : `LONG · score ${c.score >= 0 ? "+" : ""}${c.score}/±${c.maxPossibleScore}`;
  return {
    priceAtScan: price,
    bias: c.bias,
    confluenceScore: c.score,
    maxPossibleScore: c.maxPossibleScore,
    detail,
    score,
  };
}

/** Spot SHORT / STRONG SHORT — same engine as chart; used for short-side entry/stop plans. */
function scoreShortBias(points: ChartPoint[]): Omit<ShortBiasHit, "symbol" | "name"> | null {
  if (points.length < 20) return null;
  const price = points[points.length - 1].close ?? points[points.length - 1].high;
  if (!(price > 0)) return null;
  const c = computeConfluenceSignal(points, { currentPrice: price, mode: "spot" });
  if (!c.bias.includes("SHORT")) return null;
  const strongBonus = c.bias === "STRONG SHORT" ? 20 : 0;
  // More negative score → higher priority on bearish list
  const score = Math.abs(c.score) * 10 + strongBonus + (c.confidence || 0) * 5;
  const detail =
    c.bias === "STRONG SHORT"
      ? `STRONG SHORT · score ${c.score}/±${c.maxPossibleScore} · risk-off`
      : `SHORT · score ${c.score}/±${c.maxPossibleScore} · risk-off`;
  return {
    priceAtScan: price,
    bias: c.bias,
    confluenceScore: c.score,
    maxPossibleScore: c.maxPossibleScore,
    detail,
    score,
  };
}

export async function loadHomeMonitorSnapshot(): Promise<HomeMonitorSnapshot | null> {
  try {
    const log = await prisma.catalystLog.findUnique({
      where: { promptId: HOME_MONITOR_PROMPT_ID },
    });
    if (!log?.response) return null;
    const j = JSON.parse(log.response) as HomeMonitorSnapshot;
    if (!j?.scannedAt) return null;
    // Normalize older snapshots that pre-date nearSma20
    if (!Array.isArray(j.nearSma20)) j.nearSma20 = [];
    if (!Array.isArray(j.longBias)) j.longBias = [];
    if (!Array.isArray(j.bullishBias)) j.bullishBias = j.longBias || [];
    if (!Array.isArray(j.shortBias)) j.shortBias = [];
    if (!Array.isArray(j.directionAnchors)) j.directionAnchors = [];
    if (!Array.isArray(j.nearSupport)) j.nearSupport = [];
    if (!Array.isArray(j.rsiOversold)) j.rsiOversold = [];
    if (!Array.isArray(j.fastPump)) j.fastPump = [];
    return j;
  } catch {
    return null;
  }
}

/**
 * From previous snapshot: first-seen scan price + consecutive stay count per symbol
 * (union of all category lists). Used so re-runs freeze priceAtScan and bump stayCount.
 */
function previousBoardStreak(
  prev: HomeMonitorSnapshot | null
): Map<string, { priceAtScan: number; stayCount: number }> {
  const map = new Map<string, { priceAtScan: number; stayCount: number }>();
  if (!prev) return map;
  const lists: MonitorHitBase[][] = [
    prev.nearSupport || [],
    prev.rsiOversold || [],
    prev.nearSma20 || [],
    prev.longBias || [],
    prev.bullishBias || [],
    prev.shortBias || [],
    prev.directionAnchors || [],
    prev.fastPump || [],
  ];
  for (const list of lists) {
    for (const h of list) {
      const key = (h.symbol || "").toUpperCase();
      if (!key || !(h.priceAtScan > 0)) continue;
      const stay = Math.max(1, h.stayCount ?? 1);
      const cur = map.get(key);
      if (!cur) {
        map.set(key, { priceAtScan: h.priceAtScan, stayCount: stay });
      } else {
        // Keep earliest frozen price; take max stay if lists disagree
        cur.stayCount = Math.max(cur.stayCount, stay);
      }
    }
  }
  return map;
}

function applyStreak<T extends MonitorHitBase>(
  hits: T[],
  prevMap: Map<string, { priceAtScan: number; stayCount: number }>
): T[] {
  return hits.map((h) => {
    const key = (h.symbol || "").toUpperCase();
    const prev = prevMap.get(key);
    if (prev && prev.priceAtScan > 0) {
      return {
        ...h,
        priceAtScan: prev.priceAtScan,
        stayCount: prev.stayCount + 1,
      };
    }
    return { ...h, stayCount: 1 };
  });
}

export async function runHomeMonitorScan(): Promise<HomeMonitorSnapshot> {
  const prevSnap = await loadHomeMonitorSnapshot();
  const prevMap = previousBoardStreak(prevSnap);

  const cutoff = new Date(Date.now() - DAYS * 24 * 3600_000);
  let coins: { id: number; symbol: string; name: string }[];
  try {
    coins = await prisma.coin.findMany({
      where: { trackingEnabled: true },
      select: { id: true, symbol: true, name: true },
      orderBy: { symbol: "asc" },
    });
  } catch {
    coins = await prisma.coin.findMany({
      select: { id: true, symbol: true, name: true },
      orderBy: { symbol: "asc" },
    });
  }
  const active = coins; // include BTC/ETH/XAUT as direction anchors
  const ids = active.map((c) => c.id);
  const records = await prisma.record.findMany({
    where: { coinId: { in: ids }, createdAt: { gte: cutoff } },
    select: { coinId: true, price: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const byCoin = new Map<number, { price: number; createdAt: Date }[]>();
  for (const r of records) {
    const arr = byCoin.get(r.coinId) || [];
    arr.push({ price: r.price, createdAt: r.createdAt });
    byCoin.set(r.coinId, arr);
  }

  const near: NearSupportHit[] = [];
  const pump: FastPumpHit[] = [];
  const rsiHits: RsiOversoldHit[] = [];
  const smaHits: NearSma20Hit[] = [];
  const longHits: LongBiasHit[] = [];
  const shortHits: ShortBiasHit[] = [];
  const directionHits: DirectionAnchorHit[] = [];
  const DIRECTION_SET = new Set(["BTCPHP", "ETHPHP", "XAUTPHP"]);

  for (const c of active) {
    const rows = byCoin.get(c.id) || [];
    const points = toDailyPoints(rows);
    const name = c.name || c.symbol.replace(/PHP$/i, "");
    const symU = c.symbol.toUpperCase();
    const ns = scoreNearSupport(points);
    if (ns) {
      const plan = suggestTradePlan(points, "support");
      near.push({ symbol: c.symbol, name, ...ns, tradePlan: plan ?? undefined });
    }
    const fp = scoreFastPump(points);
    if (fp) {
      const plan = suggestTradePlan(points, "sma20");
      pump.push({ symbol: c.symbol, name, ...fp, tradePlan: plan ?? undefined });
    }
    const rs = scoreRsi(points);
    if (rs) {
      const plan = suggestTradePlan(points, "rsi");
      rsiHits.push({ symbol: c.symbol, name, ...rs, tradePlan: plan ?? undefined });
    }
    const sm = scoreNearSma20(points);
    if (sm) {
      const plan = suggestTradePlan(points, "sma20");
      smaHits.push({ symbol: c.symbol, name, ...sm, tradePlan: plan ?? undefined });
    }
    const lg = scoreLongBias(points);
    if (lg) {
      const plan = suggestTradePlan(points, "long");
      longHits.push({ symbol: c.symbol, name, ...lg, tradePlan: plan ?? undefined });
    }
    const sh = scoreShortBias(points);
    if (sh) {
      const plan = suggestTradePlan(points, "short");
      shortHits.push({ symbol: c.symbol, name, ...sh, tradePlan: plan ?? undefined });
    }

    // Always capture BTC / ETH / XAUT for Market direction anchors (even if not in top-8 lists)
    if (DIRECTION_SET.has(symU) && points.length >= 14) {
      const last = points[points.length - 1];
      const price = last.close ?? last.high;
      if (price > 0) {
        const conf = computeConfluenceSignal(points);
        const tags: MonitorTag[] = ["direction"];
        if (ns) tags.push("support");
        if (rs) tags.push("rsi");
        if (sm) tags.push("sma20");
        if (lg) {
          tags.push("long");
          tags.push("bullish");
        }
        if (sh) tags.push("bearish");
        const hint =
          sh != null
            ? "short"
            : lg != null
              ? "long"
              : ns != null
                ? "support"
                : rs != null
                  ? "rsi"
                  : sm != null
                    ? "sma20"
                    : "neutral";
        const plan = suggestTradePlan(points, hint as "support" | "rsi" | "sma20" | "long" | "short" | "neutral");
        const parts: string[] = [];
        if (sm) parts.push(sm.detail);
        if (rs) parts.push(rs.detail);
        if (ns) parts.push(ns.detail);
        parts.push(
          `${conf.bias} · score ${conf.score >= 0 ? "+" : ""}${conf.score}/±${conf.maxPossibleScore}${
            conf.bias.includes("SHORT") ? " · risk-off" : conf.bias.includes("LONG") ? " · constructive" : ""
          }`
        );
        directionHits.push({
          symbol: c.symbol,
          name,
          priceAtScan: price,
          detail: parts.filter(Boolean).join(" · "),
          score: conf.score,
          tags,
          bias: conf.bias,
          confluenceScore: conf.score,
          maxPossibleScore: conf.maxPossibleScore,
          tradePlan: plan ?? undefined,
        });
      }
    }
  }

  // Stable order BTC → ETH → XAUT
  directionHits.sort((a, b) => {
    const order = ["BTCPHP", "ETHPHP", "XAUTPHP"];
    return order.indexOf(a.symbol.toUpperCase()) - order.indexOf(b.symbol.toUpperCase());
  });

  near.sort((a, b) => b.score - a.score);
  pump.sort((a, b) => b.score - a.score);
  rsiHits.sort((a, b) => b.score - a.score);
  smaHits.sort((a, b) => b.score - a.score);
  longHits.sort((a, b) => b.score - a.score);
  shortHits.sort((a, b) => b.score - a.score);

  const now = new Date();
  const snapshot: HomeMonitorSnapshot = {
    scannedAt: now.toISOString(),
    scannedAtManila: manilaLabel(now),
    coinCount: active.length,
    // Preserve first priceAtScan + bump stayCount when coin was on last board
    nearSupport: applyStreak(near, prevMap), // all near-support hits (not top-8 only)
    // All hits (not top-8): Monitor board filters by label
    fastPump: applyStreak(pump, prevMap), // above 20 SMA + same-day / quick lift (short-watch)
    rsiOversold: applyStreak(rsiHits, prevMap),
    nearSma20: applyStreak(smaHits.slice(0, 8), prevMap),
    longBias: applyStreak(longHits.slice(0, 8), prevMap),
    // Bullish = same Spot LONG list (explicit category for filters)
    bullishBias: applyStreak(longHits.slice(0, 8), prevMap),
    shortBias: applyStreak(shortHits.slice(0, 8), prevMap),
    // BTC / ETH / XAUT → Home “Market direction anchors” (monitor detail + live 3h price on UI)
    directionAnchors: applyStreak(directionHits, prevMap) as DirectionAnchorHit[],
  };

  await prisma.catalystLog.upsert({
    where: { promptId: HOME_MONITOR_PROMPT_ID },
    create: {
      promptId: HOME_MONITOR_PROMPT_ID,
      category: HOME_MONITOR_CATEGORY,
      response: JSON.stringify(snapshot),
    },
    update: {
      category: HOME_MONITOR_CATEGORY,
      response: JSON.stringify(snapshot),
    },
  });

  return snapshot;
}
