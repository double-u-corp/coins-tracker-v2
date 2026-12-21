import type { NextApiRequest, NextApiResponse } from "next";

// Bitget spot fund flow for BTC: whale buy vs sell volume. Rate limit is 1/sec/IP, so calls are spaced out and cached.
let cache: { at: number; data: { m15: number | null; h1: number | null; h4: number | null } } | null = null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function whaleNet(period: string): Promise<number | null> {
  try {
    const r = await fetch(`https://api.bitget.com/api/v3/market/spot-fund-flow?symbol=BTCUSDT&period=${period}`, { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    if (j.code !== "00000") return null;
    const buy = Number(j.data.whaleBuyVolume), sell = Number(j.data.whaleSellVolume);
    return buy + sell > 0 ? ((buy - sell) / (buy + sell)) * 100 : null;
  } catch {
    return null;
  }
}

export default async function handler(_req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!cache || Date.now() - cache.at > 2 * 60_000) {
    const m15 = await whaleNet("15m");
    await sleep(1100);
    const h1 = await whaleNet("1h");
    await sleep(1100);
    const h4 = await whaleNet("4h");
    cache = { at: Date.now(), data: { m15, h1, h4 } };
  }
  return res.status(200).json({ ...cache.data, at: cache.at });
}
