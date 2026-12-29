import type { NextApiRequest, NextApiResponse } from "next";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Candle = { ts: number; open: number; high: number; low: number; close: number; volume: number };

/** Completed daily candles only. */
async function getDaily(symbol: string): Promise<Candle[]> {
  let limit = 50;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(
      `https://api.bitget.com/api/v3/market/candles?category=SPOT&symbol=${symbol}&interval=1D&limit=${limit}`,
      { signal: AbortSignal.timeout(8000) },
    );
    if (r.status === 429 || r.status >= 500) {
      await sleep(500 * 2 ** attempt);
      continue;
    }
    const j = await r.json();
    if (j.code !== "00000") {
      if (limit > 40) {
        limit = 40;
        continue;
      }
      throw new Error(j.msg || `Bitget error ${j.code}`);
    }
    const dayMs = 864e5;
    const byTs = new Map<number, Candle>();
    for (const k of j.data as string[][]) {
      const c = {
        ts: Number(k[0]),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
      };
      // drop the still-forming daily candle
      if (c.close > 0 && Number.isFinite(c.low) && c.ts + dayMs <= Date.now()) byTs.set(c.ts, c);
    }
    return [...byTs.values()].sort((a, b) => a.ts - b.ts);
  }
  throw new Error("Bitget busy or rate limited");
}

/**
 * 30-day support = lowest low among the last 30 completed daily candles.
 * "at" = within 1% above that low; "near" = within 2.5%.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const symbol = String(req.query.symbol || "").toUpperCase();
  if (!/^[A-Z0-9]{2,20}USDT$/.test(symbol)) return res.status(400).json({ error: "Bad symbol" });
  try {
    const candles = await getDaily(symbol);
    if (candles.length < 20) return res.status(422).json({ error: "Not enough daily candles" });
    const window = candles.slice(-30);
    const low = Math.min(...window.map((c) => c.low));
    const high = Math.max(...window.map((c) => c.high));
    const price = candles[candles.length - 1].close;
    const distPct = low > 0 ? ((price - low) / low) * 100 : 0;
    const at = distPct >= -0.15 && distPct <= 1.0; // small tolerance under the low for wick noise
    const near = distPct >= -0.15 && distPct <= 2.5;
    return res.status(200).json({
      symbol,
      price,
      support30: low,
      high30: high,
      distPct,
      at,
      near,
      days: window.length,
      from: window[0]?.ts ?? null,
      to: window[window.length - 1]?.ts ?? null,
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    return res.status(502).json({ error: (e as Error).message });
  }
}
