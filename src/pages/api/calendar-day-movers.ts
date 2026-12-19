import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@/lib/prisma";
import { isHiddenFromManage } from "@/lib/coinPriorityTiers";
import { isOlderThanLastPoll } from "@/lib/pollWindowCache";

const SKIP_BASE = new Set(["BTC", "ETH", "XAUT"]);

type Mover = {
  symbol: string;
  name: string;
  pct: number;
  open: number;
  close: number;
};

type DayRow = {
  date: string;
  sampleCount: number;
  /** Share of coins with daily open→close up */
  upSharePct: number;
  avgSignedPct: number;
  /** bullish if ≥50% of coins up that day, else bearish */
  bias: "bullish" | "bearish";
  topBullish: Mover[];
  topBearish: Mover[];
};

type CoinDaySummary = {
  symbol: string;
  name: string;
  samples: number;
  upCount: number;
  downCount: number;
  upSharePct: number;
  avgSignedPct: number;
  avgAbsPct: number;
  topBullHits: number;
  topBearHits: number;
};

type OkResponse = {
  from: string;
  to: string;
  bookAvgAbsPct: number;
  bookUpSharePct: number;
  leanBullish: CoinDaySummary[];
  leanBearish: CoinDaySummary[];
  highestSwing: CoinDaySummary[];
  days: DayRow[];
};

type Err = { error: string };

function manilaDayKey(d: Date): string {
  const manila = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  return manila.toISOString().slice(0, 10);
}

function baseFromSymbol(symbol: string): string {
  const s = symbol.toUpperCase();
  if (s.endsWith("PHP") && s.length > 3) return s.slice(0, -3);
  return s;
}

