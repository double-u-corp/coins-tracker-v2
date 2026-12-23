import { BUDGET_USDT, planTrade, type PlanResult, type Range } from "./positionSize";

export type CoinSnap = {
  name: string; price: number | null;
  labels: { m15: string; h1: string; h4: string }; // LONG | SHORT | MONITOR LONG | MONITOR SHORT | WAIT | ""
  rsi1h: number | null; atr1h: number | null;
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
export type Idea = { name: string; side: "LONG" | "SHORT"; why: string[]; warn: string[]; plan: Extract<PlanResult, { ok: true }> };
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
    const rank = (l: string) => (l === side ? 2 : l === `MONITOR ${side}` ? 1 : 0);
    const opposed = (l: string) => l === (side === "LONG" ? "SHORT" : "LONG") || l === `MONITOR ${side === "LONG" ? "SHORT" : "LONG"}`;
    const scored: (Idea & { pts: number })[] = [];
    for (const c of i.coins) {
      if (c.price == null || !c.labels.m15) continue;
      if (opposed(c.labels.m15) || opposed(c.labels.h1)) continue;
      let pts = rank(c.labels.m15) + rank(c.labels.h1) + (rank(c.labels.h4) > 0 ? 1 : 0);
      if (rank(c.labels.m15) + rank(c.labels.h1) === 0) continue;
      if (c.rsi1h != null && ((side === "LONG" && c.rsi1h >= 70) || (side === "SHORT" && c.rsi1h <= 30))) { skipped.push(`${c.name}: 1H RSI ${c.rsi1h.toFixed(0)} is already stretched`); continue; }
      const why = [`15m ${c.labels.m15 || "n/a"}, 1H ${c.labels.h1 || "n/a"}, 4H ${c.labels.h4 || "n/a"}`];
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
      const plan = planTrade({ budgetUsdt: BUDGET_USDT, leverage: i.leverage, entry: c.price, dir: side, atr: c.atr1h, mode: i.mode });
      if (!plan.ok) { skipped.push(`${c.name}: ${plan.error}`); continue; }
      scored.push({ name: c.name, side, why, warn, plan, pts });
    }
    ideas.push(...scored.sort((a, b) => b.pts - a.pts).slice(0, 3));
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
      if (!ideas.length) lines.push("No coin passes all the checks right now. Wait.");
      else {
        lines.push(`Ideas, sized by the calculator (${BUDGET_USDT} USDT margin at ${i.leverage}x ${i.mode}):`);
        ideas.forEach((d, n) => {
          lines.push(`${n + 1}. ${d.name} (${d.side}): ${d.why.join("; ")}.`);
          lines.push(`   Entry about ${px(i.coins.find((c) => c.name === d.name)!.price!)}. SL about ${rng(d.plan.sl)} (lose about ${usd(d.plan.loss)}). TP1 about ${rng(d.plan.tp1)}: then move the SL to break-even, about ${px(d.plan.breakEven)}. TP about ${rng(d.plan.tp)} (gain about ${usd(d.plan.gain)}). About ${px(d.plan.coins)} coins.`);
          if (d.warn.length) lines.push(`   Note: ${d.warn.join("; ")}.`);
        });
      }
      if (skipped.length) lines.push(`Skipped: ${skipped.slice(0, 4).join("; ")}.`);
    }
    lines.push("Stick to the calculated levels only (SL 1.5x the coin's average hourly range, TP1 at the same distance, TP at twice it). Do not chase a coin that already moved past its entry. No rushing. This is a rule-based note, not a prediction or advice.");
  }
  return { lean, score, reasons, ideas, skipped, text: lines.join("\n") };
}

export const GROK_FILES = [
  "features/bitget/BitgetTickersView.tsx", "features/bitget/BitgetCardSignal.tsx", "features/bitget/BitgetSizePanel.tsx", "features/bitget/BitgetFlowPanel.tsx",
  "features/bitget/BitgetBookPanel.tsx", "features/bitget/BitgetCatalystPanel.tsx", "features/bitget/BitgetMoversPanel.tsx", "features/bitget/BitgetSummaryPanel.tsx",
  "lib/bitgetSignals.ts", "lib/positionSize.ts", "lib/runSummary.ts", "lib/catalystPrompt.ts",
  "pages/api/bitget-tickers.ts", "pages/api/bitget-signals.ts", "pages/api/bitget-mood.ts", "pages/api/bitget-flow.ts", "pages/api/bitget-book.ts", "pages/api/bitget-news.ts",
];

/** Prompt to paste into an LLM (for example Grok) together with the project files and this run's data. */
export function buildGrokPrompt(runNote: string, dateText: string) {
  return `You are a neutral trading-desk note writer for a personal crypto dashboard. Today is ${dateText} (Manila).

## What the app does
- It reads Bitget public market data (no API keys, USDT pairs, about 31 coins) and keeps everything in the browser's localStorage.
- Per coin it calculates RSI 14 (Wilder), MACD 12/26/9, and volume versus its 20-candle average on completed candles only. It labels each of 15m, 1H and 4H as LONG, SHORT, MONITOR LONG, MONITOR SHORT (near but not confirmed) or WAIT. LONG or SHORT needs a score of at least 6, volume at least average, RSI not overbought (long) or oversold (short), MACD agreeing, and 4H and 1D not both opposing.
- The "market" label (Bullish, Mixed or Bearish) comes from how many coins are bullish or bearish on 15m, 1H, 4H and 1D, the 24h breadth, and BTC. BTC whale flow comes from Bitget fund-flow data. Buyers vs sellers is estimated from where each 15m candle closed in its range. The order book shows resting bids vs asks (Bitget returns only a thin range around the price). Recent trades are the real buy or sell side of the last 100 fills.
- The calculator uses a fixed ${BUDGET_USDT} USDT margin per trade. SL is 1.5 times the coin's average hourly range, TP1 is at the same distance as the SL (then the SL moves to break-even or a small profit), and TP is at twice the SL distance. Levels are shown as rough ranges.

## Goal
After the "Run all" button finishes, write a short plain-language note for me, like this: "The market is leaning bullish, BTC is up 1% in the last 15 minutes. Prepare for long trades only. Check the order book and look for more buy orders. Here are the coins I suggest, with entry, SL and TP. Stick to the price calculation we set. No rushing."

## Rules
- Use only the data below and the attached files. Do not invent prices, news, levels or indicators.
- Use the entry, SL, TP1 and TP the app calculated. Do not make up your own levels.
- Bullish lean means long only. Bearish lean means short only or stay out. Mixed means wait.
- Mention BTC's 15-minute move, the order book check, then the ideas. Keep it under 150 words.
- Do not promise results. Say it is not financial advice.

## Files I am attaching
${GROK_FILES.map((f) => `- ${f}`).join("\n")}

## Data from this run
${runNote}`;
}
