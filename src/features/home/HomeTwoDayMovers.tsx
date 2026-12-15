import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { formatPhp } from "@/lib/format";
import { calculateSMASeries } from "@/features/chart/Technicals";
import { readChartCache, writeChartCache } from "./homeChartCache";


type Mover = {
  symbol: string;
  name?: string;
  totalAbsPct: number;
  netPct: number;
  samples?: number;
};

export type PollPoint = {
  day: string;
  hour: number;
  label: string;
  price: number;
  isDayStart: boolean;
};

const SLOT_HOURS = [2, 5, 8, 11, 14, 17, 20, 23] as const;

async function fetchTopMovers2d(): Promise<Mover[]> {
  const res = await fetch(`/api/swing-timing?days=14&_=${Date.now()}`);
  if (!res.ok) throw new Error("Failed to load movers");
  const data = await res.json();
  const list = Array.isArray(data.topMovers2d) ? data.topMovers2d : [];
  return list.slice(0, 10).map((m: any) => ({
    symbol: String(m.symbol),
    name: m.name ? String(m.name) : undefined,
    totalAbsPct: Number(m.totalAbsPct) || 0,
    netPct: Number(m.netPct) || 0,
    samples: m.samples != null ? Number(m.samples) : undefined,
  }));
}

export async function fetchPollSeries(
  symbol: string,
  force = false,
  hours = 48
): Promise<PollPoint[]> {
  const h = Math.max(8, Math.min(336, Math.round(hours)));
  const cacheKey = `3h:${symbol.toUpperCase()}:h${h}`;
  if (!force) {
    const cached = readChartCache<PollPoint[]>(cacheKey);
    if (cached && cached.length > 0) return cached;
  }
  const res = await fetch(
    `/api/coins?type=chart&symbol=${encodeURIComponent(symbol)}&granularity=3h&hours=${h}`
  );
  if (!res.ok) return [];
  const json = await res.json();
  const pointsRaw = Array.isArray(json.points) ? json.points : [];
  const maxPts = Math.ceil(h / 3) + 4;
  const out: PollPoint[] = [];
  for (const pt of pointsRaw.slice(-maxPts)) {
    const raw = pt.period || pt.label;
    const tms = new Date(raw).getTime();
    if (!Number.isFinite(tms)) continue;
    const manila = new Date(tms + 8 * 3600000);
    const day = manila.toISOString().slice(0, 10);
    const hour = manila.getUTCHours();
    let slot = 2;
    let best = 99;
    for (const h of SLOT_HOURS) {
      const d = Math.min(Math.abs(hour - h), 24 - Math.abs(hour - h));
      if (d < best) {
        best = d;
        slot = h;
      }
    }
    const px =
      typeof pt.close === "number" ? pt.close : typeof pt.high === "number" ? pt.high : null;
    if (px == null || !Number.isFinite(px)) continue;
    out.push({
      day,
      hour: slot,
      label: `${slot}:05`,
      price: px,
      isDayStart: slot === 2,
    });
  }
  if (out.length > 0) writeChartCache(cacheKey, out);
  return out;
}

export type DailyPt = { period: string; high: number; low: number; close?: number };

export async function fetchDailyForSma(symbol: string, force = false): Promise<DailyPt[]> {
  const cacheKey = `daily:${symbol.toUpperCase()}`;
  if (!force) {
    const cached = readChartCache<DailyPt[]>(cacheKey);
    if (cached && cached.length > 0) return cached;
  }
  const res = await fetch(
    `/api/coins?type=chart&symbol=${encodeURIComponent(symbol)}&years=0.28&granularity=daily`,
    {}
  );
  if (!res.ok) return [];
  const data = await res.json();
  const pts = (data.points || []) as DailyPt[];
  if (pts.length > 0) writeChartCache(cacheKey, pts);
  return pts;
}

