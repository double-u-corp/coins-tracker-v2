import { BUDGET_USDT, planTrade, type PlanResult, type Range } from "./positionSize";
import { GROUP_LABEL, IDEA_GROUPS, BTC_LED_GROUPS, OWN_LEAN_GROUPS, groupOf, peerHardGate, type CoinGroup, type GroupBreadth } from "@/lib/coinGroups";
import type { TrendShort } from "./trendAge";

export type Candle1H = { open: number; high: number; low: number; close: number; ts: number };
export type CoinSnap = {
  name: string; symbol: string; price: number | null; // symbol is the Bitget pair, for example SOLUSDT
  labels: { m15: string; h1: string; h4: string }; // LONG | SHORT | MONITOR LONG | MONITOR SHORT | WAIT | ""
  rsi1h: number | null; atr1h: number | null;
  candle: Candle1H | null; // last completed 1H candle, for the wick
  rise4h: number | null; // % change over the last 4 hourly candles
  candle4h: Candle1H | null; atr4h: number | null; rise4h4: number | null; // the same for the 4H timeframe (rise over the last 4 candles of 4H)
  dir15: string | null; dir1h: string | null; hourPct: number | null; // 15m / 1H direction and the move over the last hour
  trend1h?: TrendShort | null; trend4h?: TrendShort | null; // when the MACD momentum turned and how far the move has gone
  book: { bidsPct: number; fillsBuyPct: number | null } | null;
  flaggedConfirmed: boolean;
  /** Lowest low of ~30 completed daily candles; near = within 2.5%, at = within 1%. */
  support30?: { low: number; distPct: number; near: boolean; at: boolean } | null;
  /** 1H price above SMA20 and close (bullish pullback / imminent touch from above). */
  sma20touch?: { sma20: number; distPct: number; near: boolean; touching: boolean; smaUp: boolean } | null;
  peerGroup?: CoinGroup;
};
export type SummaryInput = {
  moodLabel: string;
  btc: { m15Pct: number | null; hourPct: number | null; dir15: string | null; dir1h: string | null } | null;
  breadth15: { bull: number; bear: number; n: number } | null;
  whale: { m15: number | null; h1: number | null } | null;
  coins: CoinSnap[]; leverage: number; mode: "isolated" | "cross"; now?: number;
  priceAt?: number; // when the prices were loaded: the entry prices in the note are from this moment
  trendMd?: string[]; // the "how long has this been going on" section, built from the saved candle history
  sources?: Source[]; // when each kind of data was loaded, and whether it was fresh enough to use
  active?: ActiveIdea[]; // earlier ideas still being monitored: they are not suggested again
  staleLimit?: string; // how old counts as old, in words: "this run" or "15 minutes"
  peerGroups?: GroupBreadth[]; // 15m breadth by default coin group (hard gates + note)
  /** Per-group estimated buy pressure from buyers-vs-sellers flow (last 15m / 1H). */
  groupFlow?: { group: CoinGroup; buyPct15: number | null; buyPct1h: number | null; side: "bullish" | "bearish" | "mixed" }[];
};

export type Source = { name: string; at: number | null; fresh: boolean; used: boolean };
type Plan = Extract<PlanResult, { ok: true }>;
export type Idea = { name: string; side: "LONG" | "SHORT"; tier: 1 | 2 | 3; why: string[]; warn: string[]; trend: string | null; plan: Plan };
/** A trade idea from an earlier run that is not finished yet (still open or still monitoring after TP1). */
export type ActiveIdea = { name: string; side: "LONG" | "SHORT"; kind: "lean" | "hammer"; group: string; at: number; entry: number; sl: number; status: string };
export type HammerIdea = {
  name: string; tf: "1H" | "4H"; side: "LONG" | "SHORT"; shape: "lower" | "upper";
  pattern: "hammer" | "inverted hammer" | "hanging man" | "shooting star";
  trend: "up" | "down"; wickAtr: number; wickPct: number; bodyPct: number; otherWickPct: number;
  trigger: number; triggered: boolean; ageMin: number; openTs: number; closeTs: number; candle: Candle1H; price: number; plan: Plan;
  book: CoinSnap["book"]; trendAge: string | null;
};
/** Exact levels of one suggested trade (the middle of each range), kept so the idea can be checked against later prices. */
export type Tracked = {
  id: string; name: string; symbol: string; kind: "lean" | "hammer"; group: string; side: "LONG" | "SHORT";
  entry: number; sl: number; tp1: number; tp: number; be: number; at: number;
  /** Position size from the calculator (fixed margin × leverage / entry). */
  coins?: number;
  marginUsdt?: number;
  notionalUsdt?: number;
  leverage?: number;
  mode?: "isolated" | "cross";
  /** Hammer only: null = lean idea; false = still watching for confirm close; true = confirmed, levels are live. */
  confirmed: boolean | null;
  /** Hammer confirm level (next TF candle must close beyond this). */
  trigger?: number;
  /** Pattern timeframe length in ms (1H = 36e5, 4H = 144e5). */
  tfMs?: number;
  /** Open time of the pattern candle (confirm candles must start after this bar closes). */
  patternTs?: number;
};
export type Summary = { lean: "bullish" | "bearish" | "mixed"; score: number; reasons: string[]; ideas: Idea[]; hammers: HammerIdea[]; tracked: Tracked[]; skipped: string[]; text: string };

