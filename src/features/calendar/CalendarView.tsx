import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Dropdown from "@/components/Dropdown";
import AlertBanner from "@/components/AlertBanner";
import { formatPhp } from "@/lib/format";
import { pollRefreshHint } from "@/lib/pollWindowCache";
import { useCalendarLogic } from "./useCalendarLogic";

// Chronological within the Manila day: 2:05 first, 23:05 last.
const POLL_SLOT_HOURS = [2, 5, 8, 11, 14, 17, 20, 23] as const;
const POLL_SLOT_LABELS: Record<number, string> = {
  8: "8:05",
  11: "11:05",
  14: "14:05",
  17: "17:05",
  20: "20:05",
  23: "23:05",
  2: "2:05",
  5: "5:05",
};

type SlotMover = { symbol: string; name: string; pct: number; price: number };
type SlotDayMovers = {
  date: string;
  sampleCount: number;
  topUp: SlotMover[];
  topDown: SlotMover[];
};
type CoinSlotSummary = {
  symbol: string;
  name: string;
  samples: number;
  upCount: number;
  downCount: number;
  upSharePct: number;
  avgSignedPct: number;
  avgAbsPct: number;
  topUpHits: number;
  topDownHits: number;
};
type SlotMoversResponse = {
  hour: number | null;
  label: string;
  cachedAt?: string;
  cachedAtManila?: string;
  from: string;
  to: string;
  bookAvgAbsPct?: number;
  bookUpSharePct?: number;
  leanUp?: CoinSlotSummary[];
  leanDown?: CoinSlotSummary[];
  highestSwing?: CoinSlotSummary[];
  days: SlotDayMovers[];
};


type DayMover = { symbol: string; name: string; pct: number; open: number; close: number };
type DayBiasRow = {
  date: string;
  sampleCount: number;
  upSharePct: number;
  avgSignedPct: number;
  bias: "bullish" | "bearish";
  topBullish: DayMover[];
  topBearish: DayMover[];
};
type CoinDaySummary = {
  symbol: string;
  name: string;
  samples: number;
  upSharePct: number;
  avgSignedPct: number;
  avgAbsPct: number;
};
type DayMoversResponse = {
  from: string;
  to: string;
  bookAvgAbsPct?: number;
  bookUpSharePct?: number;
  leanBullish?: CoinDaySummary[];
  leanBearish?: CoinDaySummary[];
  highestSwing?: CoinDaySummary[];
  days: DayBiasRow[];
  cachedAt?: string;
  cachedAtManila?: string;
};

type MarketLean = "bullish" | "bearish" | "mixed";

type MarketReadSummary = {
  lean: MarketLean;
  dayLean: MarketLean;
  slotLean: MarketLean;
  recentLean: MarketLean;
  dayUpShare: number;
  slotUpShare: number;
  recentNote: string;
  lookoutUp: { symbol: string; name: string; note: string }[];
  lookoutDown: { symbol: string; name: string; note: string }[];
  unexpected: { symbol: string; name: string; note: string }[];
  swingWatch: { symbol: string; name: string; note: string }[];
  headline: string;
  generatedAt: string;
};

function leanFromUpShare(upSharePct: number | undefined | null): MarketLean {
  const u = upSharePct ?? 50;
  if (u >= 55) return "bullish";
  if (u <= 45) return "bearish";
  return "mixed";
}

function combineLeans(a: MarketLean, b: MarketLean): MarketLean {
  if (a === b) return a;
  if (a === "mixed") return b;
  if (b === "mixed") return a;
  return "mixed";
}

function buildMarketReadSummary(
  day: DayMoversResponse | null,
  slot: SlotMoversResponse | null
): MarketReadSummary | null {
  if (!day && !slot) return null;

  const dayUp = day?.bookUpSharePct ?? 50;
  const slotUp = slot?.bookUpSharePct ?? 50;
  const dayLean = day ? leanFromUpShare(day.bookUpSharePct) : "mixed";
  const slotLean = slot ? leanFromUpShare(slot.bookUpSharePct) : "mixed";

  const recentDays = (day?.days || []).slice(0, 3);
  let recentBull = 0;
  let recentBear = 0;
  for (const d of recentDays) {
    if (d.bias === "bullish") recentBull++;
    else recentBear++;
  }
  const recentLean: MarketLean =
    recentDays.length === 0
      ? "mixed"
      : recentBull > recentBear
        ? "bullish"
        : recentBear > recentBull
          ? "bearish"
          : "mixed";
  const recentNote =
    recentDays.length === 0
      ? "No recent day rows"
      : `Last ${recentDays.length} Manila day(s): ${recentBull} bullish / ${recentBear} bearish` +
        (recentDays[0]
          ? ` · latest ${recentDays[0].date} ${recentDays[0].bias} (${(recentDays[0].upSharePct ?? 0).toFixed(0)}% up)`
          : "");

  let lean = combineLeans(dayLean, slotLean);
  lean = combineLeans(lean, recentLean);

  const lookoutUp: MarketReadSummary["lookoutUp"] = [];
  const lookoutDown: MarketReadSummary["lookoutDown"] = [];
  const seenUp = new Set<string>();
  const seenDown = new Set<string>();

  for (const c of day?.leanBullish || []) {
    if (seenUp.has(c.symbol)) continue;
    seenUp.add(c.symbol);
    lookoutUp.push({
      symbol: c.symbol,
      name: c.name,
      note: `day lean ${c.upSharePct.toFixed(0)}% up · avg ${(c.avgSignedPct >= 0 ? "+" : "") + c.avgSignedPct.toFixed(2)}%`,
    });
  }
  for (const c of slot?.leanUp || []) {
    if (seenUp.has(c.symbol)) continue;
    seenUp.add(c.symbol);
    lookoutUp.push({
      symbol: c.symbol,
      name: c.name,
      note: `3h lean ${c.upSharePct.toFixed(0)}% up · avg ${(c.avgSignedPct >= 0 ? "+" : "") + c.avgSignedPct.toFixed(2)}%`,
    });
  }

  for (const c of day?.leanBearish || []) {
    if (seenDown.has(c.symbol)) continue;
    seenDown.add(c.symbol);
    lookoutDown.push({
      symbol: c.symbol,
      name: c.name,
      note: `day lean ${c.upSharePct.toFixed(0)}% up · avg ${(c.avgSignedPct >= 0 ? "+" : "") + c.avgSignedPct.toFixed(2)}%`,
    });
  }
  for (const c of slot?.leanDown || []) {
    if (seenDown.has(c.symbol)) continue;
    seenDown.add(c.symbol);
    lookoutDown.push({
      symbol: c.symbol,
      name: c.name,
      note: `3h lean ${c.upSharePct.toFixed(0)}% up · avg ${(c.avgSignedPct >= 0 ? "+" : "") + c.avgSignedPct.toFixed(2)}%`,
    });
  }

  const unexpected: MarketReadSummary["unexpected"] = [];
  const latest = recentDays[0];
  if (latest) {
    if (latest.bias === "bearish") {
      for (const m of (latest.topBullish || []).slice(0, 4)) {
        unexpected.push({
          symbol: m.symbol,
          name: m.name,
          note: `${latest.date}: +${m.pct.toFixed(2)}% while book day was bearish`,
        });
      }
    } else {
      for (const m of (latest.topBearish || []).slice(0, 4)) {
        unexpected.push({
          symbol: m.symbol,
          name: m.name,
          note: `${latest.date}: ${m.pct.toFixed(2)}% while book day was bullish`,
        });
      }
    }
  }

  // High-swing names that aren't already the clear lean leaders
  const swingWatch: MarketReadSummary["swingWatch"] = [];
  for (const c of [...(day?.highestSwing || []), ...(slot?.highestSwing || [])].slice(0, 8)) {
    if (seenUp.has(c.symbol) || seenDown.has(c.symbol)) continue;
    if (swingWatch.some((x) => x.symbol === c.symbol)) continue;
    swingWatch.push({
      symbol: c.symbol,
      name: c.name,
      note: `high |move| ~${c.avgAbsPct.toFixed(2)}% avg`,
    });
    if (swingWatch.length >= 5) break;
  }

  const leanWord =
    lean === "bullish" ? "BULLISH" : lean === "bearish" ? "BEARISH" : "MIXED";
  const headline = `Market read · ${leanWord} — day book ${(dayUp ?? 50).toFixed(0)}% up · 3h book ${(slotUp ?? 50).toFixed(0)}% up · ${recentNote}`;

  return {
    lean,
    dayLean,
    slotLean,
    recentLean,
    dayUpShare: dayUp,
    slotUpShare: slotUp,
    recentNote,
    lookoutUp: lookoutUp.slice(0, 6),
    lookoutDown: lookoutDown.slice(0, 6),
    unexpected: unexpected.slice(0, 6),
    swingWatch,
    headline,
    generatedAt: new Date().toISOString(),
  };
}

