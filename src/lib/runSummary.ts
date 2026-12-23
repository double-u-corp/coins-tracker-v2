import { BUDGET_USDT, planTrade, type PlanResult, type Range } from "./positionSize";

export type CoinSnap = {
  name: string; price: number | null;
  labels: { m15: string; h1: string; h4: string }; // LONG | SHORT | MONITOR LONG | MONITOR SHORT | WAIT | ""
  rsi1h: number | null; atr1h: number | null;
  candle: { high: number; low: number } | null; // last completed 1H candle, for the wick
  dir15: string | null; dir1h: string | null; hourPct: number | null; // 15m / 1H direction and the move over the last hour
  book: { bidsPct: number; fillsBuyPct: number | null } | null;
  flaggedConfirmed: boolean;
};
export type SummaryInput = {
  moodLabel: string;
  btc: { m15Pct: number | null; hourPct: number | null; dir15: string | null; dir1h: string | null } | null;
  breadth15: { bull: number; bear: number; n: number } | null;
  whale: { m15: number | null; h1: number | null } | null;
  coins: CoinSnap[]; leverage: number; mode: "isolated" | "cross";
};
export type Idea = { name: string; side: "LONG" | "SHORT"; tier: 1 | 2 | 3; why: string[]; warn: string[]; plan: Extract<PlanResult, { ok: true }> };
export type Summary = { lean: "bullish" | "bearish" | "mixed"; score: number; reasons: string[]; ideas: Idea[]; skipped: string[]; text: string };

const sign = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });
const rng = (r: Range) => (r.lo === r.hi ? px(r.lo) : `${px(r.lo)} to ${px(r.hi)}`);
const usd = (r: Range) => `${r.lo.toFixed(1)} to ${r.hi.toFixed(1)} USDT`;

