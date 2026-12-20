import type { NextApiRequest, NextApiResponse } from "next";

// Last 7 days of completed 1H candles for one coin, split into estimated buy and sell turnover (USDT).
// Bitget candles carry no taker buy/sell split, so each candle's turnover is divided by where it closed in its range.
const cache = new Map<string, { until: number; rows: number[][] }>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HOUR = 36e5;

async function load(symbol: string): Promise<number[][]> {
  const hit = cache.get(symbol);
  if (hit && Date.now() < hit.until) return hit.rows;
  let limit = 200;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`https://api.bitget.com/api/v3/market/candles?category=SPOT&symbol=${symbol}&interval=1H&limit=${limit}`, { signal: AbortSignal.timeout(6000) });
    if (r.status === 429 || r.status >= 500) { await sleep(500 * 2 ** attempt); continue; }
    const j = await r.json();
    if (j.code !== "00000") {
      if (limit > 100) { limit = 100; continue; } // docs disagree on the max limit
      throw new Error(j.msg || `Bitget error ${j.code}`);
    }
    const now = Date.now();
    const byTs = new Map<number, number[]>();
    for (const k of j.data as string[][]) {
      const ts = Number(k[0]), high = Number(k[2]), low = Number(k[3]), close = Number(k[4]);
      const turnover = Number(k[6]) || Number(k[5]) * close;
      if (!(close > 0) || !(turnover >= 0) || ts + HOUR > now || ts < now - 7 * 24 * HOUR) continue;
      const range = high - low;
      const buy = range > 0 ? (turnover * (close - low)) / range : turnover / 2;
      byTs.set(ts, [ts, buy, turnover - buy]);
    }
    const rows = [...byTs.values()].sort((a, b) => a[0] - b[0]);
    cache.set(symbol, { until: Date.now() + 30 * 60_000, rows });
    return rows;
  }
  throw new Error("Bitget busy or rate limited");
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const symbol = String(req.query.symbol || "").toUpperCase();
  if (!/^[A-Z0-9]{2,20}USDT$/.test(symbol)) return res.status(400).json({ error: "Bad symbol" });
  try {
    return res.status(200).json({ symbol, rows: await load(symbol) });
  } catch (e) {
    return res.status(502).json({ error: (e as Error).message });
  }
}
