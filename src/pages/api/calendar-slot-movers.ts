import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@/lib/prisma";
import { isHiddenFromManage } from "@/lib/coinPriorityTiers";
import { isOlderThanLastPoll } from "@/lib/pollWindowCache";

/** Manila cron poll hours (local). */
const SLOT_HOURS = [2, 5, 8, 11, 14, 17, 20, 23] as const;

const SLOT_LABELS: Record<number, string> = {
  2: "2:05 AM",
  5: "5:05 AM",
  8: "8:05 AM",
  11: "11:05 AM",
  14: "2:05 PM",
  17: "5:05 PM",
  20: "8:05 PM",
  23: "11:05 PM",
};

/** Direction anchors — not ranked as trade movers. */
const SKIP_BASE = new Set(["BTC", "ETH", "XAUT"]);

type Mover = {
  symbol: string;
  name: string;
  pct: number;
  price: number;
};

type DayMovers = {
  date: string;
  sampleCount: number;
  topUp: Mover[];
  topDown: Mover[];
};

/** Aggregate over the full window for one coin at the selected slot. */
type CoinSlotSummary = {
  symbol: string;
  name: string;
  samples: number;
  upCount: number;
  downCount: number;
  upSharePct: number;
  avgSignedPct: number;
  avgAbsPct: number;
  /** How often this coin landed in that day's top-10 up list */
  topUpHits: number;
  /** How often in that day's top-10 down list */
  topDownHits: number;
};

type OkResponse = {
  /** null = all 3h slots aggregated (window overview, no per-day lists) */
  hour: number | null;
  label: string;
  from: string;
  to: string;
  /** Book-level: avg |move| into this slot across all coin-days */
  bookAvgAbsPct: number;
  bookUpSharePct: number;
  /** Coins that lean up most often into this slot */
  leanUp: CoinSlotSummary[];
  /** Coins that lean down most often */
  leanDown: CoinSlotSummary[];
  /** Highest average absolute swing into this slot */
  highestSwing: CoinSlotSummary[];
  days: DayMovers[];
};

type Err = { error: string };

function manilaParts(d: Date): { dayKey: string; hour: number } {
  const manila = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const dayKey = manila.toISOString().slice(0, 10);
  const hour = manila.getUTCHours();
  return { dayKey, hour };
}

function nearestSlot(hour: number): number | null {
  let best = -1;
  let bestDist = 99;
  for (const h of SLOT_HOURS) {
    const d = Math.min(Math.abs(hour - h), 24 - Math.abs(hour - h));
    if (d < bestDist && d <= 1) {
      bestDist = d;
      best = h;
    }
  }
  return best >= 0 ? best : null;
}

function baseFromSymbol(symbol: string): string {
  const s = symbol.toUpperCase();
  if (s.endsWith("PHP") && s.length > 3) return s.slice(0, -3);
  return s;
}

