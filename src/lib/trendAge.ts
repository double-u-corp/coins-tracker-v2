import { TF_MS, type Analysis, type TrendInfo } from "./bitgetSignals";

/** Gold token: shown in cards and trade ideas, but not counted in the market direction. */
export const NO_BIAS = new Set(["XAUTUSDT"]);

export type Stage = "EARLY" | "MID" | "LATE";
type Tf = "15m" | "1H" | "4H";
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });
const clock = (t: number) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function duration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 90) return `${m} min`;
  const h = m / 60;
  return h < 48 ? `${h < 10 ? h.toFixed(1) : Math.round(h)} h` : `${(h / 24).toFixed(1)} days`;
}

/**
 * How far into the move are we? Measured in normal candles of the same timeframe from the top (bearish) or bottom (bullish).
 * EARLY under 1.5, MID from 1.5 to 3, LATE above 3 or when RSI is already stretched. These cut-offs are rules of thumb, not tested.
 */
export function stageOf(t: TrendInfo, rsi: number): { stage: Stage; why: string } {
  const stretched = t.side === "bearish" ? rsi <= 30 : rsi >= 70;
  const word = t.side === "bearish" ? "top" : "bottom";
  if (stretched) return { stage: "LATE", why: `RSI ${rsi.toFixed(0)} is already stretched` };
  if (t.fromExtremeAtr >= 3) return { stage: "LATE", why: `price is ${t.fromExtremeAtr.toFixed(1)} normal candles from the ${word}` };
  if (t.fromExtremeAtr >= 1.5) return { stage: "MID", why: `price is ${t.fromExtremeAtr.toFixed(1)} normal candles from the ${word}` };
  return { stage: "EARLY", why: `price is only ${t.fromExtremeAtr.toFixed(1)} normal candles from the ${word}` };
}

/** One sentence about one timeframe: when momentum turned, how long ago, how far price went, how much came back. */
export type TrendShort = { short: string; side: "bullish" | "bearish"; stage: Stage };
export function trendLine(tf: Tf, a: Analysis | null | undefined): { text: string; short: string; stage: Stage; side: "bullish" | "bearish"; why: string } | null {
  const t = a?.trend;
  if (!a || !t) return null;
  const ms = TF_MS[tf];
  const { stage, why } = stageOf(t, a.rsi);
  const word = t.side === "bearish" ? "top" : "bottom";
  const since = t.bars <= 1 ? "just turned on the latest candle" : `since ${clock(t.flipTs + ms)} (${t.known ? "" : "at least "}${duration((t.bars - 1) * ms)}, ${t.bars} candles)`;
  const moved = Math.abs(t.fromExtremePct).toFixed(1);
  const back = t.giveback >= 0.15 ? `, and it has already bounced back ${Math.round(t.giveback * 100)}% of that move` : "";
  const short = `${t.side} ${t.bars <= 1 ? "just turned on the latest candle" : `since ${clock(t.flipTs + ms)} (${t.known ? "" : "at least "}${duration((t.bars - 1) * ms)})`}, ${t.fromExtremeAtr.toFixed(1)} normal ${tf} candles from the ${word}: ${stage}`;
  return {
    stage, why, side: t.side, short,
    text: `${tf}: **${t.side}** momentum ${since}. The ${word} was ${px(t.extremePrice)} at ${clock(t.extremeTs)}; price is now ${moved}% ${t.side === "bearish" ? "below" : "above"} it (${t.fromExtremeAtr.toFixed(1)} normal ${tf} candles)${back}. **${stage}**: ${why}.`,
  };
}