/**
 * GET /api/calendar-day-movers
 * Last ~62 Manila days: per day open→close (first→last poll) for each coin,
 * top 8 bullish / top 8 bearish, day bias, plus window summary.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<OkResponse | Err>
) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const CACHE_ID = "calendar-day-movers-v1";
  const force = String(req.query.force || "") === "1";
  if (!force) {
    try {
      const log = await prisma.catalystLog.findUnique({ where: { promptId: CACHE_ID } });
      if (log?.response) {
        const cached = JSON.parse(log.response) as OkResponse & { cachedAt?: string };
        const cacheTs = cached?.cachedAt || log.updatedAt?.toISOString?.() || log.createdAt?.toISOString?.();
        const stale = isOlderThanLastPoll(cacheTs);
        if (!stale && cached?.days && Array.isArray(cached.days)) {
          res.setHeader("Cache-Control", "private, max-age=60");
          res.setHeader("X-Calendar-Cache", "hit");
          return res.status(200).json(cached);
        }
      }
    } catch {
      /* recompute */
    }
  }

  const LOOKBACK_DAYS = 62;
  const cutoff = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const todayManila = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const fromManila = cutoff.toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });

  const coins = await prisma.coin.findMany({
    where: { trackingEnabled: true },
    select: { id: true, symbol: true, name: true },
  });

  const active = coins.filter((c) => {
    if (isHiddenFromManage(c.symbol)) return false;
    if (SKIP_BASE.has(baseFromSymbol(c.symbol))) return false;
    return true;
  });

  const empty = (): OkResponse => ({
    from: fromManila,
    to: todayManila,
    bookAvgAbsPct: 0,
    bookUpSharePct: 0,
    leanBullish: [],
    leanBearish: [],
    highestSwing: [],
    days: [],
  });

  if (active.length === 0) {
    res.setHeader("Cache-Control", "private, max-age=120");
    return res.status(200).json(empty());
  }

  const idToMeta = new Map(active.map((c) => [c.id, c]));
  const coinIds = active.map((c) => c.id);

  const records = await prisma.record.findMany({
    where: { coinId: { in: coinIds }, createdAt: { gte: cutoff } },
    select: { coinId: true, price: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  // coinId → dayKey → { first, last, firstTs, lastTs }
  type DayOH = { open: number; close: number; openTs: number; closeTs: number };
  const byCoinDay = new Map<number, Map<string, DayOH>>();

  for (const r of records) {
    if (!idToMeta.has(r.coinId)) continue;
    if (!(r.price > 0)) continue;
    const dayKey = manilaDayKey(r.createdAt);
    const ts = r.createdAt.getTime();
    let dayMap = byCoinDay.get(r.coinId);
    if (!dayMap) {
      dayMap = new Map();
      byCoinDay.set(r.coinId, dayMap);
    }
    const cur = dayMap.get(dayKey);
    if (!cur) {
      dayMap.set(dayKey, { open: r.price, close: r.price, openTs: ts, closeTs: ts });
    } else {
      if (ts < cur.openTs) {
        cur.open = r.price;
        cur.openTs = ts;
      }
      if (ts >= cur.closeTs) {
        cur.close = r.price;
        cur.closeTs = ts;
      }
    }
  }

  type Acc = {
    symbol: string;
    name: string;
    samples: number;
    upCount: number;
    downCount: number;
    sumSigned: number;
    sumAbs: number;
    topBullHits: number;
    topBearHits: number;
  };
  const coinAcc = new Map<string, Acc>();
  const dayMap = new Map<string, Mover[]>();
  let bookSumAbs = 0;
  let bookUp = 0;
  let bookN = 0;

  for (const [coinId, days] of byCoinDay) {
    const meta = idToMeta.get(coinId);
    if (!meta) continue;
    for (const [dayKey, oh] of days) {
      if (!(oh.open > 0)) continue;
      // Need at least some span (not single identical tick only) — still allow single print as 0
      const pct = ((oh.close - oh.open) / oh.open) * 100;
      if (!Number.isFinite(pct)) continue;

      const arr = dayMap.get(dayKey) ?? [];
      arr.push({
        symbol: meta.symbol,
        name: meta.name,
        pct,
        open: oh.open,
        close: oh.close,
      });
      dayMap.set(dayKey, arr);

      let acc = coinAcc.get(meta.symbol);
      if (!acc) {
        acc = {
          symbol: meta.symbol,
          name: meta.name,
          samples: 0,
          upCount: 0,
          downCount: 0,
          sumSigned: 0,
          sumAbs: 0,
          topBullHits: 0,
          topBearHits: 0,
        };
        coinAcc.set(meta.symbol, acc);
      }
      acc.samples += 1;
      acc.sumSigned += pct;
      acc.sumAbs += Math.abs(pct);
      if (pct > 0) acc.upCount += 1;
      else if (pct < 0) acc.downCount += 1;
      bookSumAbs += Math.abs(pct);
      bookN += 1;
      if (pct > 0) bookUp += 1;
    }
  }

  const days: DayRow[] = [...dayMap.entries()]
    .filter(([date]) => date >= fromManila && date <= todayManila)
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, movers]) => {
      const ups = movers.filter((m) => m.pct > 0).length;
      const upSharePct = movers.length ? (ups / movers.length) * 100 : 0;
      const avgSignedPct =
        movers.length > 0
          ? movers.reduce((a, m) => a + m.pct, 0) / movers.length
          : 0;
      const bias: "bullish" | "bearish" = upSharePct >= 50 ? "bullish" : "bearish";
      const topBullish = [...movers].sort((a, b) => b.pct - a.pct).slice(0, 8);
      const topBearish = [...movers].sort((a, b) => a.pct - b.pct).slice(0, 8);
      for (const m of topBullish) {
        const acc = coinAcc.get(m.symbol);
        if (acc) acc.topBullHits += 1;
      }
      for (const m of topBearish) {
        const acc = coinAcc.get(m.symbol);
        if (acc) acc.topBearHits += 1;
      }
      return {
        date,
        sampleCount: movers.length,
        upSharePct: Number(upSharePct.toFixed(1)),
        avgSignedPct: Number(avgSignedPct.toFixed(3)),
        bias,
        topBullish,
        topBearish,
      };
    });

  const toSummary = (a: Acc): CoinDaySummary => ({
    symbol: a.symbol,
    name: a.name,
    samples: a.samples,
    upCount: a.upCount,
    downCount: a.downCount,
    upSharePct: a.samples > 0 ? (a.upCount / a.samples) * 100 : 0,
    avgSignedPct: a.samples > 0 ? a.sumSigned / a.samples : 0,
    avgAbsPct: a.samples > 0 ? a.sumAbs / a.samples : 0,
    topBullHits: a.topBullHits,
    topBearHits: a.topBearHits,
  });

  const allSummaries = [...coinAcc.values()]
    .filter((a) => a.samples >= 3)
    .map(toSummary);

  const leanBullish = [...allSummaries]
    .filter((c) => c.upSharePct >= 55 || c.avgSignedPct > 0)
    .sort((a, b) => b.upSharePct - a.upSharePct || b.avgSignedPct - a.avgSignedPct)
    .slice(0, 8);

  const leanBearish = [...allSummaries]
    .filter((c) => c.upSharePct <= 45 || c.avgSignedPct < 0)
    .sort((a, b) => a.upSharePct - b.upSharePct || a.avgSignedPct - b.avgSignedPct)
    .slice(0, 8);

  const highestSwing = [...allSummaries]
    .sort((a, b) => b.avgAbsPct - a.avgAbsPct)
    .slice(0, 8);

  const payload: OkResponse & { cachedAt: string; cachedAtManila: string } = {
    from: fromManila,
    to: todayManila,
    bookAvgAbsPct: bookN > 0 ? bookSumAbs / bookN : 0,
    bookUpSharePct: bookN > 0 ? (bookUp / bookN) * 100 : 0,
    leanBullish,
    leanBearish,
    highestSwing,
    days,
    cachedAt: new Date().toISOString(),
    cachedAtManila: new Date().toLocaleString("en-US", {
      timeZone: "Asia/Manila",
      dateStyle: "medium",
      timeStyle: "short",
    }),
  };

  try {
    await prisma.catalystLog.upsert({
      where: { promptId: CACHE_ID },
      create: {
        promptId: CACHE_ID,
        category: "Calendar",
        response: JSON.stringify(payload),
      },
      update: {
        category: "Calendar",
        response: JSON.stringify(payload),
      },
    });
  } catch {
    /* non-fatal */
  }

  res.setHeader("Cache-Control", "private, max-age=120");
  res.setHeader("X-Calendar-Cache", force ? "refresh" : "miss");
  return res.status(200).json(payload);
}
