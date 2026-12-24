import type { NextApiRequest, NextApiResponse } from "next";

// Candles for one coin since a given moment, used to check which level (SL, TP1, TP) a suggested trade reached first.
// The newest candle is still forming; its high and low so far are included.
const STEPS = [["1m", 60_000, 16 * 36e5], ["5m", 300_000, 83 * 36e5], ["15m", 900_000, 10 * 24 * 36e5]] as const; // finest candle that still fits in 1000 candles
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const symbol = String(req.query.symbol || "").toUpperCase();
  const since = Number(req.query.since);
  if (!/^[A-Z0-9]{2,20}USDT$/.test(symbol)) return res.status(400).json({ error: "Bad symbol" });
  const age = Date.now() - since;
  if (!(since > 0) || age < 0) return res.status(400).json({ error: "Bad start time" });
  const step = STEPS.find(([, , max]) => age <= max);
  if (!step) return res.status(400).json({ error: "Older than 10 days, too old to check" });
  const [interval, ms] = step;
  const wanted = Math.min(1000, Math.ceil(age / ms) + 3);
  const limits = [wanted, 200, 100].filter((x, i, a) => a.indexOf(x) === i && x <= wanted);
  let li = 0;
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      const r = await fetch(`https://api.bitget.com/api/v3/market/candles?category=SPOT&symbol=${symbol}&interval=${interval}&limit=${limits[li]}`, { signal: AbortSignal.timeout(8000) });
      if (r.status === 429 || r.status >= 500) { await sleep(500 * 2 ** Math.min(attempt, 3)); continue; }
      const j = await r.json();
      if (j.code !== "00000") {
        if (li < limits.length - 1) { li++; continue; }
        throw new Error(j.msg || `Bitget error ${j.code}`);
      }
      const all = (j.data as string[][]).map((k) => ({ ts: Number(k[0]), high: Number(k[2]), low: Number(k[3]), close: Number(k[4]) })).filter((b) => b.close > 0).sort((a, b) => a.ts - b.ts);
      if (!all.length) throw new Error("No candles returned");
      // Candles that start before the moment of entry are left out, so the first part of that candle is not covered
      const bars = all.filter((b) => b.ts >= since);
      return res.status(200).json({ interval, partial: all[0].ts > since + ms, from: all[0].ts, bars: bars.map((b) => [b.ts, b.high, b.low, b.close]), price: all[all.length - 1].close });
    }
    throw new Error("Bitget busy or rate limited");
  } catch (e) {
    return res.status(502).json({ error: (e as Error).message });
  }
}