/**
 * GET /api/calendar-slot-movers?hour=17
 * Last ~60 Manila days: per-day top 10 up/down into the selected poll slot,
 * plus a window summary (lean up / lean down / highest swing).
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<OkResponse | Err>
) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const hourQ = req.query.hour;
  const hourProvided =
    hourQ !== undefined && hourQ !== null && String(hourQ).trim() !== "";
  let targetHour: (typeof SLOT_HOURS)[number] | null = null;
  if (hourProvided) {
    const hourRaw = Number(hourQ);
    if (!SLOT_HOURS.includes(hourRaw as (typeof SLOT_HOURS)[number])) {
      return res.status(400).json({
        error: `hour must be one of ${SLOT_HOURS.join(", ")} (or omit for all slots)`,
      });
    }
    targetHour = hourRaw as (typeof SLOT_HOURS)[number];
  }

  const CACHE_ID =
    targetHour == null
      ? "calendar-slot-movers-all-v1"
      : `calendar-slot-movers-h${targetHour}-v1`;
  const force = String(req.query.force || "") === "1";

  if (!force) {
    try {
      const log = await prisma.catalystLog.findUnique({ where: { promptId: CACHE_ID } });
      if (log?.response) {
        const cached = JSON.parse(log.response) as OkResponse & { cachedAt?: string };
        const cacheTs = cached?.cachedAt || log.updatedAt?.toISOString?.() || log.createdAt?.toISOString?.();
        // Recompute after each completed Manila poll so numbers move with 3h data
        const stale = isOlderThanLastPoll(cacheTs);
        if (
          !stale &&
          cached &&
          (Array.isArray(cached.leanUp) || Array.isArray(cached.days))
        ) {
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

  const coins = await prisma.coin.findMany({
    where: { trackingEnabled: true },
    select: { id: true, symbol: true, name: true },
  });

  const active = coins.filter((c) => {
    if (isHiddenFromManage(c.symbol)) return false;
    const base = baseFromSymbol(c.symbol);
    if (SKIP_BASE.has(base)) return false;
    return true;
  });

  const empty = (from: string, to: string): OkResponse => ({
    hour: targetHour,
    label: targetHour != null ? SLOT_LABELS[targetHour] : "All 3h poll slots",
    from,
    to,
    bookAvgAbsPct: 0,
    bookUpSharePct: 0,
    leanUp: [],
    leanDown: [],
    highestSwing: [],
    days: [],
  });

  const todayManila = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const fromManila = cutoff.toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });

  if (active.length === 0) {
    return res.status(200).json(empty(fromManila, todayManila));
  }

  const idToMeta = new Map(active.map((c) => [c.id, c]));
  const coinIds = active.map((c) => c.id);

  const records = await prisma.record.findMany({
    where: { coinId: { in: coinIds }, createdAt: { gte: cutoff } },
    select: { coinId: true, price: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  type Print = { dayKey: string; slot: number; price: number; ts: number };
  const byCoin = new Map<number, Print[]>();

  for (const r of records) {
    if (!idToMeta.has(r.coinId)) continue;
    const { dayKey, hour } = manilaParts(r.createdAt);
    const slot = nearestSlot(hour);
    if (slot == null) continue;
    const price = r.price;
    if (!Number.isFinite(price) || price <= 0) continue;
    const ts = r.createdAt.getTime();
    const list = byCoin.get(r.coinId) ?? [];
    const last = list[list.length - 1];
    if (last && last.dayKey === dayKey && last.slot === slot) {
      if (ts >= last.ts) {
        last.price = price;
        last.ts = ts;
      }
    } else {
      list.push({ dayKey, slot, price, ts });
    }
    byCoin.set(r.coinId, list);
  }

  type Acc = {
    symbol: string;
    name: string;
    samples: number;
    upCount: number;
    downCount: number;
    sumSigned: number;
    sumAbs: number;
    topUpHits: number;
    topDownHits: number;
  };
  const coinAcc = new Map<string, Acc>();
  const dayMap = new Map<string, Mover[]>();
  let bookSumAbs = 0;
  let bookUp = 0;
  let bookN = 0;

  for (const [coinId, prints] of byCoin) {
    const meta = idToMeta.get(coinId);
    if (!meta) continue;
    let prevPrice: number | null = null;
    for (const p of prints) {
      const slotMatch = targetHour == null || p.slot === targetHour;
      if (slotMatch && prevPrice != null && prevPrice > 0) {
        const pct = ((p.price - prevPrice) / prevPrice) * 100;
        if (Number.isFinite(pct)) {
          // Per-day top lists only when a specific slot is selected
          if (targetHour != null) {
            const arr = dayMap.get(p.dayKey) ?? [];
            arr.push({
              symbol: meta.symbol,
              name: meta.name,
              pct,
              price: p.price,
            });
            dayMap.set(p.dayKey, arr);
          }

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
              topUpHits: 0,
              topDownHits: 0,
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
      prevPrice = p.price;
    }
  }

  const days: DayMovers[] = [...dayMap.entries()]
    .filter(([date]) => date >= fromManila && date <= todayManila)
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, movers]) => {
      const up = [...movers].sort((a, b) => b.pct - a.pct).slice(0, 10);
      const down = [...movers].sort((a, b) => a.pct - b.pct).slice(0, 10);
      for (const m of up) {
        const acc = coinAcc.get(m.symbol);
        if (acc) acc.topUpHits += 1;
      }
      for (const m of down) {
        const acc = coinAcc.get(m.symbol);
        if (acc) acc.topDownHits += 1;
      }
      return {
        date,
        sampleCount: movers.length,
        topUp: up,
        topDown: down,
      };
    });

  const toSummary = (a: Acc): CoinSlotSummary => ({
    symbol: a.symbol,
    name: a.name,
    samples: a.samples,
    upCount: a.upCount,
    downCount: a.downCount,
    upSharePct: a.samples > 0 ? (a.upCount / a.samples) * 100 : 0,
    avgSignedPct: a.samples > 0 ? a.sumSigned / a.samples : 0,
    avgAbsPct: a.samples > 0 ? a.sumAbs / a.samples : 0,
    topUpHits: a.topUpHits,
    topDownHits: a.topDownHits,
  });

  const allSummaries = [...coinAcc.values()]
    .filter((a) => a.samples >= 3)
    .map(toSummary);

  const leanUp = [...allSummaries]
    .filter((c) => c.upSharePct >= 55 || c.avgSignedPct > 0)
    .sort((a, b) => b.upSharePct - a.upSharePct || b.avgSignedPct - a.avgSignedPct)
    .slice(0, 8);

  const leanDown = [...allSummaries]
    .filter((c) => c.upSharePct <= 45 || c.avgSignedPct < 0)
    .sort((a, b) => a.upSharePct - b.upSharePct || a.avgSignedPct - b.avgSignedPct)
    .slice(0, 8);

  const highestSwing = [...allSummaries]
    .sort((a, b) => b.avgAbsPct - a.avgAbsPct)
    .slice(0, 8);

  res.setHeader("Cache-Control", "private, max-age=120");
  const payload: OkResponse & { cachedAt: string; cachedAtManila: string } = {
    hour: targetHour,
    label: targetHour != null ? SLOT_LABELS[targetHour] : "All 3h poll slots",
    from: fromManila,
    to: todayManila,
    bookAvgAbsPct: bookN > 0 ? bookSumAbs / bookN : 0,
    bookUpSharePct: bookN > 0 ? (bookUp / bookN) * 100 : 0,
    leanUp,
    leanDown,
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
