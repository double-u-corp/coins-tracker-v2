import type { NextApiRequest, NextApiResponse } from "next";
import { aggregate3D, analyze, decide, TIMEFRAMES, TF_MS, type Analysis, type Candle, type Timeframe } from "@/lib/bitgetSignals";

// Per server instance. Completed candles only change when the next one closes.
const cache = new Map<string, { until: number; candles: Candle[] }>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getCandles(symbol: string, tf: Timeframe): Promise<Candle[]> {
  const key = `${symbol}:${tf}`;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return hit.candles;
  let limit = 200;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`https://api.bitget.com/api/v3/market/candles?category=SPOT&symbol=${symbol}&interval=${tf}&limit=${limit}`, { signal: AbortSignal.timeout(6000) });
    if (r.status === 429 || r.status >= 500) { await sleep(500 * 2 ** attempt); continue; }
    const j = await r.json();
    if (j.code !== "00000") {
      if (limit > 100) { limit = 100; continue; } // docs disagree on the max limit
      throw new Error(j.msg || `Bitget error ${j.code}`);
    }
    const byTs = new Map<number, Candle>();
    for (const k of j.data as string[][]) {
      const c = { ts: Number(k[0]), open: Number(k[1]), high: Number(k[2]), low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]) };
      if (c.close > 0 && Number.isFinite(c.volume) && c.ts + TF_MS[tf] <= Date.now()) byTs.set(c.ts, c);
    }
    const candles = [...byTs.values()].sort((a, b) => a.ts - b.ts);
    const last = candles[candles.length - 1];
    if (last) cache.set(key, { until: Math.max(last.ts + 2 * TF_MS[tf], Date.now() + 60_000), candles });
    return candles;
  }
  throw new Error("Bitget busy or rate limited");
}

/** One coin per request, so 31 coins never hit a serverless time limit. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const symbol = String(req.query.symbol || "").toUpperCase();
  if (!/^[A-Z0-9]{2,20}USDT$/.test(symbol)) return res.status(400).json({ error: "Bad symbol" });
  try {
    if (req.query.tf === "15m") return res.status(200).json({ symbol, a: analyze(await getCandles(symbol, "15m")), updatedAt: new Date().toISOString() });
    const tf = {} as Record<Timeframe, Analysis | null>;
    for (const t of TIMEFRAMES) tf[t] = t === "3D" ? analyze(aggregate3D(await getCandles(symbol, "1D"))) : analyze(await getCandles(symbol, t));
    return res.status(200).json({ symbol, timeframes: tf, ...decide(tf), m15: decide(tf, "15m", ["1H", "4H"]), h4: decide(tf, "4H", ["1D"]), updatedAt: new Date().toISOString() });
  } catch (e) {
    console.error("bitget-signals", symbol, (e as Error).message);
    return res.status(502).json({ error: (e as Error).message });
  }
}
