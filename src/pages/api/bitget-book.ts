import type { NextApiRequest, NextApiResponse } from "next";

// Order book (resting buy and sell orders) plus the last 100 public fills (real buy/sell side) for one coin.
const BASE = "https://api.bitget.com/api/v3/market";
const cache = new Map<string, { until: number; data: unknown }>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BUCKETS = 8;

async function get(path: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`${BASE}/${path}`, { signal: AbortSignal.timeout(6000) });
    if (r.status === 429 || r.status >= 500) { await sleep(500 * 2 ** attempt); continue; }
    const j = await r.json();
    if (j.code !== "00000") throw new Error(j.msg || `Bitget error ${j.code}`);
    return j.data;
  }
  throw new Error("Bitget busy or rate limited");
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const symbol = String(req.query.symbol || "").toUpperCase();
  if (!/^[A-Z0-9]{2,20}USDT$/.test(symbol)) return res.status(400).json({ error: "Bad symbol" });
  const hit = cache.get(symbol);
  if (hit && !req.query.fresh && Date.now() < hit.until) return res.status(200).json(hit.data);
  try {
    const [book, fills] = await Promise.all([
      get(`orderbook?category=SPOT&symbol=${symbol}&limit=1000`),
      get(`fills?category=SPOT&symbol=${symbol}&limit=100`).catch(() => null),
    ]);
    const bids: [number, number][] = (book.b as string[][]).map((x) => [Number(x[0]), Number(x[1])]);
    const asks: [number, number][] = (book.a as string[][]).map((x) => [Number(x[0]), Number(x[1])]);
    if (!bids.length || !asks.length) throw new Error("Empty order book");
    const mid = (bids[0][0] + asks[0][0]) / 2;
    // Depth is limited to 1000 levels, so only compare the range both sides cover
    const cover = Math.min((mid - bids[bids.length - 1][0]) / mid, (asks[asks.length - 1][0] - mid) / mid);
    const bidsIn = bids.filter(([p]) => p >= mid * (1 - cover));
    const asksIn = asks.filter(([p]) => p <= mid * (1 + cover));
    const value = (l: [number, number][]) => l.reduce((s, [p, q]) => s + p * q, 0);
    const wall = (l: [number, number][]) => l.reduce((a, [p, q]) => (p * q > a.value ? { price: p, value: p * q } : a), { price: 0, value: 0 });
    const w = (cover * mid) / BUCKETS;
    const bucket = (l: [number, number][], side: 1 | -1) =>
      Array.from({ length: BUCKETS }, (_, i) => {
        const near = mid + side * i * w, far = mid + side * (i + 1) * w;
        const lo = Math.min(near, far), hi = Math.max(near, far);
        return { from: lo, to: hi, value: l.filter(([p]) => p >= lo && p < hi).reduce((s, [p, q]) => s + p * q, 0) };
      });
    const bidValue = value(bidsIn), askValue = value(asksIn);
    const big = (l: [number, number][]) =>
      [...l].sort((a, b) => b[0] * b[1] - a[0] * a[1]).slice(0, 5).map(([p, q]) => ({ price: p, size: q, value: p * q, dist: (p / mid - 1) * 100 }));
    let f: { buyPct: number; n: number; minutes: number } | null = null;
    if (Array.isArray(fills) && fills.length) {
      let buy = 0, total = 0, newest = 0, oldest = Infinity;
      for (const x of fills as { price: string; size: string; side: string; ts: string }[]) {
        const v = Number(x.price) * Number(x.size);
        total += v;
        if (x.side === "buy") buy += v;
        newest = Math.max(newest, Number(x.ts));
        oldest = Math.min(oldest, Number(x.ts));
      }
      if (total > 0) f = { buyPct: (buy / total) * 100, n: fills.length, minutes: (newest - oldest) / 60000 };
    }
    const data = {
      symbol, mid, cover, bidValue, askValue,
      buyPct: bidValue + askValue > 0 ? (bidValue / (bidValue + askValue)) * 100 : 50,
      bidWall: wall(bidsIn), askWall: wall(asksIn),
      ladder: { asks: bucket(asksIn, 1), bids: bucket(bidsIn, -1) },
      levels: { bids: bidsIn.slice(0, 50), asks: asksIn.slice(0, 50) }, // nearest the price first, as [price, size]
      bigBids: big(bidsIn), bigAsks: big(asksIn),
      fills: f, at: Date.now(),
    };
    cache.set(symbol, { until: Date.now() + 20_000, data });
    return res.status(200).json(data);
  } catch (e) {
    return res.status(502).json({ error: (e as Error).message });
  }
}