const SLOT_PILL_LABELS: Record<number, string> = {
  2: "2:05",
  5: "5:05",
  8: "8:05",
  11: "11:05",
  14: "14:05",
  17: "17:05",
  20: "20:05",
  23: "23:05",
};

type PollHit = { price: number; dist: number; ts: number };

/** Groups 3h points into Manila calendar days → nearest scheduled poll slot (same rules as Chart page). */
function buildPollsByDay(points: unknown[] | null): Map<string, Map<number, PollHit>> {
  const byDay = new Map<string, Map<number, PollHit>>();
  if (!points) return byDay;
  for (const pt of points as { period?: string; close?: number; high?: number }[]) {
    if (!pt.period) continue;
    const tms = new Date(pt.period).getTime();
    if (!Number.isFinite(tms)) continue;
    const manila = new Date(tms + 8 * 60 * 60 * 1000);
    const dayKey = manila.toISOString().slice(0, 10);
    const hour = manila.getUTCHours();
    let slot = -1;
    let best = 99;
    for (const h of POLL_SLOT_HOURS) {
      const d = Math.min(Math.abs(hour - h), 24 - Math.abs(hour - h));
      if (d < best && d <= 1) {
        best = d;
        slot = h;
      }
    }
    if (slot < 0) continue;
    const price = typeof pt.close === "number" ? pt.close : typeof pt.high === "number" ? pt.high : null;
    if (price == null || !Number.isFinite(price)) continue;
    const day = byDay.get(dayKey) ?? new Map<number, PollHit>();
    const prev = day.get(slot);
    if (!prev || best < prev.dist || (best === prev.dist && tms >= prev.ts)) {
      day.set(slot, { price, dist: best, ts: tms });
    }
    byDay.set(dayKey, day);
  }
  return byDay;
}