/** A rule-based note from one finished run: which way the market leans and which coins fit, using the calculator's own levels. */
export function buildSummary(i: SummaryInput): Summary {
  let score = 0;
  const reasons: string[] = [];
  const add = (v: number, why: string) => { score += v; reasons.push(why); };

  if (i.moodLabel === "Bullish") add(1, "the market label is Bullish");
  else if (i.moodLabel === "Bearish") add(-1, "the market label is Bearish");
  if (i.btc?.hourPct != null) {
    if (i.btc.hourPct >= 0.3) add(1, `BTC is up ${Math.abs(i.btc.hourPct).toFixed(2)}% over the last hour`);
    else if (i.btc.hourPct <= -0.3) add(-1, `BTC is down ${Math.abs(i.btc.hourPct).toFixed(2)}% over the last hour`);
  }
  if (i.btc?.dir15 === "Bullish" && i.btc.dir1h === "Bullish") add(1, "BTC is bullish on 15m and 1H");
  else if (i.btc?.dir15 === "Bearish" && i.btc.dir1h === "Bearish") add(-1, "BTC is bearish on 15m and 1H");
  if (i.breadth15 && i.breadth15.n > 0) {
    const b = (i.breadth15.bull - i.breadth15.bear) / i.breadth15.n;
    if (b > 0.2) add(1, `15m breadth is bullish (${i.breadth15.bull} bullish vs ${i.breadth15.bear} bearish)`);
    else if (b < -0.2) add(-1, `15m breadth is bearish (${i.breadth15.bull} bullish vs ${i.breadth15.bear} bearish)`);
  }
  const wv = [i.whale?.m15, i.whale?.h1].filter((x): x is number => x != null);
  if (wv.length) {
    const w = wv.reduce((a, b) => a + b, 0) / wv.length;
    if (w > 5) add(1, `BTC whales are net buying (${w.toFixed(1)}%)`);
    else if (w < -5) add(-1, `BTC whales are net selling (${Math.abs(w).toFixed(1)}%)`);
  }
  const lean = score >= 3 ? "bullish" : score <= -3 ? "bearish" : "mixed";
  const side = lean === "bullish" ? "LONG" : "SHORT";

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
      if (c.rsi1h != null && ((side === "LONG" && c.rsi1h >= 70) || (side === "SHORT" && c.rsi1h <= 30))) { skipped.push(`${c.name}: 1H RSI ${c.rsi1h.toFixed(0)} is already stretched`); continue; }
      const momentum = c.hourPct == null ? 0 : side === "LONG" ? c.hourPct : -c.hourPct;
      const labelPts = rank(c.labels.m15) + rank(c.labels.h1);
      // Tier 1: labels agree. Tier 2: no label yet but the indicators agree or price is moving that way. Tier 3: nothing against it.
      const tier: 1 | 2 | 3 = labelPts > 0 ? 1 : c.dir1h === aligned || c.dir15 === aligned || momentum >= 0.3 ? 2 : 3;
      let pts = tier === 1 ? labelPts + (rank(c.labels.h4) > 0 ? 1 : 0) : momentum;
      const why = tier === 1 ? [`15m ${c.labels.m15}, 1H ${c.labels.h1 || "n/a"}, 4H ${c.labels.h4 || "n/a"}`] : [`no confirmed label yet (15m ${c.labels.m15}, 1H ${c.labels.h1 || "n/a"}); last hour ${c.hourPct == null ? "n/a" : `${c.hourPct >= 0 ? "+" : ""}${c.hourPct.toFixed(2)}%`}`];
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
      } else warn.push("order book not fetched");
      if (c.flaggedConfirmed) warn.push("flagged for an abnormal move, check the catalyst panel first");
      const plan = planTrade({ budgetUsdt: BUDGET_USDT, leverage: i.leverage, entry: c.price, dir: side, atr: c.atr1h, candle: c.candle, mode: i.mode });
      if (!plan.ok) { skipped.push(`${c.name}: ${plan.error}`); continue; }
      scored.push({ name: c.name, side, tier, why, warn, plan, pts });
    }
    // Best tier first, so a weaker match only fills the list when fewer than three coins pass the strict checks
    ideas.push(...scored.sort((a, b) => a.tier - b.tier || b.pts - a.pts).slice(0, 3));
  }

  const lines: string[] = [];
  const btcBits: string[] = [];
  if (i.btc?.m15Pct != null) btcBits.push(`BTC ${sign(i.btc.m15Pct)} in the last 15 minutes`);
  if (i.btc?.hourPct != null) btcBits.push(`${sign(i.btc.hourPct)} over the last hour`);
  if (!i.btc && !i.coins.some((c) => c.labels.m15)) {
    lines.push("Not enough data yet. Press Run all first, then make the note.");
  } else {
    lines.push(`${lean === "mixed" ? "The market has no clear lean (mixed, " : `The market is leaning ${lean} (`}score ${score >= 0 ? "+" : ""}${score} of 5).${btcBits.length ? ` ${btcBits.join(", ")}.` : ""}`);
    if (reasons.length) lines.push(`Why: ${reasons.join("; ")}.`);
    if (lean === "mixed") lines.push("No clear lean, so there is no long-only or short-only plan. Wait for the next run.");
    else {
      lines.push(lean === "bullish" ? "Prepare for long trades only. In the order book, look for more buy orders than sell orders." : "Prepare for short trades only, or stay out. In the order book, look for more sell orders than buy orders.");
      if (!ideas.length) lines.push("No coin passes the basic checks right now. Wait.");
      else if (ideas.length < 3) lines.push(`Only ${ideas.length} coin${ideas.length === 1 ? "" : "s"} pass the basic checks, so fewer than three ideas.`);
      else {
        lines.push(`Ideas, sized by the calculator (${BUDGET_USDT} USDT margin at ${i.leverage}x ${i.mode}):`);
        ideas.forEach((d, n) => {
          const tierText = d.tier === 1 ? "strong match" : d.tier === 2 ? "weaker match" : "weakest match";
          lines.push(`${n + 1}. ${d.name} (${d.side}, ${tierText}): ${d.why.join("; ")}.`);
          lines.push(`   Entry about ${px(i.coins.find((c) => c.name === d.name)!.price!)}. SL about ${rng(d.plan.sl)} (${d.plan.slBasis === "wick" ? "just beyond the 1H wick, " : d.plan.slBasis === "wick-capped" ? "beyond the 1H wick, capped at 2.5x the average range, " : ""}lose about ${usd(d.plan.loss)}). TP1 about ${rng(d.plan.tp1)}${d.plan.tp1Basis === "wick" ? " (at the last candle's wick tip)" : ""}: then move the SL to break-even, about ${px(d.plan.breakEven)}. TP about ${rng(d.plan.tp)} (gain about ${usd(d.plan.gain)}). About ${px(d.plan.coins)} coins.`);
          if (d.warn.length) lines.push(`   Note: ${d.warn.join("; ")}.`);
        });
      }
      if (skipped.length) lines.push(`Skipped: ${skipped.slice(0, 4).join("; ")}.`);
    }
    lines.push("Stick to the calculated levels only (SL beyond the last 1H wick or 1.5x the coin's average hourly range, whichever is farther; TP1 at the wick tip or the same distance as the SL; TP at twice the SL distance). Do not chase a coin that already moved past its entry. No rushing. This is a rule-based note, not a prediction or advice.");
  }
  return { lean, score, reasons, ideas, skipped, text: lines.join("\n") };
}