/** Share of coins that were bullish or bearish now and some time ago, from each coin's saved direction history. */
export function breadthLine(tf: Tf, dirs: string[], endTs: number): { text: string; side: "bullish" | "bearish" | "none"; sinceBars: number | null } | null {
  const ms = TF_MS[tf];
  const usable = dirs.filter((d) => d && d.length >= 12);
  if (usable.length < 5) return null;
  const at = (k: number) => {
    let bull = 0, bear = 0, n = 0;
    for (const d of usable) {
      if (d.length <= k) continue;
      n++;
      const ch = d[d.length - 1 - k];
      if (ch === "B") bull++;
      else if (ch === "S") bear++;
    }
    return { bull, bear, n };
  };
  const now = at(0);
  const side = now.bull > now.bear ? "bullish" : now.bear > now.bull ? "bearish" : "none";
  if (side === "none") return { text: `${tf}: bullish and bearish coins are level right now (${now.bull} vs ${now.bear} of ${now.n}).`, side, sinceBars: null };
  const mine = (k: number) => { const x = at(k); return side === "bullish" ? x.bull - x.bear : x.bear - x.bull; };
  const maxK = Math.min(...usable.map((d) => d.length)) - 1;
  let flipK: number | null = null;
  for (let k = 1; k <= maxK; k++) if (mine(k) <= 0) { flipK = k; break; }
  const sinceBars = flipK == null ? maxK + 1 : flipK;
  const share = (k: number) => { const x = at(k); return x.n ? Math.round(((side === "bullish" ? x.bull : x.bear) / x.n) * 100) : 0; };
  const hist = [1, 3, 6, 12, 24].map((h) => ({ h, k: Math.round((h * 36e5) / ms) })).filter((x, i, arr) => x.k >= 1 && x.k <= maxK && arr.findIndex((y) => y.k === x.k) === i);
  const past = hist.map((x) => `${x.h} h ago ${share(x.k)}%`).join(", ");
  const since = `${flipK == null ? "at least " : ""}${duration(sinceBars * ms)}`;
  return {
    side, sinceBars,
    text: `${tf}: ${side} coins have outnumbered ${side === "bullish" ? "bearish" : "bullish"} ones for ${since}${flipK == null ? "" : ` (since about ${clock(endTs - (flipK - 1) * ms + ms)})`}. ${side === "bullish" ? "Bullish" : "Bearish"} share now ${share(0)}%${past ? `; ${past}` : ""}.`,
  };
}

type RowLike = { symbol: string; bitgetSymbol: string };
type SigLike = { timeframes?: Partial<Record<string, Analysis | null>> };

/** The markdown section for the run note: BTC trend age on 15m, 1H and 4H, the market breadth timeline, and a plain verdict. */
export function buildTrendSection(rows: RowLike[], signals: Record<string, SigLike>): string[] {
  const btcRow = rows.find((r) => r.bitgetSymbol === "BTCUSDT");
  const tfs: Tf[] = ["15m", "1H", "4H"];
  const btc = tfs.map((tf) => ({ tf, line: trendLine(tf, btcRow ? signals[btcRow.symbol]?.timeframes?.[tf] : null) }));
  const breadth = tfs.map((tf) => {
    const list = rows.filter((r) => !NO_BIAS.has(r.bitgetSymbol)).map((r) => signals[r.symbol]?.timeframes?.[tf]).filter((x): x is Analysis => !!x?.dirs);
    return { tf, line: breadthLine(tf, list.map((x) => x.dirs), list.length ? Math.max(...list.map((x) => x.candleTs)) : 0) };
  });
  if (btc.every((b) => !b.line) && breadth.every((b) => !b.line)) return [];
  const md: string[] = ["## How long has this been going on?"];
  if (btc.some((b) => b.line)) {
    md.push("**BTC** (when the MACD momentum last turned, on completed candles)");
    md.push(...btc.filter((b) => b.line).map((b) => `- ${b.line!.text}`));
  }
  if (breadth.some((b) => b.line)) {
    md.push("**Market breadth** (share of your coins; XAUT is left out)");
    md.push(...breadth.filter((b) => b.line).map((b) => `- ${b.line!.text}`));
  }
  const b1 = btc.find((b) => b.tf === "1H")?.line, m1 = breadth.find((b) => b.tf === "1H")?.line;
  if (b1) {
    const verdict = b1.stage === "LATE" ? `**Am I late?** Probably, for a new ${b1.side} entry. BTC's 1H move is already extended (${b1.why}), so entering now chases it. Waiting for a pullback or a fresh signal is the safer reading.`
      : b1.stage === "MID" ? `**Am I late?** Partly. BTC's 1H move is under way (${b1.why}). The easiest part of the move may be behind you.`
      : `**Am I late?** Not on BTC's 1H. The move is recent (${b1.why}).`;
    md.push(verdict + (m1?.sinceBars != null ? ` Most coins turned ${duration(m1.sinceBars * TF_MS["1H"])} ago on the 1H.` : ""));
    md.push("The EARLY, MID and LATE cut-offs (under 1.5, up to 3, and over 3 normal candles from the top or bottom, or a stretched RSI) are my own rules of thumb and are untested. A trend can run much farther, and the MACD turns after the real top or bottom, so the swing high or low is shown as well.");
  }
  return md;
}