const sign = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });
const rng = (r: Range) => (r.lo === r.hi ? px(r.lo) : `${px(r.lo)} to ${px(r.hi)}`);
const usd = (r: Range) => `${r.lo.toFixed(1)} to ${r.hi.toFixed(1)} USDT`;
const slNote = (p: Plan) => (p.slBasis === "wick" ? "just beyond the 1H wick, " : p.slBasis === "wick-capped" ? "the wick is very long, so the SL is capped at 2.5x the average range and sits inside it, " : "");

/** Plan lines shared by both kinds of idea, as markdown bullets. */
function planLines(p: Plan, entry: number, leverage: number, mode: string): string[] {
  return [
    `- **Entry:** about ${px(entry)}`,
    `- **SL:** ${rng(p.sl)} (${slNote(p)}lose about ${usd(p.loss)})`,
    `- **TP1:** ${rng(p.tp1)}${p.tp1Basis === "wick" ? " (the last candle's wick tip)" : ""}. When it is reached, move the SL to break-even, about ${px(p.breakEven)}`,
    `- **TP:** ${rng(p.tp)} (gain about ${usd(p.gain)})`,
    `- **Size:** about ${px(p.coins)} coins (${BUDGET_USDT} USDT margin at ${leverage}x ${mode})`,
    ...(p.liqFirst ? ["- **Warning:** liquidation can come before this SL at this leverage. Use a lower leverage or a smaller SL."] : []),
  ];
}

const FRAMES = [["1H", 36e5], ["4H", 144e5]] as const;
const clock = (t: number) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * Hammer, inverted hammer, hanging man and shooting star on the last completed 1H and 4H candles.
 * Hammer and hanging man: small body at the top, long lower wick. Inverted hammer and shooting star: small body at the bottom, long upper wick.
 * The name depends on what came before: after a fall the shapes are the hammer and inverted hammer (point up, LONG);
 * after a rise they are the hanging man and shooting star (point down, SHORT). With no clear trend before them they are not counted.
 */
function hammerWatch(i: SummaryInput, now: number): { found: HammerIdea[]; noTrend: string[]; skipped: string[] } {
  const found: HammerIdea[] = [];
  const noTrend: string[] = [];
  const skipped: string[] = [];
  const monitored = new Set((i.active ?? []).map((a) => `${a.name}|${a.side}`));
  for (const c of i.coins) {
    if (c.price == null) continue;
    for (const [tf, ms] of FRAMES) {
      const k = tf === "1H" ? c.candle : c.candle4h, atr = tf === "1H" ? c.atr1h : c.atr4h, rise = tf === "1H" ? c.rise4h : c.rise4h4;
      if (!k || !(atr && atr > 0)) continue;
      const range = k.high - k.low;
      if (!(range > 0)) continue;
      const body = Math.abs(k.close - k.open);
      const upper = k.high - Math.max(k.open, k.close), lower = Math.min(k.open, k.close) - k.low;
      if (body / range < 0.05 || body / range > 0.3) continue; // visible small body (not a doji, not a large body)
      const shape = lower >= 2 * body && lower >= 0.55 * range && upper <= 0.2 * range ? "lower"
        : upper >= 2 * body && upper >= 0.55 * range && lower <= 0.2 * range ? "upper" : null;
      if (!shape) continue;
      const wick = shape === "lower" ? lower : upper;
      const wickAtr = wick / atr;
      if (wickAtr < 1.0) continue; // rejection wick at least 1x a normal bar of this TF
      const atrPct = (atr / k.close) * 100;
      const trend = rise == null ? "flat" : rise >= atrPct ? "up" : rise <= -atrPct ? "down" : "flat";
      if (trend === "flat") { noTrend.push(`${c.name} ${tf} (long ${shape} wick)`); continue; }
      const pattern = shape === "lower" ? (trend === "down" ? "hammer" : "hanging man") : trend === "up" ? "shooting star" : "inverted hammer";
      const side = trend === "down" ? "LONG" : "SHORT"; // after a fall both point up, after a rise both point down
      const trigger = side === "LONG" ? k.high : k.low;
      if (monitored.has(`${c.name}|${side}`)) continue; // already being monitored in the same direction, so it is not suggested again
      // Book must not lean against; when fills exist they must also support the side
      if (c.book) {
        const bookMine = side === "LONG" ? c.book.bidsPct : 100 - c.book.bidsPct;
        if (bookMine < 50) { skipped.push(`${c.name} ${tf} ${pattern} (order book ${c.book.bidsPct.toFixed(0)}% bids)`); continue; }
        if (c.book.fillsBuyPct != null) {
          const fillMine = side === "LONG" ? c.book.fillsBuyPct : 100 - c.book.fillsBuyPct;
          if (fillMine < 52) { skipped.push(`${c.name} ${tf} ${pattern} (recent trades ${c.book.fillsBuyPct.toFixed(0)}% buys)`); continue; }
        }
      }
      const plan = planTrade({ budgetUsdt: BUDGET_USDT, leverage: i.leverage, entry: c.price, dir: side, atr, candle: k, mode: i.mode });
      if (!plan.ok) continue;
      found.push({
        name: c.name, tf, side, shape, pattern, trend, wickAtr, wickPct: (wick / range) * 100, bodyPct: (body / range) * 100,
        otherWickPct: ((shape === "lower" ? upper : lower) / range) * 100, trigger,
        triggered: side === "LONG" ? c.price > trigger : c.price < trigger,
        ageMin: Math.max(0, Math.round((now - (k.ts + ms)) / 60_000)), openTs: k.ts, closeTs: k.ts + ms, candle: k, price: c.price, plan, book: c.book, trendAge: (tf === "1H" ? c.trend1h : c.trend4h)?.short ?? null,
      });
    }
  }
  // Longest wick first, next to a normal candle of its own size
  return { found: found.sort((a, b) => b.wickAtr - a.wickAtr), noTrend, skipped };
}

