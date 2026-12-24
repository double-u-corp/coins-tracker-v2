import { BUDGET_USDT, planTrade, type PlanResult, type Range } from "./positionSize";

export type Candle1H = { open: number; high: number; low: number; close: number; ts: number };
export type CoinSnap = {
  name: string; symbol: string; price: number | null; // symbol is the Bitget pair, for example SOLUSDT
  labels: { m15: string; h1: string; h4: string }; // LONG | SHORT | MONITOR LONG | MONITOR SHORT | WAIT | ""
  rsi1h: number | null; atr1h: number | null;
  candle: Candle1H | null; // last completed 1H candle, for the wick
  rise4h: number | null; // % change over the last 4 hourly candles
  dir15: string | null; dir1h: string | null; hourPct: number | null; // 15m / 1H direction and the move over the last hour
  book: { bidsPct: number; fillsBuyPct: number | null } | null;
  flaggedConfirmed: boolean;
};
export type SummaryInput = {
  moodLabel: string;
  btc: { m15Pct: number | null; hourPct: number | null; dir15: string | null; dir1h: string | null } | null;
  breadth15: { bull: number; bear: number; n: number } | null;
  whale: { m15: number | null; h1: number | null } | null;
  coins: CoinSnap[]; leverage: number; mode: "isolated" | "cross"; now?: number;
  priceAt?: number; // when the prices were loaded: the entry prices in the note are from this moment
  sources?: Source[]; // when each kind of data was loaded, and whether it was fresh enough to use
  staleLimit?: string; // how old counts as old, in words: "this run" or "15 minutes"
};
export type Source = { name: string; at: number | null; fresh: boolean; used: boolean };
type Plan = Extract<PlanResult, { ok: true }>;
export type Idea = { name: string; side: "LONG" | "SHORT"; tier: 1 | 2 | 3; why: string[]; warn: string[]; plan: Plan };
export type HammerIdea = {
  name: string; side: "LONG" | "SHORT"; shape: "lower" | "upper";
  pattern: "hammer" | "inverted hammer" | "hanging man" | "shooting star" | "hammer shape" | "inverted-hammer shape";
  trend: "up" | "down" | "flat"; wickAtr: number; wickPct: number; bodyPct: number; otherWickPct: number;
  trigger: number; triggered: boolean; ageMin: number; candle: Candle1H; price: number; plan: Plan;
};
/** Exact levels of one suggested trade (the middle of each range), kept so the idea can be checked against later prices. */
export type Tracked = {
  id: string; name: string; symbol: string; kind: "lean" | "hammer"; group: string; side: "LONG" | "SHORT";
  entry: number; sl: number; tp1: number; tp: number; be: number; at: number;
  confirmed: boolean | null; // hammer ideas only: was price already past the confirm level when the note was made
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
  ];
}

/**
 * 1H hammer and inverted-hammer candles: a small body at one end and a long wick on the other side.
 * Hammer: small body at the top, long lower wick. Inverted hammer: small body at the bottom, long upper wick.
 * After a fall they point up (hammer, inverted hammer). The same shapes after a rise point down (hanging man, shooting star).
 */