export default function CalendarView() {
  const {
    coinOptions,
    selectedSymbol,
    setSelectedSymbol,
    monthCursor,
    goToPreviousMonth,
    goToNextMonth,
    days,
    allCoinsData,
    intradayPoints,
    loading,
    error,
    refreshCalendar,
  } = useCalendarLogic();

  const pollHint = pollRefreshHint();

  const [marketSortBy, setMarketSortBy] = useState<string>("volatility-desc");
  const [copied, setCopied] = useState(false);

  /** 3h slot book movers — last ~2 months, top 10 up/down per day */
  const [slotHour, setSlotHour] = useState<string>("");
  const [slotMovers, setSlotMovers] = useState<SlotMoversResponse | null>(null);
  const [slotLoading, setSlotLoading] = useState(false);
  const [slotError, setSlotError] = useState<string | null>(null);

  const [dayMovers, setDayMovers] = useState<DayMoversResponse | null>(null);
  const [dayLoading, setDayLoading] = useState(false);
  const [dayError, setDayError] = useState<string | null>(null);
  const [dayForce, setDayForce] = useState(0);
  const [slotForce, setSlotForce] = useState(0);
  const [marketRead, setMarketRead] = useState<MarketReadSummary | null>(null);
  const [marketReadPending, setMarketReadPending] = useState(false);
  const [marketReadError, setMarketReadError] = useState<string | null>(null);

  /** After both day + 3h refreshes finish, build the market-read summary. */
  useEffect(() => {
    if (!marketReadPending) return;
    if (dayLoading || slotLoading) return;
    if (dayError && slotError) {
      setMarketReadError(dayError || slotError || "Failed to load movers");
      setMarketReadPending(false);
      return;
    }
    const summary = buildMarketReadSummary(dayMovers, slotMovers);
    if (!summary) {
      setMarketReadError("No day/3h mover data yet — try again after a poll.");
      setMarketReadPending(false);
      return;
    }
    setMarketRead(summary);
    setMarketReadError(null);
    setMarketReadPending(false);
  }, [
    marketReadPending,
    dayLoading,
    slotLoading,
    dayMovers,
    slotMovers,
    dayError,
    slotError,
  ]);

  const runMarketRead = () => {
    setMarketReadError(null);
    setMarketReadPending(true);
    refreshCalendar();
    setDayForce((n) => n + 1);
    setSlotForce((n) => n + 1);
  };

  useEffect(() => {
    let cancelled = false;
    setSlotLoading(true);
    setSlotError(null);
    const params = new URLSearchParams();
    if (slotHour) params.set("hour", slotHour);
    if (slotForce > 0) params.set("force", "1");
    const qs = params.toString() ? `?${params}` : "";
    fetch(`/api/calendar-slot-movers${qs}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "Failed to load slot movers");
        return data as SlotMoversResponse;
      })
      .then((data) => {
        if (!cancelled) setSlotMovers(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setSlotMovers(null);
          setSlotError((err as Error).message || "Failed to load");
        }
      })
      .finally(() => {
        if (!cancelled) setSlotLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slotHour, slotForce]);

  useEffect(() => {
    let cancelled = false;
    setDayLoading(true);
    setDayError(null);
    const dayQs = dayForce > 0 ? "?force=1" : "";
    fetch(`/api/calendar-day-movers${dayQs}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "Failed to load day movers");
        return data as DayMoversResponse;
      })
      .then((data) => {
        if (!cancelled) setDayMovers(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setDayMovers(null);
          setDayError((err as Error).message || "Failed to load");
        }
      })
      .finally(() => {
        if (!cancelled) setDayLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [dayForce]);

  const monthLabel = monthCursor.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  const formatDateShort = (dateStr: string) =>
    new Date(dateStr).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  const recordsWithData = useMemo(
    () =>
      days
        .filter((d) => d.high != null && d.low != null)
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
    [days]
  );

  const monthHighest =
    recordsWithData.length > 0 ? Math.max(...recordsWithData.map((d) => d.high as number)) : null;
  const monthLowest =
    recordsWithData.length > 0 ? Math.min(...recordsWithData.map((d) => d.low as number)) : null;
  const highestRecord = recordsWithData.find((d) => d.high === monthHighest);
  const lowestRecord = recordsWithData.find((d) => d.low === monthLowest);
  const volatilitySpread =
    monthHighest && monthLowest && monthLowest > 0
      ? ((monthHighest - monthLowest) / monthLowest) * 100
      : 0;

  const nowPrice = coinOptions.find((c) => c.symbol === selectedSymbol)?.currentPrice ?? null;

  /** Per-day breakdown: swing %, midpoint, change vs previous day, range-bar position. */
  const dailyTiles = useMemo(() => {
    const span =
      monthHighest != null && monthLowest != null ? monthHighest - monthLowest : 0;
    const pos = (v: number) =>
      span > 0 && monthLowest != null
        ? Math.min(100, Math.max(0, ((v - monthLowest) / span) * 100))
        : 0;
    const todayStr = new Date().toDateString();
    const pollsByDay = buildPollsByDay(intradayPoints);

    return recordsWithData.map((record, i) => {
      const high = record.high as number;
      const low = record.low as number;
      const mid = (high + low) / 2;
      const swing = low > 0 ? ((high - low) / low) * 100 : 0;
      const prev = recordsWithData[i + 1]; // list is newest → oldest
      const prevMid = prev ? ((prev.high as number) + (prev.low as number)) / 2 : null;
      const delta = prevMid != null && prevMid > 0 ? ((mid - prevMid) / prevMid) * 100 : null;
      const isToday = new Date(record.date).toDateString() === todayStr;
      const barLeft = pos(low);
      const barWidth = Math.max(3, pos(high) - barLeft);
      const nowPos =
        isToday && nowPrice != null && nowPrice > 0 ? pos(nowPrice) : null;

      // Poll tiles for this day. Change is vs the previous poll in time order.
      const hits = pollsByDay.get(String(record.date).slice(0, 10));
      let latestHour: number | null = null;
      let latestTs = -1;
      const deltaByHour = new Map<number, number>();
      if (hits) {
        let prevPrice: number | null = null;
        for (const h of [...POLL_SLOT_HOURS].sort((a, b) => a - b)) {
          const hit = hits.get(h);
          if (!hit) continue;
          if (prevPrice != null && prevPrice > 0) {
            deltaByHour.set(h, ((hit.price - prevPrice) / prevPrice) * 100);
          }
          prevPrice = hit.price;
          if (hit.ts >= latestTs) {
            latestTs = hit.ts;
            latestHour = h;
          }
        }
      }
      const polls = POLL_SLOT_HOURS.map((hour) => {
        const hit = hits?.get(hour);
        return {
          hour,
          label: POLL_SLOT_LABELS[hour],
          price: hit?.price ?? null,
          delta: deltaByHour.get(hour) ?? null,
          isCurrent: isToday && latestHour === hour && hit != null,
        };
      });
      const hasPolls = polls.some((p) => p.price != null);

      return { record, mid, swing, delta, isToday, barLeft, barWidth, nowPos, polls, hasPolls };
    });
  }, [recordsWithData, monthHighest, monthLowest, nowPrice, intradayPoints]);

  /** Poll tiles keep a FIXED size; only the price font shrinks (via container units) to fit the longest price. */
  const pollPriceLen = useMemo(() => {
    let longest = 6;
    for (const d of dailyTiles) {
      for (const p of d.polls) {
        if (p.price != null) longest = Math.max(longest, formatPhp(p.price).length);
      }
    }
    return longest;
  }, [dailyTiles]);
  const pollPriceFont = `max(0.5rem, min(0.6875rem, calc((100cqw - 0.5rem) / ${(pollPriceLen * 0.62).toFixed(2)})))`;

  const coinCardsData = coinOptions.map((coin) => {
    const coinDays = (allCoinsData[coin.symbol] || []).filter(
      (d) => d.high != null && d.low != null
    );
    const coinHigh = coinDays.length > 0 ? Math.max(...coinDays.map((d) => d.high as number)) : null;
    const coinLow = coinDays.length > 0 ? Math.min(...coinDays.map((d) => d.low as number)) : null;
    const highRec = coinDays.find((d) => d.high === coinHigh);
    const lowRec = coinDays.find((d) => d.low === coinLow);
    const spread =
      coinHigh && coinLow && coinLow > 0 ? ((coinHigh - coinLow) / coinLow) * 100 : 0;
    return { coin, coinDays, coinHigh, coinLow, highRec, lowRec, spread };
  });

  const sortedCoinCards = [...coinCardsData]
    .sort((a, b) => {
      if (marketSortBy === "volatility-desc") return b.spread - a.spread;
      if (marketSortBy === "volatility-asc") return a.spread - b.spread;
      if (marketSortBy === "name") return a.coin.name.localeCompare(b.coin.name);
      return 0;
    })
    .map((item, index) => ({ ...item, rank: index + 1 }));

  const currentSortedCoin = sortedCoinCards.find((c) => c.coin.symbol === selectedSymbol);

  const coinDropdownOptions = [
    { label: "🌐 All Coins (Overview)", value: "" },
    ...sortedCoinCards.map(({ coin, rank, spread }) => ({
      label: `#${rank} ${coin.name} (${coin.symbol})${spread > 0 ? ` — ${spread.toFixed(1)}%` : ""}`,
      value: coin.symbol,
    })),
  ];

  const handleCopySummary = async () => {
    const rankText = currentSortedCoin ? `Rank #${currentSortedCoin.rank}` : "Rank #N/A";
    const summaryText =
      `👑 ${rankText}\n` +
      `${currentSortedCoin?.coin.name || selectedSymbol} (${selectedSymbol})\n` +
      `Month: ${monthLabel}\n` +
      `🏆 Month High ${highestRecord ? formatDateShort(highestRecord.date) : "N/A"}\n` +
      `${monthHighest != null ? formatPhp(monthHighest) : "—"}\n` +
      `📉 Month Low ${lowestRecord ? formatDateShort(lowestRecord.date) : "N/A"}\n` +
      `${monthLowest != null ? formatPhp(monthLowest) : "—"}\n` +
      `📊 Monthly Swing ${volatilitySpread.toFixed(1)}%`;

    try {
      await navigator.clipboard.writeText(summaryText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-5 pb-20 sm:pb-10 relative">
      {selectedSymbol && nowPrice != null && nowPrice > 0 && (
        <div
          className="fixed bottom-3 left-3 right-3 z-40 sm:sticky sm:top-2 sm:bottom-auto sm:self-end sm:w-auto sm:z-30"
          aria-live="polite"
        >
          <div className="mx-auto flex max-w-lg items-center justify-between gap-3 rounded-xl border border-sky-300 bg-sky-50/95 px-3 py-2.5 shadow-lg backdrop-blur sm:mx-0 sm:max-w-none sm:shadow-md">
            <div className="min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wide text-sky-800">
                {currentSortedCoin ? `#${currentSortedCoin.rank} · ` : ""}
                {coinOptions.find((c) => c.symbol === selectedSymbol)?.name || selectedSymbol}
                <span className="font-mono font-semibold text-sky-700/80"> {selectedSymbol}</span>
              </div>
              <div className="text-base sm:text-lg font-extrabold tabular-nums text-sky-950">
                {formatPhp(nowPrice)}
              </div>
            </div>
            <span className="shrink-0 rounded-full bg-sky-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
              Now
            </span>
          </div>
        </div>
      )}

      {/* Market read — refresh day + 3h book, then summarize lean / lookouts */}
      <section className="rounded-2xl border border-slate-300 bg-gradient-to-br from-slate-50 via-white to-sky-50/50 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-extrabold text-slate-900">Market read · day + 3h book</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
              Runs <span className="font-semibold">Daily bias</span> and{" "}
              <span className="font-semibold">3h poll book movers</span>, then summarizes lean
              (bullish / bearish / mixed), coins to watch, and unexpected moves. Not a buy/sell
              signal — context for where the book has been headed.
            </p>
            <p className="mt-1 text-[10px] font-medium text-slate-600">⏱ {pollHint.line}</p>
          </div>
          <button
            type="button"
            disabled={marketReadPending || dayLoading || slotLoading}
            onClick={runMarketRead}
            className="shrink-0 rounded-md border border-slate-800 bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {marketReadPending || dayLoading || slotLoading
              ? "Reading market…"
              : "▶ Run market read"}
          </button>
        </div>

        {marketReadError && <AlertBanner variant="error" message={marketReadError} />}

        {marketRead && !marketReadPending && (
          <div className="space-y-3">
            <div
              className={`rounded-xl border px-3 py-2.5 ${
                marketRead.lean === "bullish"
                  ? "border-emerald-300 bg-emerald-50/90"
                  : marketRead.lean === "bearish"
                    ? "border-rose-300 bg-rose-50/90"
                    : "border-amber-300 bg-amber-50/90"
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-wide ${
                    marketRead.lean === "bullish"
                      ? "bg-emerald-600 text-white"
                      : marketRead.lean === "bearish"
                        ? "bg-rose-600 text-white"
                        : "bg-amber-600 text-white"
                  }`}
                >
                  {marketRead.lean}
                </span>
                <span className="text-[11px] font-semibold text-slate-800">{marketRead.headline}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-2 text-[10px] font-medium text-slate-600">
                <span>
                  Day window: <strong>{marketRead.dayLean}</strong> (
                  {marketRead.dayUpShare.toFixed(0)}% up)
                </span>
                <span>·</span>
                <span>
                  3h book: <strong>{marketRead.slotLean}</strong> (
                  {marketRead.slotUpShare.toFixed(0)}% up)
                </span>
                <span>·</span>
                <span>
                  Recent days: <strong>{marketRead.recentLean}</strong>
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-lg border border-emerald-100 bg-white/90 p-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">
                  Look out · lean up
                </div>
                <ul className="mt-1.5 space-y-1">
                  {marketRead.lookoutUp.length === 0 ? (
                    <li className="text-[11px] text-slate-500">None clear</li>
                  ) : (
                    marketRead.lookoutUp.map((c) => (
                      <li key={`mu-${c.symbol}`} className="text-[11px]">
                        <Link
                          href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                          className="font-bold text-slate-900 hover:text-indigo-600"
                        >
                          {c.name}
                        </Link>
                        <span className="text-slate-500"> · {c.note}</span>
                      </li>
                    ))
                  )}
                </ul>
              </div>
              <div className="rounded-lg border border-rose-100 bg-white/90 p-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wide text-rose-800">
                  Look out · lean down
                </div>
                <ul className="mt-1.5 space-y-1">
                  {marketRead.lookoutDown.length === 0 ? (
                    <li className="text-[11px] text-slate-500">None clear</li>
                  ) : (
                    marketRead.lookoutDown.map((c) => (
                      <li key={`md-${c.symbol}`} className="text-[11px]">
                        <Link
                          href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                          className="font-bold text-slate-900 hover:text-indigo-600"
                        >
                          {c.name}
                        </Link>
                        <span className="text-slate-500"> · {c.note}</span>
                      </li>
                    ))
                  )}
                </ul>
              </div>
              <div className="rounded-lg border border-amber-100 bg-white/90 p-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wide text-amber-900">
                  Unexpected vs latest day bias
                </div>
                <ul className="mt-1.5 space-y-1">
                  {marketRead.unexpected.length === 0 ? (
                    <li className="text-[11px] text-slate-500">None flagged</li>
                  ) : (
                    marketRead.unexpected.map((c) => (
                      <li key={`ux-${c.symbol}`} className="text-[11px]">
                        <Link
                          href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                          className="font-bold text-slate-900 hover:text-indigo-600"
                        >
                          {c.name}
                        </Link>
                        <span className="text-slate-500"> · {c.note}</span>
                      </li>
                    ))
                  )}
                </ul>
              </div>
              <div className="rounded-lg border border-violet-100 bg-white/90 p-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wide text-violet-900">
                  High-swing (noisy)
                </div>
                <ul className="mt-1.5 space-y-1">
                  {marketRead.swingWatch.length === 0 ? (
                    <li className="text-[11px] text-slate-500">Covered in lean lists</li>
                  ) : (
                    marketRead.swingWatch.map((c) => (
                      <li key={`sw-${c.symbol}`} className="text-[11px]">
                        <Link
                          href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                          className="font-bold text-slate-900 hover:text-indigo-600"
                        >
                          {c.name}
                        </Link>
                        <span className="text-slate-500"> · {c.note}</span>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </div>
            <p className="text-[10px] text-slate-500">
              Built from your poll book only (alts). Confirm on Spot / Bitget before acting.
            </p>
          </div>
        )}
      </section>

      {/* Daily bias · open→close per Manila day (~2 months) */}
      <section className="rounded-2xl border border-teal-200 bg-gradient-to-br from-teal-50/90 via-white to-cyan-50/40 p-4 shadow-sm space-y-4">
        <div>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">Daily bias · bullish / bearish</h2>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                Each Manila day: first poll → last poll per coin. Day is{" "}
                <span className="font-semibold text-emerald-700">bullish</span> if ≥50% of coins finished
                up, else <span className="font-semibold text-rose-700">bearish</span>. Top 8 each way.
                Window ≈ last 2 months
                {dayMovers ? ` (${dayMovers.from} → ${dayMovers.to})` : ""}. BTC/ETH/XAUT excluded. Not a
                buy signal.
              </p>
              {dayMovers?.cachedAtManila && (
                <p className="mt-1 text-[10px] font-semibold text-teal-800">
                  Cached: {dayMovers.cachedAtManila} Manila
                </p>
              )}
              <p className="mt-1 text-[10px] font-medium text-slate-600">
                ⏱ {pollHint.line}
              </p>
            </div>
            <button
              type="button"
              disabled={dayLoading}
              onClick={() => {
                refreshCalendar();
                setDayForce((n) => n + 1);
              }}
              className="shrink-0 rounded-md border border-teal-300 bg-white px-2.5 py-1 text-[11px] font-bold text-teal-900 hover:bg-teal-50 disabled:opacity-50"
            >
              {dayLoading ? "…" : "↻ Refresh day data"}
            </button>
          </div>
        </div>

        {dayLoading && (
          <p className="text-xs font-medium text-teal-700">Loading daily paths…</p>
        )}
        {dayError && <AlertBanner variant="error" message={dayError} />}

        {dayMovers && !dayLoading && (
          <>
            <div className="rounded-xl border border-teal-100 bg-white/90 p-3 shadow-sm space-y-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-sm font-extrabold text-slate-900">Window summary</span>
                <span className="text-[11px] font-semibold text-slate-500">
                  Book avg |day move| {(dayMovers.bookAvgAbsPct ?? 0).toFixed(2)}% · coin-days up{" "}
                  {(dayMovers.bookUpSharePct ?? 0).toFixed(0)}%
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="rounded-lg border border-emerald-100 bg-emerald-50/60 p-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">
                    Lean bullish (more green days)
                  </div>
                  <ul className="mt-2 space-y-1">
                    {(dayMovers.leanBullish || []).length === 0 ? (
                      <li className="text-[11px] text-slate-500">No clear lean</li>
                    ) : (
                      (dayMovers.leanBullish || []).map((c) => (
                        <li key={`db-${c.symbol}`} className="flex justify-between gap-2 text-[11px]">
                          <Link
                            href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                            className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                          >
                            {c.name}
                          </Link>
                          <span className="shrink-0 tabular-nums font-bold text-emerald-700">
                            {(c.upSharePct ?? 0).toFixed(0)}% up · avg{" "}
                            {(c.avgSignedPct ?? 0) >= 0 ? "+" : ""}
                            {(c.avgSignedPct ?? 0).toFixed(2)}%
                          </span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
                <div className="rounded-lg border border-rose-100 bg-rose-50/60 p-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-rose-800">
                    Lean bearish (more red days)
                  </div>
                  <ul className="mt-2 space-y-1">
                    {(dayMovers.leanBearish || []).length === 0 ? (
                      <li className="text-[11px] text-slate-500">No clear lean</li>
                    ) : (
                      (dayMovers.leanBearish || []).map((c) => (
                        <li key={`dr-${c.symbol}`} className="flex justify-between gap-2 text-[11px]">
                          <Link
                            href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                            className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                          >
                            {c.name}
                          </Link>
                          <span className="shrink-0 tabular-nums font-bold text-rose-700">
                            {(c.upSharePct ?? 0).toFixed(0)}% up · avg {(c.avgSignedPct ?? 0).toFixed(2)}%
                          </span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
                <div className="rounded-lg border border-amber-100 bg-amber-50/60 p-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-amber-900">
                    Highest daily swing
                  </div>
                  <p className="mt-0.5 text-[10px] text-amber-900/70">Largest avg |open→close| %</p>
                  <ul className="mt-2 space-y-1">
                    {(dayMovers.highestSwing || []).length === 0 ? (
                      <li className="text-[11px] text-slate-500">No data</li>
                    ) : (
                      (dayMovers.highestSwing || []).map((c) => (
                        <li key={`ds-${c.symbol}`} className="flex justify-between gap-2 text-[11px]">
                          <Link
                            href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                            className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                          >
                            {c.name}
                          </Link>
                          <span className="shrink-0 tabular-nums font-bold text-amber-800">
                            |{(c.avgAbsPct ?? 0).toFixed(2)}|% · n={c.samples ?? 0}
                          </span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              </div>
            </div>

            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              By date · bias + top 8
            </div>
            <div className="space-y-3 max-h-[28rem] overflow-y-auto pr-1">
              {(dayMovers.days || []).length === 0 ? (
                <p className="text-xs text-slate-500">No daily paths in this window yet.</p>
              ) : (
                (dayMovers.days || []).map((day) => {
                  const bull = day.bias === "bullish";
                  return (
                    <div
                      key={day.date}
                      className={`rounded-xl border-2 p-3 shadow-sm ${
                        bull
                          ? "border-emerald-300 bg-emerald-50/40"
                          : "border-rose-300 bg-rose-50/40"
                      }`}
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-slate-900">
                            {new Date(day.date + "T12:00:00").toLocaleDateString(undefined, {
                              weekday: "short",
                              month: "short",
                              day: "numeric",
                              year: "numeric",
                            })}
                          </div>
                          <div
                            className={`text-[11px] font-black uppercase tracking-wide ${
                              bull ? "text-emerald-800" : "text-rose-800"
                            }`}
                          >
                            {bull ? "Bullish day" : "Bearish day"} · {day.upSharePct.toFixed(0)}% of
                            coins up · avg {(day.avgSignedPct ?? 0) >= 0 ? "+" : ""}
                            {(day.avgSignedPct ?? 0).toFixed(2)}%
                          </div>
                        </div>
                        <div className="text-[10px] font-semibold text-slate-500">
                          n={day.sampleCount} coins
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                            Top 8 bullish
                          </div>
                          <ul className="space-y-0.5">
                            {day.topBullish.map((m) => (
                              <li
                                key={`b-${day.date}-${m.symbol}`}
                                className="flex items-center justify-between gap-2 text-[11px]"
                              >
                                <Link
                                  href={`/chart?symbol=${encodeURIComponent(m.symbol)}`}
                                  className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                                >
                                  {m.name}{" "}
                                  <span className="font-mono text-[10px] text-slate-500">
                                    {m.symbol}
                                  </span>
                                </Link>
                                <span className="shrink-0 tabular-nums font-bold text-emerald-700">
                                  +{m.pct.toFixed(2)}%
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                        <div>
                          <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-rose-700">
                            Top 8 bearish
                          </div>
                          <ul className="space-y-0.5">
                            {day.topBearish.map((m) => (
                              <li
                                key={`e-${day.date}-${m.symbol}`}
                                className="flex items-center justify-between gap-2 text-[11px]"
                              >
                                <Link
                                  href={`/chart?symbol=${encodeURIComponent(m.symbol)}`}
                                  className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                                >
                                  {m.name}{" "}
                                  <span className="font-mono text-[10px] text-slate-500">
                                    {m.symbol}
                                  </span>
                                </Link>
                                <span className="shrink-0 tabular-nums font-bold text-rose-700">
                                  {m.pct.toFixed(2)}%
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </section>

      {/* 3h poll slot → summary + top 10 up / down per day (~2 months) */}
      <section className="rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50/90 via-white to-violet-50/40 p-4 shadow-sm space-y-4">
        <div>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">3h poll · book movers</h2>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                Window ≈ last 2 months
                {slotMovers ? ` (${slotMovers.from} → ${slotMovers.to})` : ""}. Summary loads
                automatically across <span className="font-semibold">all 3h slots</span> (lean{" "}
                <span className="font-semibold text-emerald-700">up</span> /{" "}
                <span className="font-semibold text-rose-700">down</span> / highest swing). Optional:
                tap a Manila time for per-day top 10 at that hour. BTC/ETH/XAUT excluded. Not a buy
                signal.
              </p>
              {slotMovers?.cachedAtManila && (
                <p className="mt-1 text-[10px] font-semibold text-indigo-800">
                  Cached: {slotMovers.cachedAtManila} Manila
                </p>
              )}
              <p className="mt-1 text-[10px] font-medium text-slate-600">
                ⏱ {pollHint.line}
              </p>
            </div>
            <button
              type="button"
              disabled={slotLoading}
              onClick={() => {
                refreshCalendar();
                setSlotForce((n) => n + 1);
              }}
              className="shrink-0 rounded-md border border-indigo-300 bg-white px-2.5 py-1 text-[11px] font-bold text-indigo-900 hover:bg-indigo-50 disabled:opacity-50"
            >
              {slotLoading ? "…" : "↻ Refresh 3h data"}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Manila poll slot">
          {POLL_SLOT_HOURS.map((h) => {
            const active = slotHour === String(h);
            return (
              <button
                key={h}
                type="button"
                onClick={() => setSlotHour(active ? "" : String(h))}
                className={`rounded-full px-3 py-1.5 text-xs font-bold tabular-nums transition shadow-sm border ${
                  active
                    ? "border-indigo-600 bg-indigo-600 text-white ring-2 ring-indigo-300 ring-offset-1"
                    : "border-slate-200 bg-white text-slate-700 hover:border-indigo-300 hover:bg-indigo-50"
                }`}
              >
                {SLOT_PILL_LABELS[h]}
              </button>
            );
          })}
        </div>

        {slotLoading && (
          <p className="text-xs font-medium text-indigo-700">Loading ~2 months of polls…</p>
        )}
        {slotError && <AlertBanner variant="error" message={slotError} />}

        {slotMovers && !slotLoading && (
          <>
            {/* Window summary */}
            <div className="rounded-xl border border-indigo-100 bg-white/90 p-3 shadow-sm space-y-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-sm font-extrabold text-slate-900">{slotMovers.label}</span>
                <span className="text-[11px] font-semibold text-slate-500">
                  Book avg |move| {(slotMovers.bookAvgAbsPct ?? 0).toFixed(2)}% · prints up{" "}
                  {(slotMovers.bookUpSharePct ?? 0).toFixed(0)}%
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="rounded-lg border border-emerald-100 bg-emerald-50/60 p-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-emerald-800">
                    Lean up into this time
                  </div>
                  <p className="mt-0.5 text-[10px] text-emerald-900/70">More often green into slot</p>
                  <ul className="mt-2 space-y-1">
                    {(slotMovers.leanUp || []).length === 0 ? (
                      <li className="text-[11px] text-slate-500">No clear lean-up names</li>
                    ) : (
                      (slotMovers.leanUp || []).map((c) => (
                        <li key={`lu-${c.symbol}`} className="flex justify-between gap-2 text-[11px]">
                          <Link
                            href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                            className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                          >
                            {c.name}
                          </Link>
                          <span className="shrink-0 tabular-nums font-bold text-emerald-700">
                            {(c.upSharePct ?? 0).toFixed(0)}% up · avg{" "}
                            {(c.avgSignedPct ?? 0) >= 0 ? "+" : ""}
                            {(c.avgSignedPct ?? 0).toFixed(2)}%
                          </span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
                <div className="rounded-lg border border-rose-100 bg-rose-50/60 p-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-rose-800">
                    Lean down into this time
                  </div>
                  <p className="mt-0.5 text-[10px] text-rose-900/70">More often red into slot</p>
                  <ul className="mt-2 space-y-1">
                    {(slotMovers.leanDown || []).length === 0 ? (
                      <li className="text-[11px] text-slate-500">No clear lean-down names</li>
                    ) : (
                      (slotMovers.leanDown || []).map((c) => (
                        <li key={`ld-${c.symbol}`} className="flex justify-between gap-2 text-[11px]">
                          <Link
                            href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                            className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                          >
                            {c.name}
                          </Link>
                          <span className="shrink-0 tabular-nums font-bold text-rose-700">
                            {(c.upSharePct ?? 0).toFixed(0)}% up · avg {(c.avgSignedPct ?? 0).toFixed(2)}%
                          </span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
                <div className="rounded-lg border border-amber-100 bg-amber-50/60 p-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-amber-900">
                    Highest swing at this time
                  </div>
                  <p className="mt-0.5 text-[10px] text-amber-900/70">Largest avg |%| move into slot</p>
                  <ul className="mt-2 space-y-1">
                    {(slotMovers.highestSwing || []).length === 0 ? (
                      <li className="text-[11px] text-slate-500">No swing data</li>
                    ) : (
                      (slotMovers.highestSwing || []).map((c) => (
                        <li key={`hs-${c.symbol}`} className="flex justify-between gap-2 text-[11px]">
                          <Link
                            href={`/chart?symbol=${encodeURIComponent(c.symbol)}`}
                            className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                          >
                            {c.name}
                          </Link>
                          <span className="shrink-0 tabular-nums font-bold text-amber-800">
                            |{(c.avgAbsPct ?? 0).toFixed(2)}|% · n={c.samples ?? 0}
                          </span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              </div>
            </div>

                        {!slotHour && (
              <p className="text-[11px] text-slate-600 rounded-lg border border-dashed border-indigo-200 bg-white/70 px-3 py-2">
                Overview above is <span className="font-bold">all 3h slots</span> over ~2 months.
                Tap a time pill for <span className="font-bold">per-day top 10</span> at that hour.
              </p>
            )}
            {slotHour ? (
              <>
<div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
              By day · top 10 up / down
            </div>
            <div className="space-y-3 max-h-[28rem] overflow-y-auto pr-1">
              {(slotMovers.days || []).length === 0 ? (
                <p className="text-xs text-slate-500">
                  No slot-to-slot moves for {slotMovers.label} in this window yet.
                </p>
              ) : (
                (slotMovers.days || []).map((day) => (
                  <div
                    key={day.date}
                    className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-bold text-slate-900">
                        {new Date(day.date + "T12:00:00").toLocaleDateString(undefined, {
                          weekday: "short",
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}
                      </div>
                      <div className="text-[10px] font-semibold text-slate-500">
                        {slotMovers.label} · n={day.sampleCount} coins
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                          Top 10 up
                        </div>
                        <ul className="space-y-0.5">
                          {day.topUp.map((m) => (
                            <li
                              key={`up-${day.date}-${m.symbol}`}
                              className="flex items-center justify-between gap-2 text-[11px]"
                            >
                              <Link
                                href={`/chart?symbol=${encodeURIComponent(m.symbol)}`}
                                className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                              >
                                {m.name}{" "}
                                <span className="font-mono text-[10px] text-slate-500">{m.symbol}</span>
                              </Link>
                              <span className="shrink-0 tabular-nums font-bold text-emerald-700">
                                +{m.pct.toFixed(2)}%
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-rose-700">
                          Top 10 down
                        </div>
                        <ul className="space-y-0.5">
                          {day.topDown.map((m) => (
                            <li
                              key={`dn-${day.date}-${m.symbol}`}
                              className="flex items-center justify-between gap-2 text-[11px]"
                            >
                              <Link
                                href={`/chart?symbol=${encodeURIComponent(m.symbol)}`}
                                className="truncate font-semibold text-slate-800 hover:text-indigo-600"
                              >
                                {m.name}{" "}
                                <span className="font-mono text-[10px] text-slate-500">{m.symbol}</span>
                              </Link>
                              <span className="shrink-0 tabular-nums font-bold text-rose-700">
                                {m.pct.toFixed(2)}%
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
              </>
            ) : null}
          </>
        )}
      </section>

      {/* Controls */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 flex-1 min-w-0">
          <div className="min-w-0">
            <Dropdown
              label="Coin"
              placeholder="Choose a coin"
              value={selectedSymbol}
              onChange={setSelectedSymbol}
              options={coinDropdownOptions}
            />
          </div>
          <div className="min-w-0">
            <Dropdown
              label="Sort rank"
              placeholder="Sort order"
              value={marketSortBy}
              onChange={setMarketSortBy}
              options={[
                { label: "🔥 Highest swing", value: "volatility-desc" },
                { label: "❄️ Lowest swing", value: "volatility-asc" },
                { label: "🔤 Name A–Z", value: "name" },
              ]}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-2 py-1.5 sm:justify-center">
          <button
            type="button"
            onClick={goToPreviousMonth}
            className="rounded-lg px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-white"
          >
            ← Prev
          </button>
          <span className="min-w-[7.5rem] text-center text-xs font-bold text-slate-900">{monthLabel}</span>
          <button
            type="button"
            onClick={goToNextMonth}
            className="rounded-lg px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-white"
          >
            Next →
          </button>
        </div>
      </div>

      {!loading && coinOptions.length === 0 && (
        <AlertBanner variant="info" message="No coins monitored yet — add one from Manage Coins." />
      )}
      {error && <AlertBanner variant="error" message={`Failed to load data: ${error}`} />}
      {loading && <AlertBanner variant="info" message="Loading record data…" />}

      {/* Single-coin stats */}
      {!loading && !error && selectedSymbol && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              {currentSortedCoin && (
                <span className="rounded-full bg-violet-100 px-2.5 py-0.5 text-[11px] font-bold text-violet-800">
                  #{currentSortedCoin.rank}{" "}
                  {marketSortBy === "volatility-desc"
                    ? "highest swing"
                    : marketSortBy === "volatility-asc"
                    ? "lowest swing"
                    : "A–Z"}
                </span>
              )}
              <h2 className="text-lg font-bold text-slate-900 truncate">
                {currentSortedCoin?.coin.name || selectedSymbol}
                <span className="ml-1.5 text-sm font-semibold text-slate-400">{selectedSymbol}</span>
              </h2>
            </div>
            {currentSortedCoin?.coin.currentPrice != null && (
              <div className="text-right">
                <div className="text-[10px] font-bold uppercase text-slate-400">Now</div>
                <div className="text-xl font-bold tabular-nums text-slate-900">
                  {formatPhp(currentSortedCoin.coin.currentPrice)}
                </div>
              </div>
            )}
          </div>

          {recordsWithData.length > 0 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="rounded-xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-3.5">
                <div className="text-[10px] font-bold uppercase text-emerald-700">🏆 Month high</div>
                <div className="mt-1 text-lg font-bold tabular-nums text-emerald-800">
                  {formatPhp(monthHighest as number)}
                </div>
                {highestRecord && (
                  <div className="text-[11px] text-slate-500">{formatDateShort(highestRecord.date)}</div>
                )}
              </div>
              <div className="rounded-xl border border-rose-200 bg-gradient-to-br from-rose-50 to-white p-3.5">
                <div className="text-[10px] font-bold uppercase text-rose-700">📉 Month low</div>
                <div className="mt-1 text-lg font-bold tabular-nums text-rose-800">
                  {formatPhp(monthLowest as number)}
                </div>
                {lowestRecord && (
                  <div className="text-[11px] text-slate-500">{formatDateShort(lowestRecord.date)}</div>
                )}
              </div>
              <div className="rounded-xl border border-sky-200 bg-gradient-to-br from-sky-50 to-white p-3.5">
                <div className="text-[10px] font-bold uppercase text-sky-700">📊 Monthly swing</div>
                <div className="mt-1 text-lg font-bold tabular-nums text-sky-800">
                  {volatilitySpread.toFixed(1)}%
                </div>
                <div className="text-[11px] text-slate-500">High → low spread</div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Overview banner */}
      {!loading && !error && !selectedSymbol && (
        <div className="rounded-2xl border border-violet-100 bg-violet-50/80 p-4 text-xs text-violet-950">
          <h4 className="font-bold text-sm text-violet-900">🌐 Market overview · {monthLabel}</h4>
          <p className="mt-1 text-violet-800/90">
            Ranked by monthly high–low swing. Tap a card for daily highs/lows. High swing (&gt;25–30%) → dip-ladder
            candidates; tight swing (&lt;15%) → range / breakout watch.
          </p>
        </div>
      )}

      {/* Daily grid */}
      {!loading && !error && selectedSymbol && recordsWithData.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {dailyTiles.map(({ record, mid, swing, delta, isToday, barLeft, barWidth, nowPos, polls, hasPolls }) => {
            const formattedDate = new Date(record.date).toLocaleDateString(undefined, {
              weekday: "short",
              month: "short",
              day: "numeric",
            });
            const isMonthHigh = record.high === monthHighest;
            const isMonthLow = record.low === monthLowest;
            const up = delta != null && delta > 0.005;
            const down = delta != null && delta < -0.005;

            return (
              <div
                key={record.date}
                className={`relative rounded-xl border bg-white p-3.5 shadow-sm transition ${
                  isToday
                    ? "border-emerald-400 bg-gradient-to-b from-emerald-50/60 to-white ring-2 ring-emerald-200"
                    : isMonthHigh || isMonthLow
                      ? "border-slate-400 shadow-md ring-1 ring-slate-200"
                      : "border-slate-200 hover:border-slate-300"
                }`}
              >
                <div className="mb-2.5 flex items-center justify-between border-b border-slate-100 pb-2">
                  <span className="text-xs font-bold text-slate-900">{formattedDate}</span>
                  {isToday ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white">
                      <span className="relative flex h-1.5 w-1.5">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-75" />
                        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-white" />
                      </span>
                      Today
                    </span>
                  ) : (
                    <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-500">
                      {selectedSymbol}
                    </span>
                  )}
                </div>

                <div className="space-y-1.5 text-sm">
                  <div
                    className={`flex items-baseline justify-between rounded-lg px-2 py-1.5 ${
                      isMonthHigh ? "border border-emerald-200 bg-emerald-50" : "bg-slate-50"
                    }`}
                  >
                    <span className={`text-[10px] font-bold uppercase ${isMonthHigh ? "text-emerald-800" : "text-slate-400"}`}>
                      {isMonthHigh ? "🏆 " : ""}High
                    </span>
                    <span className={`font-mono text-sm font-bold tabular-nums ${isMonthHigh ? "text-emerald-700" : "text-emerald-600"}`}>
                      {formatPhp(record.high)}
                    </span>
                  </div>
                  <div
                    className={`flex items-baseline justify-between rounded-lg px-2 py-1.5 ${
                      isMonthLow ? "border border-rose-200 bg-rose-50" : "bg-slate-50"
                    }`}
                  >
                    <span className={`text-[10px] font-bold uppercase ${isMonthLow ? "text-rose-800" : "text-slate-400"}`}>
                      {isMonthLow ? "📉 " : ""}Low
                    </span>
                    <span className={`font-mono text-sm font-bold tabular-nums ${isMonthLow ? "text-rose-700" : "text-rose-600"}`}>
                      {formatPhp(record.low)}
                    </span>
                  </div>
                </div>

                {/* 3h poll prints for the day */}
                {hasPolls && (
                  <div className="mt-2.5">
                    <div className="mb-1 flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-slate-400">
                      <span>Polls</span>
                      <span className="font-medium normal-case tracking-normal">Manila</span>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {polls.map((p) => {
                        const pUp = p.delta != null && p.delta > 0.005;
                        const pDown = p.delta != null && p.delta < -0.005;
                        return (
                          <div
                            key={p.hour}
                            title={`${p.label} Manila`}
                            style={{ containerType: "inline-size" }}
                            className={`min-w-0 rounded-md px-0.5 py-1 text-center ${
                              p.isCurrent
                                ? "border border-emerald-400 bg-emerald-50 ring-1 ring-emerald-200"
                                : p.price != null
                                  ? "border border-slate-200 bg-white"
                                  : "border border-dashed border-slate-200 bg-slate-50/60"
                            }`}
                          >
                            <div
                              className={`text-[9px] font-semibold tabular-nums ${
                                p.isCurrent ? "text-emerald-700" : "text-slate-400"
                              }`}
                            >
                              {p.label}
                            </div>
                            <div
                              style={{ fontSize: pollPriceFont }}
                              className={`w-full whitespace-nowrap font-mono font-bold tabular-nums leading-tight ${
                                p.isCurrent
                                  ? "text-emerald-800"
                                  : p.price != null
                                    ? "text-slate-700"
                                    : "text-slate-300"
                              }`}
                            >
                              {p.price != null ? formatPhp(p.price) : "—"}
                            </div>
                            <div
                              className={`h-3 whitespace-nowrap text-[8px] font-semibold tabular-nums sm:text-[9px] ${
                                pUp ? "text-emerald-600" : pDown ? "text-red-500" : "text-slate-400"
                              }`}
                            >
                              {p.delta != null
                                ? `${pUp ? "▲" : pDown ? "▼" : "•"} ${Math.abs(p.delta).toFixed(1)}%`
                                : ""}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Swing + midpoint with day-over-day change */}
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  <div className="rounded-lg border border-sky-100 bg-sky-50/70 px-2 py-1.5 text-center">
                    <div className="text-[9px] font-bold uppercase tracking-wide text-sky-700">Swing</div>
                    <div className="font-mono text-xs font-bold tabular-nums text-sky-800">
                      {swing.toFixed(1)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50 px-2 py-1.5 text-center">
                    <div className="text-[9px] font-bold uppercase tracking-wide text-slate-400">Mid</div>
                    <div className="font-mono text-xs font-bold tabular-nums text-slate-700">
                      {formatPhp(mid)}
                    </div>
                    <div
                      className={`h-3 text-[10px] font-semibold tabular-nums ${
                        up ? "text-emerald-600" : down ? "text-red-500" : "text-slate-400"
                      }`}
                    >
                      {delta != null
                        ? `${up ? "▲" : down ? "▼" : "•"} ${Math.abs(delta).toFixed(2)}%`
                        : ""}
                    </div>
                  </div>
                </div>

                {/* Where this day's range sits inside the month's range */}
                <div className="mt-2.5">
                  <div className="relative h-1.5 rounded-full bg-slate-100">
                    <div
                      className={`absolute top-0 h-1.5 rounded-full ${
                        isToday ? "bg-emerald-400" : "bg-slate-300"
                      }`}
                      style={{ left: `${barLeft}%`, width: `${Math.min(barWidth, 100 - barLeft)}%` }}
                    />
                    {nowPos != null && (
                      <div
                        className="absolute -top-1 h-3.5 w-1 -translate-x-1/2 rounded-full bg-emerald-600 ring-2 ring-white"
                        style={{ left: `${nowPos}%` }}
                        title={`Now ${formatPhp(nowPrice as number)}`}
                      />
                    )}
                  </div>
                  <div className="mt-1 flex justify-between text-[9px] font-medium text-slate-400">
                    <span>Month low</span>
                    <span>Month high</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* All-coins grid */}
      {!loading && !error && !selectedSymbol && sortedCoinCards.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {sortedCoinCards.map(({ coin, coinDays, coinHigh, coinLow, highRec, lowRec, spread, rank }) => (
            <button
              key={coin.symbol}
              type="button"
              onClick={() => setSelectedSymbol(coin.symbol)}
              className="flex flex-col rounded-xl border border-slate-200 bg-white p-3.5 text-left shadow-sm transition hover:border-violet-400 hover:shadow-md"
            >
              <div className="mb-2.5 flex items-start justify-between gap-2 border-b border-slate-100 pb-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 rounded-md bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-800">
                    #{rank}
                  </span>
                  <span className="truncate text-sm font-bold text-slate-900">{coin.name}</span>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[10px] font-bold text-slate-400">{coin.symbol}</div>
                  {coin.currentPrice != null && (
                    <div className="text-[11px] font-bold tabular-nums text-slate-700">
                      {formatPhp(coin.currentPrice)}
                    </div>
                  )}
                </div>
              </div>

              {coinDays.length === 0 ? (
                <div className="py-5 text-center text-[11px] italic text-slate-400">No data · {monthLabel}</div>
              ) : (
                <div className="space-y-1.5 text-sm">
                  <div className="flex items-center justify-between rounded-lg border border-emerald-100 bg-emerald-50/80 px-2 py-1.5">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-emerald-800">🏆 High</div>
                      {highRec && (
                        <div className="text-[10px] text-slate-500">{formatDateShort(highRec.date)}</div>
                      )}
                    </div>
                    <span className="font-mono text-xs font-bold text-emerald-700">
                      {coinHigh != null ? formatPhp(coinHigh) : "—"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-rose-100 bg-rose-50/80 px-2 py-1.5">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-rose-800">📉 Low</div>
                      {lowRec && (
                        <div className="text-[10px] text-slate-500">{formatDateShort(lowRec.date)}</div>
                      )}
                    </div>
                    <span className="font-mono text-xs font-bold text-rose-700">
                      {coinLow != null ? formatPhp(coinLow) : "—"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-sky-100 bg-sky-50/80 px-2 py-1.5">
                    <div className="text-[10px] font-bold uppercase text-sky-800">📊 Swing</div>
                    <span className="font-mono text-xs font-bold text-sky-700">{spread.toFixed(1)}%</span>
                  </div>
                </div>
              )}
            </button>
          ))}
        </div>
      )}

      {!loading && !error && selectedSymbol && recordsWithData.length === 0 && (
        <div className="rounded-2xl border border-dashed border-slate-200 py-10 text-center text-sm text-slate-500">
          No records for {selectedSymbol} in {monthLabel}.
        </div>
      )}
    </div>
  );
}