export function MoverLineChart({
  points,
  symbol,
  dailyPoints = [],
}: {
  points: PollPoint[];
  symbol: string;
  dailyPoints?: DailyPt[];
}) {

  const [hover, setHover] = useState<{
    x: number;
    y: number;
    label: string;
    price: number;
    kind?: "price" | "sma";
  } | null>(null);
  const [isMobileChart, setIsMobileChart] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const apply = () => setIsMobileChart(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  const prices = points.map((p) => p.price).filter((p) => Number.isFinite(p));
  if (prices.length < 2) {
    return <p className="text-xs text-gray-500">Not enough 3h prints for a line.</p>;
  }

  const dailySmaList: { dayKey: string; v: number }[] = [];
  if (dailyPoints.length >= 20) {
    const smaSeries = calculateSMASeries(dailyPoints as any, 20);
    for (let i = 0; i < dailyPoints.length; i++) {
      const v = smaSeries[i];
      if (v == null || !Number.isFinite(v)) continue;
      dailySmaList.push({ dayKey: String(dailyPoints[i].period).slice(0, 10), v });
    }
  }
  const pollDaySet = new Set(points.map((s) => s.day));
  let smaAnchors = dailySmaList.filter((s) => pollDaySet.has(s.dayKey));
  if (smaAnchors.length < 2 && dailySmaList.length > 0) {
    smaAnchors = dailySmaList.slice(-Math.max(2, pollDaySet.size));
  }

  const allY = [...prices, ...smaAnchors.map((s) => s.v)];
  const min = Math.min(...allY);
  const max = Math.max(...allY);
  const pad = (max - min) * (isMobileChart ? 0.14 : 0.08) || max * 0.01 || 1;
  const y0 = min - pad;
  const y1 = max + pad;
  const left = isMobileChart ? 82 : 68;
  const right = 8;
  const top = isMobileChart ? 16 : 10;
  const bottom = isMobileChart ? 26 : 16;
  const w = isMobileChart ? 420 : 960;
  const h = isMobileChart ? 380 : 260;
  const plotW = w - left - right;
  const plotH = h - top - bottom;
  const n = points.length;
  const yAt = (price: number) => top + plotH - ((price - y0) / (y1 - y0)) * plotH;
  const xAt = (i: number) => (n <= 1 ? left + plotW / 2 : left + (i / (n - 1)) * plotW);
  const pts = points.map((s, i) => {
    const x = xAt(i);
    return { x, y: yAt(s.price), s };
  });
  const path = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const strokeMain = isMobileChart ? 3.25 : 2;
  const strokeSma = isMobileChart ? 3 : 2;
  const fontAxis = isMobileChart ? 12 : 11;
  const fontSma = isMobileChart ? 13 : 10;


  const currentIdx = n - 1;
  const smaPts = smaAnchors.map((anchor, ai) => {
    let idx = points.findIndex((s) => s.day === anchor.dayKey && s.isDayStart);
    if (idx < 0) idx = points.findIndex((s) => s.day === anchor.dayKey);
    if (idx < 0) {
      const dayStarts = points.map((s, i) => (s.isDayStart ? i : -1)).filter((i) => i >= 0);
      if (dayStarts.length > 0) {
        const off = smaAnchors.length - 1 - ai;
        idx = dayStarts[Math.max(0, dayStarts.length - 1 - off)] ?? dayStarts[dayStarts.length - 1];
      } else idx = n - 1;
    }
    const isLatest = ai === smaAnchors.length - 1;
    const xStart = xAt(idx);
    const x = isLatest ? xAt(currentIdx) : xStart;
    return { x, xStart, y: yAt(anchor.v), v: anchor.v, dayKey: anchor.dayKey, isLatest };
  });
  const smaPathPts = smaPts.flatMap((p) =>
    p.isLatest && Math.abs(p.x - p.xStart) > 1
      ? [{ x: p.xStart, y: p.y }, { x: p.x, y: p.y }]
      : [{ x: p.x, y: p.y }]
  );
  const smaPath =
    smaPathPts.length >= 2
      ? smaPathPts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")
      : "";

  const ticks = [y1, (y0 + y1) / 2, y0];
  const fmt = (v: number) => {
    const abs = Math.abs(v);
    // Keep side labels short enough to fit the left gutter
    if (abs >= 10000) return v.toLocaleString("en-PH", { maximumFractionDigits: 0 });
    if (abs >= 1000) return v.toLocaleString("en-PH", { maximumFractionDigits: 1 });
    if (abs >= 100) return v.toLocaleString("en-PH", { maximumFractionDigits: 2 });
    if (abs >= 10) return v.toLocaleString("en-PH", { maximumFractionDigits: 3 });
    // e.g. 48.834 → 48.83 (still readable, less clip)
    return v.toLocaleString("en-PH", { maximumFractionDigits: 2, minimumFractionDigits: 0 });
  };
  const last = points[points.length - 1];

  return (
    <div className="relative -mx-1 flex w-[calc(100%+0.5rem)] flex-col rounded-lg border border-teal-100 bg-teal-50/20 sm:-mx-2 sm:w-[calc(100%+1rem)]">
      <div className="w-full p-1 pb-0 sm:p-2 sm:pb-0">
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="h-[min(92vw,520px)] w-full min-h-[380px] max-h-[65vh] sm:h-64 sm:min-h-0 sm:max-h-none md:h-72"
          role="img"
          aria-label={`${symbol} 3h path`}
          onMouseLeave={() => setHover(null)}
        >
          {ticks.map((tv, i) => {
            const y = yAt(tv);
            return (
              <g key={i}>
                <line x1={left} x2={w - right} y1={y} y2={y} stroke="#ccfbf1" strokeWidth={1} />
                <text
                  x={left - 6}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-teal-900"
                  style={{ fontSize: fontAxis, fontWeight: 800 }}
                >
                  {fmt(tv)}
                </text>
              </g>
            );
          })}
          {pts.map((p, i) =>
            p.s.isDayStart ? (
              <line
                key={`d-${i}`}
                x1={p.x}
                x2={p.x}
                y1={top}
                y2={h - bottom}
                stroke="#99f6e4"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
            ) : null
          )}
          <path d={path} fill="none" stroke="#0d9488" strokeWidth={strokeMain} />
          {smaPath ? <path d={smaPath} fill="none" stroke="#f59e0b" strokeWidth={strokeSma} /> : null}
          {smaPts.map((p, i) => (
            <g key={`sma-${p.dayKey}-${i}`}>
              <circle
                cx={p.x}
                cy={p.y}
                r={18}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() =>
                  setHover({ x: p.x, y: p.y, label: "", price: p.v, kind: "sma" })
                }
                onMouseMove={() =>
                  setHover({ x: p.x, y: p.y, label: "", price: p.v, kind: "sma" })
                }
                onClick={() =>
                  setHover({ x: p.x, y: p.y, label: "", price: p.v, kind: "sma" })
                }
              />
              <circle
                cx={p.x}
                cy={p.y}
                r={isMobileChart ? 7 : 4.5}
                fill="#f59e0b"
                stroke="#fff"
                strokeWidth={1.5}
                className="pointer-events-none"
              />
            </g>
          ))}

          {pts.map((p, i) => {
            const isLast = i === pts.length - 1;
            return (
              <g key={i}>
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={28}
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    setHover({
                      x: p.x,
                      y: p.y,
                      label: `${p.s.day.slice(5)} ${p.s.label}`,
                      price: p.s.price,
                    })
                  }
                  onClick={() =>
                    setHover({
                      x: p.x,
                      y: p.y,
                      label: `${p.s.day.slice(5)} ${p.s.label}`,
                      price: p.s.price,
                    })
                  }
                />
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={isLast ? 7 : p.s.isDayStart ? 4.5 : 3.5}
                  fill={isLast ? "#059669" : p.s.isDayStart ? "#0d9488" : "#115e59"}
                  className="pointer-events-none"
                />
              </g>
            );
          })}
          {hover && (
            <g pointerEvents="none">
              <line
                x1={hover.x}
                x2={hover.x}
                y1={top}
                y2={h - bottom}
                stroke="#5eead4"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              <rect
                x={Math.min(Math.max(hover.x - 70, left), w - right - 140)}
                y={Math.max(hover.y - 36, 4)}
                width={160}
                height={40}
                rx={6}
                fill="#134e4a"
                opacity={0.92}
              />
              <text
                x={Math.min(Math.max(hover.x - 70, left), w - right - 140) + 8}
                y={Math.max(hover.y - 36, 4) + 13}
                fill="#ccfbf1"
                style={{ fontSize: 13, fontWeight: 700 }}
              >
                {hover.label}
              </text>
              <text
                x={Math.min(Math.max(hover.x - 70, left), w - right - 140) + 8}
                y={Math.max(hover.y - 36, 4) + 25}
                fill="#fff"
                style={{ fontSize: 11, fontWeight: 700 }}
              >
                {formatPhp(hover.price)}
              </text>
            </g>
          )}
        </svg>
      </div>
      <div className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-teal-100 bg-white/70 px-2.5 py-2 text-[11px] sm:text-[10px] text-gray-500">
        <div className="flex flex-wrap items-center gap-x-3">
          <span className="font-semibold text-teal-800">● day start (2:05)</span>
          <span className="font-semibold text-emerald-700">● latest</span>
          <span className="tabular-nums text-gray-600">
            {points[0]?.day.slice(5)} → {last?.day.slice(5)} · {symbol}
          </span>
        </div>
        <span className="text-gray-400">Hover / tap for price</span>
      </div>
    </div>
  );
}