function hammerWatch(i: SummaryInput, now: number): HammerIdea[] {
  const out: HammerIdea[] = [];
  for (const c of i.coins) {
    const k = c.candle;
    if (!k || c.price == null || !(c.atr1h && c.atr1h > 0)) continue;
    const range = k.high - k.low;
    if (!(range > 0)) continue;
    const body = Math.abs(k.close - k.open);
    const upper = k.high - Math.max(k.open, k.close), lower = Math.min(k.open, k.close) - k.low;
    if (body / range < 0.05 || body / range > 0.4) continue; // a visible but small body (a flat body would be a doji)
    const shape = lower >= 2 * body && lower >= 0.55 * range && upper <= 0.2 * range ? "lower"
      : upper >= 2 * body && upper >= 0.55 * range && lower <= 0.2 * range ? "upper" : null;
    if (!shape) continue;
    const wick = shape === "lower" ? lower : upper;
    const wickAtr = wick / c.atr1h;
    if (wickAtr < 0.6) continue; // and big next to a normal hour for this coin
    const atrPct = (c.atr1h / k.close) * 100;
    const trend = c.rise4h == null ? "flat" : c.rise4h >= atrPct ? "up" : c.rise4h <= -atrPct ? "down" : "flat";
    const pattern = shape === "lower"
      ? trend === "down" ? "hammer" : trend === "up" ? "hanging man" : "hammer shape"
      : trend === "up" ? "shooting star" : trend === "down" ? "inverted hammer" : "inverted-hammer shape";
    // After a fall both shapes point up, after a rise both point down; with no clear trend follow the rejection
    const side = trend === "down" ? "LONG" : trend === "up" ? "SHORT" : shape === "lower" ? "LONG" : "SHORT";
    const trigger = side === "LONG" ? k.high : k.low;
    const plan = planTrade({ budgetUsdt: BUDGET_USDT, leverage: i.leverage, entry: c.price, dir: side, atr: c.atr1h, candle: k, mode: i.mode });
    if (!plan.ok) continue;
    out.push({
      name: c.name, side, shape, pattern, trend, wickAtr, wickPct: (wick / range) * 100, bodyPct: (body / range) * 100,
      otherWickPct: ((shape === "lower" ? upper : lower) / range) * 100, trigger,
      triggered: side === "LONG" ? c.price > trigger : c.price < trigger,
      ageMin: Math.max(0, Math.round((now - (k.ts + 36e5)) / 60_000)), candle: k, price: c.price, plan,
    });
  }
  // Candles that follow a clear fall or rise come first; then the longest wick
  return out.sort((a, b) => (b.wickAtr + (b.trend !== "flat" ? 0.5 : 0)) - (a.wickAtr + (a.trend !== "flat" ? 0.5 : 0)));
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
  const lean = score >= 3 ? "bullish" : score <= -3 ? "bearish" : "mixed";
  const side = lean === "bullish" ? "LONG" : "SHORT";

  const hammers = hammerWatch(i, now);
  const ideas: Idea[] = [];
  const skipped: string[] = [];
  if (lean !== "mixed") {
    const other = side === "LONG" ? "SHORT" : "LONG";
    const rank = (l: string) => (l === side ? 2 : l === `MONITOR ${side}` ? 1 : 0);
    const opposed = (l: string) => l === other || l === `MONITOR ${other}`;
    const aligned = side === "LONG" ? "Bullish" : "Bearish";
    const scored: (Idea & { pts: number })[] = [];
    for (const c of i.coins) {
      if (c.price == null || !c.labels.m15) continue;
      if (opposed(c.labels.m15) || opposed(c.labels.h1)) continue;
      // A big rejection wick that points the other way just printed on this coin
      const rejected = hammers.find((w) => w.name === c.name && w.side !== side);
      if (rejected) { skipped.push(`${c.name}: a ${rejected.pattern} just formed, which points the other way`); continue; }
      if (c.rsi1h != null && ((side === "LONG" && c.rsi1h >= 70) || (side === "SHORT" && c.rsi1h <= 30))) { skipped.push(`${c.name}: 1H RSI ${c.rsi1h.toFixed(0)} is already stretched`); continue; }
      const momentum = c.hourPct == null ? 0 : side === "LONG" ? c.hourPct : -c.hourPct;
      const labelPts = rank(c.labels.m15) + rank(c.labels.h1);
      // Tier 1: labels agree. Tier 2: no label yet but the indicators agree or price is moving that way. Tier 3: nothing against it.
      const tier: 1 | 2 | 3 = labelPts > 0 ? 1 : c.dir1h === aligned || c.dir15 === aligned || momentum >= 0.3 ? 2 : 3;
      let pts = tier === 1 ? labelPts + (rank(c.labels.h4) > 0 ? 1 : 0) : momentum;
      const why = tier === 1 ? [`15m ${c.labels.m15}, 1H ${c.labels.h1 || "n/a"}, 4H ${c.labels.h4 || "n/a"}`] : [`no confirmed label yet (15m ${c.labels.m15}, 1H ${c.labels.h1 || "n/a"}); last hour ${c.hourPct == null ? "n/a" : sign(c.hourPct)}`];
      const warn: string[] = [];
      if (c.book) {
        const mine = side === "LONG" ? c.book.bidsPct : 100 - c.book.bidsPct;
        if (mine < 50) { skipped.push(`${c.name}: the order book leans the other way (${c.book.bidsPct.toFixed(0)}% bids)`); continue; }
        if (mine >= 55) pts += 1;
        why.push(`order book ${c.book.bidsPct.toFixed(0)}% bids`);
        if (c.book.fillsBuyPct != null) {
          const f = side === "LONG" ? c.book.fillsBuyPct : 100 - c.book.fillsBuyPct;
          if (f >= 55) pts += 1;
          why.push(`recent trades ${c.book.fillsBuyPct.toFixed(0)}% buys`);
        }
      } else warn.push("no fresh order book data");
      if (c.flaggedConfirmed) warn.push("flagged for an abnormal move, check the catalyst panel first");
      const plan = planTrade({ budgetUsdt: BUDGET_USDT, leverage: i.leverage, entry: c.price, dir: side, atr: c.atr1h, candle: c.candle, mode: i.mode });
      if (!plan.ok) { skipped.push(`${c.name}: ${plan.error}`); continue; }
      scored.push({ name: c.name, side, tier, why, warn, plan, pts });
    }
    // Best tier first, so a weaker match only fills the list when fewer than three coins pass the strict checks
    ideas.push(...scored.sort((a, b) => a.tier - b.tier || b.pts - a.pts).slice(0, 3));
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
    if (lean === "mixed") md.push("**Plan:** no clear lean, so no long-only or short-only plan. Wait for the next run.");
    else {
      md.push(lean === "bullish" ? "**Plan:** long trades only. In the order book, look for more buy orders than sell orders." : "**Plan:** short trades only, or stay out. In the order book, look for more sell orders than buy orders.");
      md.push(`## Trade ideas: ${side.toLowerCase()}`);
      if (!ideas.length) md.push("No coin passes the basic checks right now. Wait.");
      else {
        md.push(`Sized by the calculator: ${BUDGET_USDT} USDT margin at ${i.leverage}x ${i.mode}.${ideas.length < 3 ? ` Only ${ideas.length} coin${ideas.length === 1 ? "" : "s"} pass the basic checks, so fewer than three ideas.` : ""}`);
        ideas.forEach((d, n) => {
          md.push(`### ${n + 1}. ${d.name}: ${d.side} (${d.tier === 1 ? "strong match" : d.tier === 2 ? "weaker match" : "weakest match"})`);
          md.push(`- **Why:** ${d.why.join("; ")}`, ...planLines(d.plan, entryOf(d.name), i.leverage, i.mode));
          if (d.warn.length) md.push(`- **Note:** ${d.warn.join("; ")}`);
        });
      }
      if (skipped.length) md.push(`**Skipped:** ${skipped.slice(0, 4).join("; ")}.`);
    }

    md.push("## Hammer watch: 1H hammers and inverted hammers");
    md.push("They are listed as soon as the candle closes, before any confirmation, and the app only checks the current price, not the close of the next candle. A **hammer** has a small body at the top and a long lower wick. An **inverted hammer** has a small body at the bottom and a long upper wick. After a fall, both can mark buyers taking over, so they point up. The same shapes after a rise are called the **hanging man** and the **shooting star**, and they point down. Do not enter before the next candle closes past the confirm level.");
    if (!hammers.length) md.push("No 1H candle has a hammer or inverted-hammer shape right now.");
    else {
      hammers.slice(0, 3).forEach((w, n) => {
        const against = lean !== "mixed" && w.side !== side;
        const trendText = w.trend === "down" ? "after a fall" : w.trend === "up" ? "after a rise" : "with no clear trend before it, so weaker";
        md.push(`### ${n + 1}. ${w.name}: ${w.pattern}, ${w.side} idea${against ? " (against the market lean, riskier)" : ""}`);
        md.push(
          `- **Candle:** closed ${w.ageMin} min ago, open ${px(w.candle.open)} to close ${px(w.candle.close)}, high ${px(w.candle.high)}, low ${px(w.candle.low)}`,
          `- **Shape:** body ${w.bodyPct.toFixed(0)}% of the candle, ${w.shape} wick ${w.wickPct.toFixed(0)}% (${w.wickAtr.toFixed(1)}x a normal hour for this coin), other wick ${w.otherWickPct.toFixed(0)}%, ${trendText}`,
          `- **Status:** ${w.triggered ? "price is already past the confirm level, so it may be confirmed but late" : "WATCH only, not confirmed yet"}`,
          `- **Confirm level:** the next candle closing ${w.side === "LONG" ? "above" : "below"} ${px(w.trigger)} (price now ${px(w.price)})`,
          ...planLines(w.plan, w.price, i.leverage, i.mode),
        );
      });
      if (hammers.length > 3) md.push(`**Also watching:** ${hammers.slice(3, 5).map((w) => `${w.name} (${w.pattern}, ${w.wickAtr.toFixed(1)}x)`).join(", ")}.`);
    }
    if (i.sources?.length) {
      const t = (at: number | null) => (at == null ? "never" : new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
      md.push("## Data used");
      md.push(...i.sources.map((x) => `- ${x.name}: loaded ${t(x.at)}, ${x.fresh ? "**fresh**" : x.used ? "**old**, still used" : "**old, not used**"}`));
    }
    md.push("## Reminder", "Stick to the calculated levels only: SL beyond the last 1H wick or 1.5x the coin's average hourly range (whichever is farther), TP1 at the wick tip or the same distance as the SL, TP at twice the SL distance. Do not chase a coin that already moved past its entry. No rushing. This is a rule-based note, not a prediction or advice.");
  }
  const mid = (r: Range) => (r.lo + r.hi) / 2;
  const at = i.priceAt ?? now;
  const find = (name: string) => i.coins.find((c) => c.name === name)!;
  const tracked: Tracked[] = [
    ...ideas.map((d): Tracked => ({
      id: `${at}-${d.name}-lean`, name: d.name, symbol: find(d.name).symbol, kind: "lean", group: `lean, ${d.tier === 1 ? "strong" : d.tier === 2 ? "weaker" : "weakest"} match`, side: d.side,
      entry: find(d.name).price!, sl: mid(d.plan.sl), tp1: mid(d.plan.tp1), tp: mid(d.plan.tp), be: d.plan.breakEven, at, confirmed: null,
    })),
    ...hammers.slice(0, 3).map((w): Tracked => ({
      id: `${at}-${w.name}-hammer`, name: w.name, symbol: find(w.name).symbol, kind: "hammer", group: w.pattern, side: w.side,
      entry: w.price, sl: mid(w.plan.sl), tp1: mid(w.plan.tp1), tp: mid(w.plan.tp), be: w.plan.breakEven, at, confirmed: w.triggered,
    })),
  ];
  return { lean, score, reasons, ideas, hammers, tracked, skipped, text: md.join("\n") };
}