/** A rule-based markdown note from one finished run: the market lean, coins that fit it, and 1H wick rejections. */
export function buildSummary(i: SummaryInput): Summary {
  const now = i.now ?? Date.now();
  // Five short-term checks, each worth +1, 0 or -1. The total decides the lean.
  type Check = { name: string; detail: string; pts: number };
  const checks: Check[] = [];
  const label = i.moodLabel;
  checks.push({ name: "Market label on the page", detail: label || "n/a", pts: label === "Bullish" ? 1 : label === "Bearish" ? -1 : 0 });
  const hp = i.btc?.hourPct ?? null;
  checks.push({ name: "BTC move over the last hour (needs 0.3% or more)", detail: hp == null ? "no data" : sign(hp), pts: hp == null ? 0 : hp >= 0.3 ? 1 : hp <= -0.3 ? -1 : 0 });
  const d15 = i.btc?.dir15 ?? "n/a", d1h = i.btc?.dir1h ?? "n/a";
  checks.push({ name: "BTC direction on 15m and 1H (both must agree)", detail: `15m ${d15}, 1H ${d1h}`, pts: d15 === "Bullish" && d1h === "Bullish" ? 1 : d15 === "Bearish" && d1h === "Bearish" ? -1 : 0 });
  const br = i.breadth15 && i.breadth15.n > 0 ? (i.breadth15.bull - i.breadth15.bear) / i.breadth15.n : null;
  checks.push({ name: "15m breadth (needs a gap of more than 20% of the coins)", detail: i.breadth15 ? `${i.breadth15.bull} bullish, ${i.breadth15.bear} bearish of ${i.breadth15.n}` : "no data", pts: br == null ? 0 : br > 0.2 ? 1 : br < -0.2 ? -1 : 0 });
  const wv = [i.whale?.m15, i.whale?.h1].filter((x): x is number => x != null);
  const w = wv.length ? wv.reduce((a, b) => a + b, 0) / wv.length : null;
  checks.push({ name: "BTC whale flow, 15m and 1H average (needs 5% or more)", detail: w == null ? "no data" : `net ${w >= 0 ? "buying" : "selling"} ${Math.abs(w).toFixed(1)}%`, pts: w == null ? 0 : w > 5 ? 1 : w < -5 ? -1 : 0 });
  const score = checks.reduce((t, c) => t + c.pts, 0);
  const reasons = checks.filter((c) => c.pts !== 0).map((c) => `${c.name}: ${c.detail}`);
  // Need ±3, and when whale data is missing require BTC 15m+1H agreement for a non-mixed lean
  const btcAgree = (d15 === "Bullish" && d1h === "Bullish") || (d15 === "Bearish" && d1h === "Bearish");
  const whaleMissing = w == null;
  let lean: "bullish" | "bearish" | "mixed" = score >= 3 ? "bullish" : score <= -3 ? "bearish" : "mixed";
  if (lean !== "mixed" && whaleMissing && !btcAgree) lean = "mixed";
  if (lean !== "mixed" && Math.abs(score) < 4 && whaleMissing) lean = "mixed"; // stricter when whale is absent
  const side = lean === "bullish" ? "LONG" : "SHORT";
  const btcAgainst = lean === "bullish" ? d15 === "Bearish" || d1h === "Bearish" : lean === "bearish" ? d15 === "Bullish" || d1h === "Bullish" : false;

  const { found: hammers, noTrend, skipped: patternSkipped } = hammerWatch(i, now);
  const ideas: Idea[] = [];
  const skipped: string[] = [];
  // Recent losses: do not re-offer the same coin+side for 6 hours after a finished LOSE
  const recentLose = new Set(
    (i.active ?? [])
      .filter((a) => a.status === "LOSE" && now - a.at < 6 * 36e5)
      .map((a) => `${a.name}|${a.side}`)
  );

  /**
   * Score lean ideas for one side. When groupFilter is set (mixed market),
   * only coins in that peer group are considered — so L1 can be short while
   * defi is long even if overall lean is mixed.
   */
  const scoreIdeasForSide = (
    side: "LONG" | "SHORT",
    groupFilter: CoinGroup | null,
    tag: string,
    opts: { applyBtcGate: boolean } = { applyBtcGate: true },
  ): (Idea & { pts: number })[] => {
    const other = side === "LONG" ? "SHORT" : "LONG";
    const rank = (l: string) => (l === side ? 2 : l === `MONITOR ${side}` ? 1 : 0);
    const opposed = (l: string) => l === other || l === `MONITOR ${other}`;
    const aligned = side === "LONG" ? "Bullish" : "Bearish";
    const scored: (Idea & { pts: number })[] = [];
    // BTC conflict only hard-gates BTC-led groups (BTC + ALTS)
    const btcAgainstSide =
      opts.applyBtcGate && lean === "bullish" ? d15 === "Bearish" || d1h === "Bearish"
      : opts.applyBtcGate && lean === "bearish" ? d15 === "Bullish" || d1h === "Bullish"
      : false;

    for (const c of i.coins) {
      if (c.price == null || !c.labels.m15) continue;
      const cg = c.peerGroup ?? groupOf(c.name, c.symbol);
      if (groupFilter != null && cg !== groupFilter) continue;

      if ((i.active ?? []).some((a) => a.name === c.name && a.side === side && a.status !== "LOSE" && a.status !== "WIN" && a.status !== "BREAK EVEN")) continue;
      if (recentLose.has(`${c.name}|${side}`)) { skipped.push(`${c.name}: lost on this side within 6 hours`); continue; }
      if (opposed(c.labels.m15) || opposed(c.labels.h1)) continue;
      const rejected = hammers.find((w) => w.name === c.name && w.side !== side);
      if (rejected) { skipped.push(`${c.name}: a ${rejected.pattern} just formed on ${rejected.tf}, which points the other way`); continue; }
      if (c.rsi1h != null && ((side === "LONG" && c.rsi1h >= 70) || (side === "SHORT" && c.rsi1h <= 30))) { skipped.push(`${c.name}: 1H RSI ${c.rsi1h.toFixed(0)} is already stretched`); continue; }
      const tr = c.trend1h ?? null;
      // LATE is informational only — do not hard-skip. Crisis/trend days can run 12h+; blocking LATE
      // would hide the only valid side (e.g. continued SHORT into a dump).
      const peer = peerHardGate(cg, side, i.peerGroups ?? []);
      if (!peer.ok) { skipped.push(`${c.name}: ${peer.reason}`); continue; }

      const momentum = c.hourPct == null ? 0 : side === "LONG" ? c.hourPct : -c.hourPct;
      const labelPts = rank(c.labels.m15) + rank(c.labels.h1);
      let tier: 1 | 2 | 3 = labelPts > 0 ? 1 : c.dir1h === aligned || c.dir15 === aligned || momentum >= 0.3 ? 2 : 3;
      let pts = tier === 1 ? labelPts + (rank(c.labels.h4) > 0 ? 1 : 0) : momentum;
      const why = tier === 1
        ? [`15m ${c.labels.m15}, 1H ${c.labels.h1 || "n/a"}, 4H ${c.labels.h4 || "n/a"}`, tag]
        : [`no confirmed label yet (15m ${c.labels.m15}, 1H ${c.labels.h1 || "n/a"}); last hour ${c.hourPct == null ? "n/a" : sign(c.hourPct)}`, tag];
      const warn: string[] = [];
      if (c.book) {
        const mine = side === "LONG" ? c.book.bidsPct : 100 - c.book.bidsPct;
        if (mine < 50) { skipped.push(`${c.name}: the order book leans the other way (${c.book.bidsPct.toFixed(0)}% bids)`); continue; }
        if (mine >= 55) pts += 1;
        why.push(`order book ${c.book.bidsPct.toFixed(0)}% bids`);
        if (c.book.fillsBuyPct != null) {
          const f = side === "LONG" ? c.book.fillsBuyPct : 100 - c.book.fillsBuyPct;
          if (f < 52) { skipped.push(`${c.name}: recent trades lean the other way (${c.book.fillsBuyPct.toFixed(0)}% buys)`); continue; }
          if (f >= 55) pts += 1;
          why.push(`recent trades ${c.book.fillsBuyPct.toFixed(0)}% buys`);
        }
      } else warn.push("no fresh order book data");
      if (btcAgainstSide) {
        if (tier > 1 || !c.book) { skipped.push(`${c.name}: BTC short-term direction is against this lean`); continue; }
        warn.push("BTC 15m/1H is against the market lean — tighter risk");
        pts -= 1;
      }
      if (tr) {
        const sameWay = (side === "LONG") === (tr.side === "bullish");
        if (!sameWay) warn.push("this goes against the 1H momentum");
        else if (tr.stage === "LATE") warn.push(`1H move already LATE (${tr.short}) — trend may still run; size smaller or wait for a pullback if you prefer`);
        else if (tr.stage === "MID") warn.push(`1H move is MID (${tr.short})`);
      }
      if (c.flaggedConfirmed) {
        warn.push("confirmed catalyst flag — research before size; not treated as ready-to-trade alone");
        if (tier === 1) tier = 2;
        pts -= 1;
      }
      if (c.support30) {
        const s = c.support30;
        if (side === "LONG" && (s.at || s.near)) {
          pts += s.at ? 2 : 1;
          why.push(s.at ? `at 30d support (+${s.distPct.toFixed(2)}%)` : `near 30d support (+${s.distPct.toFixed(2)}%)`);
          if (tier > 1 && s.at) tier = Math.max(1, tier - 1) as 1 | 2 | 3;
        } else if (side === "SHORT" && s.at) {
          skipped.push(`${c.name}: sitting on 30-day support — short not ready`);
          continue;
        } else if (side === "SHORT" && s.near) {
          warn.push(`near 30d support (+${s.distPct.toFixed(2)}%) — short needs strong book`);
          pts -= 1;
        }
      }
      // High unit price → slightly lower lev so coin size stays readable (default desk is still ~20x ISO)
      const lev =
        c.price >= 10_000 ? Math.min(i.leverage, 10)
        : c.price >= 500 ? Math.min(i.leverage, 15)
        : i.leverage;
      const plan = planTrade({ budgetUsdt: BUDGET_USDT, leverage: lev, entry: c.price, dir: side, atr: c.atr1h, candle: c.candle, mode: i.mode });
      if (!plan.ok) { skipped.push(`${c.name}: ${plan.error}`); continue; }
      if (!c.book && tier === 1) tier = 2;
      if (c.flaggedConfirmed && !(c.support30?.at || c.support30?.near) && tier === 1) tier = 2;
      const ownG = (i.peerGroups ?? []).find((g) => g.group === cg);
      if (ownG && ownG.side === (side === "LONG" ? "bullish" : "bearish")) {
        pts += 1;
        why.push(`${GROUP_LABEL[cg]} peers ${ownG.side}`);
      }
      const gf = (i.groupFlow ?? []).find((g) => g.group === cg);
      if (gf && gf.side === (side === "LONG" ? "bullish" : "bearish")) {
        pts += 1;
        why.push(`${GROUP_LABEL[cg]} group flow ${gf.side}${gf.buyPct1h != null ? ` (1H buy ${gf.buyPct1h.toFixed(0)}%)` : ""}`);
      } else if (gf && gf.side !== "mixed" && gf.side !== (side === "LONG" ? "bullish" : "bearish")) {
        warn.push(`${GROUP_LABEL[cg]} group flow is ${gf.side} — against this ${side}`);
        pts -= 1;
      }
      if (!opts.applyBtcGate && lean !== "mixed" && ((lean === "bullish" && side === "SHORT") || (lean === "bearish" && side === "LONG"))) {
        warn.push(`diverges from BTC/ALTS market lean (${lean})`);
      }
      if (c.sma20touch && (c.sma20touch.near || c.sma20touch.touching)) {
        if (side === "LONG") {
          pts += c.sma20touch.touching ? 2 : 1;
          if (c.sma20touch.smaUp) pts += 1;
          why.push(
            c.sma20touch.touching
              ? `1H price touching SMA20 from above (+${c.sma20touch.distPct.toFixed(2)}%)${c.sma20touch.smaUp ? ", SMA rising" : ""}`
              : `1H price near SMA20 from above (+${c.sma20touch.distPct.toFixed(2)}%)${c.sma20touch.smaUp ? ", SMA rising" : ""}`,
          );
        } else {
          warn.push("price is above SMA20 and close to it — short leans against the average");
          pts -= 1;
        }
      }
      scored.push({ name: c.name, side, tier, why, warn, trend: tr?.short ?? null, plan, pts });
    }
    return scored;
  };

  const allScored: (Idea & { pts: number })[] = [];
  const peers = i.peerGroups ?? [];
  const flows = i.groupFlow ?? [];

  /** Resolve a group's own side: peer labels first, else group flow (whale-style buy pressure). */
  const groupOwnSide = (g: CoinGroup): "bullish" | "bearish" | "mixed" => {
    const p = peers.find((x) => x.group === g);
    if (p && p.side !== "mixed") return p.side;
    const f = flows.find((x) => x.group === g);
    if (f && f.side !== "mixed") return f.side;
    return "mixed";
  };

  // --- BTC + ALTS: follow market lean (BTC is the leader) ---
  if (lean !== "mixed") {
    allScored.push(...scoreIdeasForSide(side, "btc", `market lean ${lean} (BTC)`, { applyBtcGate: true }));
    allScored.push(...scoreIdeasForSide(side, "alts", `market lean ${lean} (ALTS)`, { applyBtcGate: true }));
  } else {
    // Mixed market: ALTS/BTC ideas only if that group itself is clear
    for (const g of BTC_LED_GROUPS) {
      const gs = groupOwnSide(g);
      if (gs === "mixed") continue;
      const gSide: "LONG" | "SHORT" = gs === "bullish" ? "LONG" : "SHORT";
      allScored.push(...scoreIdeasForSide(gSide, g, `group ${GROUP_LABEL[g]} ${gs}`, { applyBtcGate: false }));
    }
  }

  // --- AI / Quantum / Independent / Gold: always own lean (BTC is not their leader) ---
  for (const g of OWN_LEAN_GROUPS) {
    const gs = groupOwnSide(g);
    if (gs === "mixed") continue;
    const gSide: "LONG" | "SHORT" = gs === "bullish" ? "LONG" : "SHORT";
    allScored.push(
      ...scoreIdeasForSide(gSide, g, `own lean ${GROUP_LABEL[g]} ${gs}`, { applyBtcGate: false }),
    );
  }
  // Dedupe by name+side, then top 3 *per primary group* (small groups may yield 1)
  type Scored = Idea & { pts: number; g: CoinGroup };
  const best = new Map<string, Scored>();
  for (const d of allScored) {
    const coin = i.coins.find((c) => c.name === d.name);
    const g = coin?.peerGroup ?? groupOf(d.name, coin?.symbol ?? d.name);
    const k = `${d.name}|${d.side}`;
    const prev = best.get(k);
    if (!prev || d.tier < prev.tier || (d.tier === prev.tier && d.pts > prev.pts)) best.set(k, { ...d, g });
  }
  for (const g of IDEA_GROUPS) {
    const list = [...best.values()].filter((d) => d.g === g);
    const top = list.sort((a, b) => a.tier - b.tier || b.pts - a.pts).slice(0, 3);
    for (const d of top) {
      ideas.push({ name: d.name, side: d.side, tier: d.tier, why: d.why, warn: d.warn, trend: d.trend, plan: d.plan });
    }
  }

  const md: string[] = [];
  const entryOf = (name: string) => i.coins.find((c) => c.name === name)!.price!;
  if (!i.btc && !i.coins.some((c) => c.labels.m15)) {
    md.push("## Not enough data yet", "Press **Run all** first, then make the note.");
  } else {
    md.push(`## Market: ${lean === "mixed" ? "no clear lean" : `leaning ${lean}`} (score ${score >= 0 ? "+" : ""}${score} of 5)`);
    const old = (i.sources ?? []).filter((x) => !x.fresh);
    if (old.length) md.push(`**Warning:** ${old.map((x) => x.name).join(", ")} ${old.length === 1 ? "is" : "are"} older than ${i.staleLimit ?? "this run"}, so ${old.some((x) => !x.used) ? "the old data was left out of the checks" : "treat the result with care"}. Press Run all for a fresh note.`);
    const btcBits: string[] = [];
    if (i.btc?.m15Pct != null) btcBits.push(`**${sign(i.btc.m15Pct)}** in the last 15 minutes`);
    if (i.btc?.hourPct != null) btcBits.push(`**${sign(i.btc.hourPct)}** over the last hour`);
    if (btcBits.length) md.push(`BTC ${btcBits.join(", ")}.`);
    md.push("**Score breakdown** (+3 or more is bullish, -3 or less is bearish, anything between is no clear lean):");
    md.push(...checks.map((c) => `- ${c.name}: **${c.detail}** → ${c.pts > 0 ? "+1" : c.pts < 0 ? "-1" : "0"}`));
    if ((label === "Bullish" && lean !== "bullish") || (label === "Bearish" && lean !== "bearish") || (label === "Mixed" && lean !== "mixed"))
      md.push(`**Why this can differ from the page:** the Market label on the page says ${label || "n/a"}. It is slower, because it leans on the 4H and 1D coin directions and the 24h breadth, and here it counts as just one of five checks. This note scores short-term checks and needs a total of +3 or -3.`);
    if (i.trendMd?.length) md.push(...i.trendMd);
    if (i.active?.length) {
      md.push("## Already monitoring", "These ideas from earlier runs are still open, so they are not suggested again. Their prices and order books are updated here.");
      for (const a of i.active) {
        const c = i.coins.find((x) => x.name === a.name);
        const g = a.side === "LONG" ? 1 : -1;
        const risk = Math.abs(a.entry - a.sl) || 1;
        const r = c?.price != null ? (g * (c.price - a.entry)) / risk : null;
        const mine = c?.book ? (a.side === "LONG" ? c.book.bidsPct : 100 - c.book.bidsPct) : null;
        const against = c && (a.side === "LONG" ? ["SHORT", "MONITOR SHORT"] : ["LONG", "MONITOR LONG"]).some((l) => l === c.labels.m15 || l === c.labels.h1);
        md.push(
          `### ${a.name}: ${a.side} (${a.group}), noted ${clock(a.at)}`,
          `- **Status:** ${a.status}${c?.price != null ? `, price now ${px(c.price)} (entry ${px(a.entry)}, ${r != null ? `${r >= 0 ? "+" : ""}${r.toFixed(1)}R` : ""})` : ""}`,
          `- **Order book now:** ${!c?.book ? "no fresh order book data" : `${c.book.bidsPct.toFixed(0)}% bids${c.book.fillsBuyPct != null ? `, recent trades ${c.book.fillsBuyPct.toFixed(0)}% buys` : ""}: ${mine! >= 50 ? `still supports this ${a.side}` : `now leans against this ${a.side}`}`}`,
          ...(against ? [`- **Warning:** the 15m or 1H label now points the other way`] : []),
        );
      }
    }
    if (lean === "mixed") {
      md.push("**Plan:** no single BTC/ALTS lean. **ALTS** ideas only if the ALTS group is clear. **AI / Quantum / Independent / Gold** use their **own** group lean (labels or group flow), not BTC.");
    } else {
      md.push(lean === "bullish"
        ? "**Plan (BTC/ALTS):** long bias for BTC-led names. **AI / Quantum / Independent / Gold** may still short if their own group lean is bearish."
        : "**Plan (BTC/ALTS):** short bias for BTC-led names. **AI / Quantum / Independent / Gold** may still long if their own group lean is bullish.");
    }
    // Divergences vs BTC lean
    {
      const divs: string[] = [];
      for (const g of OWN_LEAN_GROUPS) {
        const gs = groupOwnSide(g);
        if (gs === "mixed" || lean === "mixed") continue;
        if ((lean === "bullish" && gs === "bearish") || (lean === "bearish" && gs === "bullish")) {
          divs.push(`${GROUP_LABEL[g]} ${gs}`);
        }
      }
      if (divs.length) md.push(`**Divergences from BTC lean:** ${divs.join("; ")}.`);
    }
    md.push(lean === "mixed" ? "## Trade ideas (by peer group)" : `## Trade ideas: ${side.toLowerCase()}`);
    if (!ideas.length) {
      md.push(lean === "mixed"
        ? "No coin passed the checks under a clear peer-group side. Wait, or wait until a group (L1, DeFi, …) shows a strong 15m lean."
        : "No coin passes the basic checks right now. Wait.");
    } else {
      md.push(`Sized by the calculator: ${BUDGET_USDT} USDT margin at ${i.leverage}x ${i.mode}.${ideas.length ? ` ${ideas.length} idea${ideas.length === 1 ? "" : "s"} (up to top 3 per group).` : ""}`);
      ideas.forEach((d, n) => {
        md.push(`### ${n + 1}. ${d.name}: ${d.side} (${d.tier === 1 ? "strong match" : d.tier === 2 ? "weaker match" : "weakest match"})`);
        md.push(`- **Why:** ${d.why.join("; ")}`, ...(d.trend ? [`- **Trend age (1H):** ${d.trend}`] : []), ...planLines(d.plan, entryOf(d.name), i.leverage, i.mode));
        if (d.warn.length) md.push(`- **Note:** ${d.warn.join("; ")}`);
      });
    }
    if (skipped.length) md.push(`**Skipped:** ${skipped.slice(0, 4).join("; ")}.`);

    // --- Book watch: early awareness (before labels confirm) ---
    md.push("## Book watch");
    md.push("Order-book pressure by official group — use this to **notice** possible longs/shorts early, not as a full entry plan. ≥55% bids = buy-side pressure; ≤45% bids = sell-side. When Peer flow and the book agree, treat it as higher-priority awareness so the desk is less late.");
    {
      const withBook = i.coins.filter((c) => c.book && c.price != null);
      if (!withBook.length) {
        md.push("No order-book rows in this run. Press **Run all** (Order book step).");
      } else {
        const byG = new Map<CoinGroup, typeof withBook>();
        for (const c of withBook) {
          const g = c.peerGroup ?? groupOf(c.name, c.symbol);
          const list = byG.get(g) ?? [];
          list.push(c);
          byG.set(g, list);
        }
        for (const g of IDEA_GROUPS) {
          const list = byG.get(g);
          if (!list?.length) continue;
          const buys = list.filter((c) => c.book!.bidsPct >= 55).sort((a, b) => b.book!.bidsPct - a.book!.bidsPct);
          const sells = list.filter((c) => c.book!.bidsPct <= 45).sort((a, b) => a.book!.bidsPct - b.book!.bidsPct);
          const peer = (i.peerGroups ?? []).find((x) => x.group === g);
          const peerNote = peer && peer.side !== "mixed" ? ` · peer flow **${peer.side}**` : "";
          let align = "";
          if (peer?.side === "bullish" && buys.length >= sells.length && buys.length) align = " — book + peers favor **watching LONG**";
          else if (peer?.side === "bearish" && sells.length >= buys.length && sells.length) align = " — book + peers favor **watching SHORT**";
          else if (!peer || peer.side === "mixed") {
            if (buys.length >= 2 && buys.length > sells.length) align = " — book leads **buy-side** (labels may lag)";
            else if (sells.length >= 2 && sells.length > buys.length) align = " — book leads **sell-side** (labels may lag)";
          }
          md.push(`**${GROUP_LABEL[g]}**${peerNote}${align}`);
          if (buys.length) md.push(`- More buys in book: ${buys.slice(0, 6).map((c) => `${c.name} (${c.book!.bidsPct.toFixed(0)}% bids${c.book!.fillsBuyPct != null ? `, fills ${c.book!.fillsBuyPct.toFixed(0)}% buy` : ""})`).join("; ")}`);
          if (sells.length) md.push(`- More sells in book: ${sells.slice(0, 6).map((c) => `${c.name} (${c.book!.bidsPct.toFixed(0)}% bids${c.book!.fillsBuyPct != null ? `, fills ${c.book!.fillsBuyPct.toFixed(0)}% buy` : ""})`).join("; ")}`);
          if (!buys.length && !sells.length) md.push("- Book near balanced on listed coins (45–55% bids).");
        }
      }
    }

    // --- Catalysts ---
    const catal = i.coins.filter((c) => c.flaggedConfirmed);
    md.push("## Catalysts");
    if (!catal.length) {
      md.push("No coin has a **confirmed** abnormal-move flag right now (15m and 1H both abnormal in the same direction). Check the Catalysts panel for single-TF flags and research prompts.");
    } else {
      md.push("Confirmed flags mean unusual range/volume — **not** an automatic entry. Research first; the note demotes these unless structure (e.g. 30d support) also lines up.");
      md.push(...catal.map((c) => `- **${c.name}**: confirmed catalyst flag · 15m ${c.labels.m15 || "n/a"}, 1H ${c.labels.h1 || "n/a"}${c.support30?.at ? " · also at 30d support" : c.support30?.near ? " · near 30d support" : ""}`));
    }

    // --- 30-day support ---
    const at30 = i.coins.filter((c) => c.support30?.at).sort((a, b) => (a.support30!.distPct - b.support30!.distPct));
    const near30 = i.coins.filter((c) => c.support30?.near && !c.support30?.at).sort((a, b) => (a.support30!.distPct - b.support30!.distPct));
    md.push("## 30-day support");
    if (!i.coins.some((c) => c.support30)) {
      md.push("No 30-day support data in this run. Press **Run all** (or fetch **30-day support**) so daily lows can be scored.");
    } else {
      md.push("Support = lowest low of the last ~30 **completed** daily candles. **At** = within 1% of that low; **near** = within 2.5%. LONG ideas near/at support get a small boost; SHORTs sitting on the floor are skipped.");
      if (at30.length) md.push("**At support:** " + at30.map((c) => `${c.name} (+${c.support30!.distPct.toFixed(2)}%, low ${c.support30!.low})`).join("; ") + ".");
      else md.push("**At support:** none.");
      if (near30.length) md.push("**Near support:** " + near30.slice(0, 8).map((c) => `${c.name} (+${c.support30!.distPct.toFixed(2)}%)`).join("; ") + (near30.length > 8 ? "…" : "."));
      else md.push("**Near support:** none.");
    }

    // --- SMA20 touch (price above average, about to tag it) ---
    const smaRows = i.coins.filter((c) => c.sma20touch && (c.sma20touch.near || c.sma20touch.touching));
    const smaTouch = smaRows.filter((c) => c.sma20touch!.touching).sort((a, b) => a.sma20touch!.distPct - b.sma20touch!.distPct);
    const smaNear = smaRows.filter((c) => c.sma20touch!.near && !c.sma20touch!.touching).sort((a, b) => a.sma20touch!.distPct - b.sma20touch!.distPct);
    md.push("## SMA20 touch");
    if (!i.coins.some((c) => c.sma20touch != null)) {
      md.push("No SMA20 scan in this run. Press **Run all** (or **SMA20 touch**) after prices & signals.");
    } else {
      md.push("Only coins with **price above the 1H SMA20** (average under price). Touching ≤ 0.4% above the average; near ≤ 1.2%. A **rising** SMA under price is the more constructive bullish pullback case — not a guaranteed crossover.");
      if (smaTouch.length) md.push("**Touching from above:** " + smaTouch.map((c) => `${c.name} (+${c.sma20touch!.distPct.toFixed(2)}%${c.sma20touch!.smaUp ? ", SMA rising" : ""})`).join("; ") + ".");
      else md.push("**Touching from above:** none.");
      if (smaNear.length) md.push("**Near from above:** " + smaNear.slice(0, 8).map((c) => `${c.name} (+${c.sma20touch!.distPct.toFixed(2)}%${c.sma20touch!.smaUp ? ", rising" : ""})`).join("; ") + (smaNear.length > 8 ? "…" : "."));
      else md.push("**Near from above:** none.");
    }

    md.push("## Peer flow");
    if (!(i.peerGroups && i.peerGroups.length)) {
      md.push("No peer-flow scan in this run. Press **Run all** (Peer flow step). Official groups: BTC · ALTS · Quantum · Independent · Gold.");
    } else {
      md.push("15m breadth by official group. **BTC/ALTS** follow market lean. **AI / Quantum / Independent / Gold** use own lean (labels + group flow). **Hard gate:** own group clearly against idea side → skip. Top **3 per group**.");
      const bullG = i.peerGroups.filter((g) => g.side === "bullish");
      const bearG = i.peerGroups.filter((g) => g.side === "bearish");
      const mixG = i.peerGroups.filter((g) => g.side === "mixed");
      md.push("**Bullish groups (labels):** " + (bullG.length ? bullG.map((g) => `${GROUP_LABEL[g.group]} (${g.bull}/${g.bear})`).join("; ") : "none") + ".");
      md.push("**Bearish groups (labels):** " + (bearG.length ? bearG.map((g) => `${GROUP_LABEL[g.group]} (${g.bull}/${g.bear})`).join("; ") : "none") + ".");
      if (mixG.length) md.push("**Mixed groups (labels):** " + mixG.map((g) => `${GROUP_LABEL[g.group]} (${g.bull}/${g.bear})`).join("; ") + ".");
      if (i.groupFlow?.length) {
        const fb = i.groupFlow.filter((g) => g.side === "bullish");
        const fr = i.groupFlow.filter((g) => g.side === "bearish");
        md.push("**Group flow 1H (est. buy pressure):** " + (i.groupFlow.map((g) => `${GROUP_LABEL[g.group]} ${g.buyPct1h == null ? "n/a" : g.buyPct1h.toFixed(0) + "% buy"} (${g.side})`).join("; ")));
        if (fb.length || fr.length) md.push(`Flow lean: bullish ${fb.map((g) => GROUP_LABEL[g.group]).join(", ") || "none"}; bearish ${fr.map((g) => GROUP_LABEL[g.group]).join(", ") || "none"}.`);
      }
    }

    if (i.sources?.length) {
      const t = (at: number | null) => (at == null ? "never" : new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
      md.push("## Data used");
      md.push(...i.sources.map((x) => `- ${x.name}: loaded ${t(x.at)}, ${x.fresh ? "**fresh**" : x.used ? "**old**, still used" : "**old, not used**"}`));
    }
    md.push("## Reminder", "Stick to the calculated levels only: SL beyond the last 1H wick or 1.5x the coin's average hourly range (whichever is farther), TP1 about 0.75x the SL distance (or a nearby wick tip), TP about 1.25x the SL distance (small-profit target). Hammer patterns stay on WATCH until Check results confirms a close past the trigger. Do not chase. This is a rule-based note, not a prediction or advice.");
  }
  const mid = (r: Range) => (r.lo + r.hi) / 2;
  const at = i.priceAt ?? now;
  const find = (name: string) => i.coins.find((c) => c.name === name)!;
  const tfMsOf = (tf: "1H" | "4H") => (tf === "1H" ? 36e5 : 144e5);
  // Candle patterns removed from note + new tracked ideas; Book watch is the early-awareness layer.
  const tracked: Tracked[] = ideas.map((d): Tracked => ({
    id: `${at}-${d.name}-lean`, name: d.name, symbol: find(d.name).symbol, kind: "lean", group: `lean, ${d.tier === 1 ? "strong" : d.tier === 2 ? "weaker" : "weakest"} match`, side: d.side,
    entry: find(d.name).price!, sl: mid(d.plan.sl), tp1: mid(d.plan.tp1), tp: mid(d.plan.tp), be: d.plan.breakEven, at,
    coins: d.plan.coins, marginUsdt: d.plan.marginUsdt, notionalUsdt: d.plan.notionalUsdt,
    leverage: i.leverage, mode: i.mode,
    confirmed: null,
  }));
  return { lean, score, reasons, ideas, hammers: [], tracked, skipped, text: md.join("\n") };
}