/** Horizontal snap carousel of 3h+SMA charts; parent syncs `selected` with pills. */
export function HomeCoinChartCarousel({
  items,
  selected,
  onSelect,
}: {
  items: { symbol: string; name: string; caption?: string }[];
  selected: string;
  onSelect: (symbol: string) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const scrollLock = useRef(false);
  /** Carousel only below Tailwind `sm` (640px). Desktop shows one chart — no snap / no scrollIntoView. */
  const [isMobile, setIsMobile] = useState(false);
  const [bundle, setBundle] = useState<
    Record<string, { series: PollPoint[]; daily: DailyPt[] }>
  >({});
  const [loadingSym, setLoadingSym] = useState<string | null>(null);

  const key = items.map((i) => i.symbol).join(",");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 639px)");
    const apply = () => setIsMobile(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (const it of items) {
        if (cancelled) return;
        const sym = it.symbol.toUpperCase();
        setLoadingSym(sym);
        try {
          const [series, daily] = await Promise.all([
            fetchPollSeries(sym),
            fetchDailyForSma(sym),
          ]);
          if (!cancelled) {
            setBundle((prev) =>
              prev[sym] ? prev : { ...prev, [sym]: { series, daily } }
            );
          }
        } catch {
          /* ignore one coin */
        }
      }
      if (!cancelled) setLoadingSym(null);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Mobile only: scroll active slide into view when pill clicked
  useEffect(() => {
    if (!isMobile) return;
    const root = scrollerRef.current;
    if (!root || !selected) return;
    const idx = items.findIndex((i) => i.symbol.toUpperCase() === selected.toUpperCase());
    if (idx < 0) return;
    const child = root.children[idx] as HTMLElement | undefined;
    if (!child) return;
    scrollLock.current = true;
    child.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    const t = window.setTimeout(() => {
      scrollLock.current = false;
    }, 400);
    return () => window.clearTimeout(t);
  }, [selected, key, items, isMobile]);

  const onScroll = () => {
    if (!isMobile || scrollLock.current) return;
    const root = scrollerRef.current;
    if (!root || items.length === 0) return;
    const mid = root.scrollLeft + root.clientWidth / 2;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < root.children.length; i++) {
      const el = root.children[i] as HTMLElement;
      const c = el.offsetLeft + el.offsetWidth / 2;
      const d = Math.abs(c - mid);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    const sym = items[best]?.symbol;
    if (sym && sym.toUpperCase() !== selected.toUpperCase()) onSelect(sym);
  };

  if (items.length === 0) return null;

  const renderSlide = (it: { symbol: string; name: string; caption?: string }) => {
    const sym = it.symbol.toUpperCase();
    const data = bundle[sym];
    const active = sym === selected.toUpperCase();
    return (
      <div
        key={sym}
        className={
          isMobile
            ? `snap-center shrink-0 w-full min-w-full rounded-lg border px-2 py-2 ${
                active ? "border-slate-300 bg-white shadow-sm" : "border-slate-100 bg-white/80"
              }`
            : "w-full rounded-lg border border-slate-200 bg-white px-2 py-2 shadow-sm"
        }
      >
        <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
          <span className="font-bold text-slate-900">{it.name}</span>
          <span className="font-mono text-[10px] text-slate-500">{sym}</span>
          {it.caption ? (
            <span className="text-[11px] font-semibold text-slate-600">{it.caption}</span>
          ) : null}
        </div>
        {!data ? (
          <p className="text-xs text-gray-500 py-6 text-center">
            {loadingSym === sym ? "Loading 3h path…" : "Loading…"}
          </p>
        ) : (
          <MoverLineChart
            points={data.series}
            symbol={sym}
            dailyPoints={data.daily}
          />
        )}
      </div>
    );
  };

  // Desktop / tablet: one chart for the selected pill — no horizontal snap (avoids page jump on load)
  if (!isMobile) {
    const sel =
      items.find((i) => i.symbol.toUpperCase() === selected.toUpperCase()) || items[0];
    return <div className="w-full">{sel ? renderSlide(sel) : null}</div>;
  }

  return (
    <div
      ref={scrollerRef}
      onScroll={onScroll}
      className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-1 -mx-1 px-1 scroll-smooth"
      style={{ WebkitOverflowScrolling: "touch" }}
    >
      {items.map((it) => renderSlide(it))}
    </div>
  );
}



function buildWhyMovingPrompt(movers: Mover[], series: PollPoint[], selected: string): string {
  const lines: string[] = [];
  lines.push(`ROLE`);
  lines.push(
    `You are a neutral crypto research assistant for a Philippines spot LONG-only PHP trader (no short, no leverage).`
  );
  lines.push(``);
  lines.push(`PURPOSE`);
  lines.push(
    `Explain **why the biggest movers of the last ~2 days** moved, using our 3h Manila poll path + **verified crypto-specific news only**. Ranking is total |%| path over ~48h — not the 14/30/60 hot-slot list.`
  );
  lines.push(``);
  lines.push(`RULES`);
  lines.push(`- Live search only. No training-memory headlines. Do not invent news.`);
  lines.push(`- Unverified → "none verified".`);
  lines.push(`- Spot only: never recommend shorting or leverage.`);
  lines.push(`- Neutral: do not force a bullish read.`);
  lines.push(``);
  lines.push(`TOP MOVERS (2d)`);
  for (let i = 0; i < movers.length; i++) {
    const m = movers[i];
    lines.push(
      `${i + 1}. ${m.symbol.replace(/PHP$/i, "")} (${m.symbol}) · net ${m.netPct >= 0 ? "+" : ""}${m.netPct.toFixed(1)}% · path |%| ~${m.totalAbsPct.toFixed(1)}%`
    );
  }
  lines.push(``);
  lines.push(`3H PATH (selected: ${selected || "—"})`);
  if (!series.length) {
    lines.push(`(no series loaded)`);
  } else {
    for (const pt of series) {
      lines.push(`- ${pt.day} ${pt.label} · ${pt.price}`);
    }
  }
  lines.push(``);
  lines.push(`ANSWER`);
  lines.push(`1. Per coin (or top 5): verified drivers or "none verified"`);
  lines.push(`2. Shared theme if any (market-wide vs coin-specific)`);
  lines.push(`3. Spot posture: WATCH / IGNORE / RISK (no buy signal from news alone)`);
  lines.push(`Recheck by: (Manila date)`);
  return lines.join("\n");
}

export default function HomeTwoDayMovers() {
  const [movers, setMovers] = useState<Mover[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>("");
  const [series, setSeries] = useState<PollPoint[]>([]);
  const [dailyPoints, setDailyPoints] = useState<DailyPt[]>([]);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [whyCopied, setWhyCopied] = useState(false);

  const copyWhyMoving = async () => {
    try {
      const text = buildWhyMovingPrompt(movers, series, selected);
      await navigator.clipboard.writeText(text);
      setWhyCopied(true);
      setTimeout(() => setWhyCopied(false), 2000);
    } catch {
      setError("Could not copy why-moving prompt");
    }
  };


  const loadMovers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchTopMovers2d();
      setMovers(list);
      setSelected((prev) => {
        if (prev && list.some((m) => m.symbol === prev)) return prev;
        return list[0]?.symbol || "";
      });
    } catch (e) {
      setError((e as Error).message || "Failed to load");
      setMovers([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMovers();
  }, [loadMovers]);

  useEffect(() => {
    if (!selected) {
      setSeries([]);
      setDailyPoints([]);
      return;
    }
    let cancelled = false;
    setSeriesLoading(true);
    void Promise.all([fetchPollSeries(selected), fetchDailyForSma(selected)])
      .then(([pts, daily]) => {
        if (!cancelled) {
          setSeries(pts);
          setDailyPoints(daily);
        }
      })
      .finally(() => {
        if (!cancelled) setSeriesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const selectedMover = useMemo(
    () => movers.find((m) => m.symbol === selected) || null,
    [movers, selected]
  );

  return (
    <section id="two-day-movers" className="scroll-mt-20 rounded-xl border-2 border-teal-200 bg-teal-50/40 p-4 shadow-sm">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-teal-950">2d · biggest movers</h2>
          <p className="mt-0.5 text-[11px] text-teal-900/80">
            Ranked by total |%| path over the last ~2 days (not the 14/30/60 hot-slot list). Pick a
            coin for its 3h line — for latest-news checks.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => void copyWhyMoving()}
            disabled={loading || movers.length === 0}
            className="rounded-md border border-teal-400 bg-teal-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-teal-700 disabled:opacity-50"
          >
            {whyCopied ? "✅ Copied" : "📋 Why moving (2d)"}
          </button>
        </div>
      </div>

      {error && <p className="mb-2 text-xs text-rose-700">{error}</p>}
      {loading ? (
        <p className="text-xs text-gray-500">Loading movers…</p>
      ) : movers.length === 0 ? (
        <p className="text-xs text-gray-500">No 2d movers yet.</p>
      ) : (
        <>
<div className="mb-3 flex flex-wrap gap-1.5">
            {movers.map((m, i) => {
              const active = m.symbol === selected;
              return (
                <button
                  key={m.symbol}
                  type="button"
                  onClick={() => setSelected(m.symbol)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                    active
                      ? "border-teal-600 bg-teal-600 text-white ring-2 ring-teal-300"
                      : "border-teal-200 bg-white text-teal-900 hover:bg-teal-50"
                  }`}
                  title={`total |path| ${m.totalAbsPct}% · net ${m.netPct}%`}
                >
                  <span className={active ? "text-teal-100" : "text-teal-500"}>#{i + 1}</span>
                  {m.symbol.replace(/PHP$/i, "")}
                  <span
                    className={
                      active
                        ? "text-white"
                        : m.netPct > 0
                          ? "text-emerald-600"
                          : m.netPct < 0
                            ? "text-rose-600"
                            : "text-gray-500"
                    }
                  >
                    {m.netPct >= 0 ? "+" : ""}
                    {m.netPct.toFixed(1)}%
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mb-2 flex flex-wrap items-center gap-2">
            {selectedMover && (
              <span className="text-[11px] text-gray-600">
                path |%| ~{selectedMover.totalAbsPct.toFixed(1)}%
              </span>
            )}
            {selected && (
              <Link
                href={`/chart?symbol=${encodeURIComponent(selected)}`}
                className="text-[11px] font-bold text-indigo-700 hover:underline"
              >
                Spot →
              </Link>
            )}
          </div>

          {seriesLoading ? (
            <p className="text-xs text-gray-500">Loading 3h series…</p>
          ) : (
            <MoverLineChart points={series} symbol={selected} dailyPoints={dailyPoints} />
          )}
        </>
      )}
    </section>
  );
}
