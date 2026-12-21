export type Candle = { ts: number; open: number; high: number; low: number; close: number; volume: number };
export const TIMEFRAMES = ["15m", "1H", "4H", "1D", "3D"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];
export const TF_MS: Record<Timeframe, number> = { "15m": 9e5, "1H": 36e5, "4H": 144e5, "1D": 864e5, "3D": 2592e5 };

/** Bitget has no 3D candle, so build fixed 3-day candles (UTC day / 3) from daily ones. Incomplete groups are dropped. */
export function aggregate3D(daily: Candle[]): Candle[] {
  const groups = new Map<number, Candle[]>();
  for (const c of daily) {
    const k = Math.floor(c.ts / 864e5 / 3);
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  return [...groups.values()]
    .filter((g) => g.length === 3)
    .map((g) => ({ ts: g[0].ts, open: g[0].open, high: Math.max(...g.map((x) => x.high)), low: Math.min(...g.map((x) => x.low)), close: g[2].close, volume: g.reduce((s, x) => s + x.volume, 0) }));
}

/** EMA seeded with the SMA of the first n values; result starts at input index n-1. */
function ema(v: number[], n: number): number[] {
  const out = [v.slice(0, n).reduce((a, b) => a + b, 0) / n];
  for (let i = n; i < v.length; i++) out.push(out[out.length - 1] + (2 / (n + 1)) * (v[i] - out[out.length - 1]));
  return out;
}

/** Wilder RSI. */
export function rsi(c: number[], n = 14): number[] {
  let g = 0, l = 0;
  const out: number[] = [];
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    const k = Math.min(i, n);
    g = (g * (k - 1) + Math.max(d, 0)) / k;
    l = (l * (k - 1) + Math.max(-d, 0)) / k;
    if (i >= n) out.push(l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
  }
  return out;
}

export function macd(c: number[]) {
  const fast = ema(c, 12), slow = ema(c, 26);
  const line = slow.map((s, i) => fast[i + 14] - s);
  const signal = ema(line, 9);
  return signal.map((s, i) => ({ line: line[i + 8], signal: s, hist: line[i + 8] - s }));
}

export function analyze(candles: Candle[]) {
  if (candles.length < 60) return null; // not enough warm-up
  const c = candles.map((x) => x.close);
  const [pr, r] = rsi(c).slice(-2);
  const [pm, m] = macd(c).slice(-2);
  const last = candles[candles.length - 1], prev = candles[candles.length - 2];
  const avgVol = candles.slice(-21, -1).reduce((s, x) => s + x.volume, 0) / 20;
  const ratio = avgVol > 0 ? last.volume / avgVol : null;
  let score = 0;
  const reasons: string[] = [];
  const add = (p: number, why: string) => { score += p; reasons.push(`${p > 0 ? "+" : ""}${p} ${why}`); };
  if (pr <= 30 && r > 30) add(2, "RSI crossed up through 30");
  if (pr >= 30 && r < 30) add(-2, "RSI crossed down through 30");
  if (r > 50) add(1, "RSI above 50");
  if (r < 50) add(-1, "RSI below 50");
  if (pm.hist <= 0 && m.hist > 0) add(2, "MACD bullish crossover");
  else if (pm.hist >= 0 && m.hist < 0) add(-2, "MACD bearish crossover");
  else if (m.hist > 0 && m.hist > pm.hist) add(1, "positive histogram expanding");
  else if (m.hist < 0 && m.hist < pm.hist) add(-1, "negative histogram expanding");
  const volumeOk = ratio != null && ratio >= 1 && last.volume > prev.volume;
  if (volumeOk && last.close > prev.close) add(2, "price rising on stronger volume");
  if (volumeOk && last.close < prev.close) add(-2, "price falling on stronger volume");
  const direction = m.hist > 0 && r >= 50 ? "Bullish" : m.hist < 0 && r < 50 ? "Bearish" : "Mixed";
  const recent = candles.slice(-20);
  const sma20 = recent.reduce((s, x) => s + x.close, 0) / 20;
  const atr = candles.slice(-14).reduce((s, x, i) => {
    const pc = candles[candles.length - 15 + i].close;
    return s + Math.max(x.high - x.low, Math.abs(x.high - pc), Math.abs(x.low - pc));
  }, 0) / 14;
  const support = Math.min(...recent.map((x) => x.low));
  const resistance = Math.max(...recent.map((x) => x.high));
  const smaBefore = candles.slice(-25, -5).reduce((s, x) => s + x.close, 0) / 20;
  const smaUp = last.close > sma20 && sma20 > smaBefore; // above a rising 20 SMA
  // Last 4 completed candles: price change and estimated buying share (close position in range, weighted by traded value)
  const last4 = candles.slice(-4);
  const chg4 = (last.close / last4[0].open - 1) * 100;
  let boughtValue = 0, tradedValue = 0;
  for (const x of last4) {
    const range = x.high - x.low, value = x.volume * x.close;
    boughtValue += value * (range > 0 ? (x.close - x.low) / range : 0.5);
    tradedValue += value;
  }
  const buy4 = tradedValue > 0 ? (boughtValue / tradedValue) * 100 : null;
  return { chg4, buy4, open: last.open, high: last.high, low: last.low, close: last.close, sma20, smaUp, atr, support, resistance, score, reasons, direction, rsi: r, ...m, volume: last.volume, avgVolume: avgVol, volumeRatio: ratio, candleTs: last.ts };
}

export type Analysis = NonNullable<ReturnType<typeof analyze>>;

/** The primary frame decides; higher frames confirm or veto. */
export function decide(
  tf: Record<Timeframe, Analysis | null>,
  primary: Timeframe = "1H",
  higher: Timeframe[] = ["4H", "1D"],
  now = Date.now()
) {
  const h1 = tf[primary];
  const stale = TIMEFRAMES.some((t) => tf[t] && now - tf[t]!.candleTs > TF_MS[t] * 2.5);
  if (!h1 || higher.some((t) => !tf[t]) || stale)
    return { score: null, signal: "WAIT", bias: "Not enough fresh data", confidence: 0, conflict: false, watch: null };
  const sign = (t: Timeframe) => (tf[t]?.direction === "Bullish" ? 1 : tf[t]?.direction === "Bearish" ? -1 : 0);
  const score = Math.max(-10, Math.min(10, h1.score + higher.reduce((sum, t) => sum + sign(t), 0)));
  const side = Math.sign(score);
  const conflict = side !== 0 && higher.some((t) => sign(t) === -side);
  const vetoed = side !== 0 && higher.every((t) => sign(t) === -side);
  // No forced calls: every check must pass, otherwise WAIT
  const blockers: string[] = [];
  if (Math.abs(score) < 6) blockers.push(`score ${score} is below 6`);
  if (vetoed) blockers.push(`${higher.join(" and ")} opposing`);
  if (side > 0 && h1.rsi >= 70) blockers.push(`RSI ${h1.rsi.toFixed(1)} is overbought`);
  if (side < 0 && h1.rsi <= 30) blockers.push(`RSI ${h1.rsi.toFixed(1)} is oversold`);
  if (h1.volumeRatio == null || h1.volumeRatio < 1) blockers.push(`volume ${h1.volumeRatio?.toFixed(2) ?? "?"}x is below average`);
  if (side !== 0 && Math.sign(h1.hist) !== side) blockers.push("MACD does not agree");
  const signal = blockers.length ? "WAIT" : side > 0 ? "LONG" : "SHORT";
  const bias = blockers.length ? `Waiting: ${blockers.join(", ")}` : "All checks passed";
  // Close but not ready: give a price to check, not an entry
  let watch = null;
  if (signal === "WAIT" && !vetoed && Math.abs(score) >= 3) {
    const pullback = side > 0 ? h1.rsi >= 65 : h1.rsi <= 35; // stretched: wait for the 20 SMA
    const price = pullback ? h1.sma20 : side > 0 ? h1.resistance : h1.support;
    watch = { side: side > 0 ? "LONG" : "SHORT", price, pullback };
  }
  let confidence = Math.abs(score) * 6;
  for (const t of TIMEFRAMES.filter((x) => x !== primary && x !== "3D")) confidence += sign(t) * side * 10;
  if (h1.volumeRatio == null || h1.volumeRatio < 1) confidence -= 15;
  if (vetoed) confidence = Math.min(confidence, 20);
  return { score, signal, bias, confidence: Math.round(Math.max(0, Math.min(95, confidence))), conflict, watch };
}
