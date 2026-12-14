import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { formatPhp } from "@/lib/format";
import type {
  HomeMonitorSnapshot,
  MonitorHitBase,
  MonitorTag,
  NearSma20Hit,
  NearSupportHit,
  RsiOversoldHit,
  LongBiasHit,
  ShortBiasHit,
} from "@/lib/homeMonitorScan";
import { isOlderThanLastPoll, lastCompletedManilaPollSlot, nextManilaPollSlot } from "@/lib/pollWindowCache";
import { compareByTier, getCoinTier } from "@/lib/coinPriorityTiers";

type CoinPx = { symbol: string; name?: string; currentPrice?: number | null };

type MergedHit = MonitorHitBase & {
  tags: MonitorTag[];
  /** Extra bits for label chips */
  positionPct?: number;
  rsi?: number;
  distPct?: number;
  sma20?: number | null;
  /** Consecutive monitor runs this coin stayed on the board */
  stayCount?: number;
};

function pctChange(atScan: number, now: number | null | undefined): number | null {
  if (!(atScan > 0) || now == null || !(now > 0)) return null;
  return ((now - atScan) / atScan) * 100;
}

const TAG_META: Record<
  MonitorTag,
  { label: string; className: string }
> = {
  support: {
    label: "30d support",
    className: "border-violet-300 bg-violet-100 text-violet-900",
  },
  rsi: {
    label: "RSI oversold",
    className: "border-sky-300 bg-sky-100 text-sky-900",
  },
  sma20: {
    label: "Near 20 SMA",
    className: "border-amber-300 bg-amber-100 text-amber-950",
  },
  long: {
    label: "LONG",
    className: "border-emerald-400 bg-emerald-100 text-emerald-950",
  },
  bullish: {
    label: "Bullish",
    className: "border-teal-400 bg-teal-100 text-teal-950",
  },
  bearish: {
    label: "Bearish",
    className: "border-rose-400 bg-rose-100 text-rose-950",
  },
};

/** Merge top-8 lists → unique coins with multi-tag labels (max ~24). */
function mergeMonitorHits(snap: HomeMonitorSnapshot | null): MergedHit[] {
  if (!snap) return [];
  const map = new Map<string, MergedHit>();

  const upsert = (
    h: MonitorHitBase,
    tag: MonitorTag,
    extra?: Partial<MergedHit>
  ) => {
    const key = h.symbol.toUpperCase();
    const prev = map.get(key);
    const stay = Math.max(1, h.stayCount ?? 1);
    if (!prev) {
      map.set(key, {
        symbol: h.symbol,
        name: h.name,
        priceAtScan: h.priceAtScan,
        detail: h.detail,
        score: h.score,
        tags: [tag],
        stayCount: stay,
        ...extra,
      });
      return;
    }
    if (!prev.tags.includes(tag)) prev.tags.push(tag);
    // Prefer the stronger score; keep the richer detail lines joined
    if (h.score > prev.score) prev.score = h.score;
    if (h.detail && !prev.detail.includes(h.detail.slice(0, 24))) {
      prev.detail = `${prev.detail} · ${h.detail}`;
    }
    if (extra?.positionPct != null) prev.positionPct = extra.positionPct;
    if (extra?.rsi != null) prev.rsi = extra.rsi;
    if (extra?.distPct != null) prev.distPct = extra.distPct;
    if (extra?.sma20 != null) prev.sma20 = extra.sma20;
    // Never overwrite frozen first-scan price; bump stay to max across lists
    prev.stayCount = Math.max(prev.stayCount ?? 1, stay);
  };

  for (const h of snap.nearSupport || []) {
    upsert(h, "support", {
      positionPct: (h as NearSupportHit).positionPct,
    });
  }
  for (const h of snap.rsiOversold || []) {
    upsert(h, "rsi", {
      rsi: (h as RsiOversoldHit).rsi,
      sma20: (h as RsiOversoldHit).sma20,
    });
  }
  for (const h of snap.nearSma20 || []) {
    upsert(h, "sma20", {
      distPct: (h as NearSma20Hit).distPct,
      sma20: (h as NearSma20Hit).sma20,
    });
  }
  for (const h of snap.longBias || []) {
    upsert(h, "long", {});
  }
  // Explicit bullish = Spot LONG / STRONG LONG (same engine as chart)
  const bullishList = snap.bullishBias?.length ? snap.bullishBias : snap.longBias || [];
  for (const h of bullishList) {
    upsert(h, "bullish", {});
  }
  for (const h of snap.shortBias || []) {
    upsert(h, "bearish", {});
  }

  return [...map.values()].sort((a, b) => {
    // Multi-tag first, then score
    if (b.tags.length !== a.tags.length) return b.tags.length - a.tags.length;
    return b.score - a.score;
  });
}

function HitRow({
  hit,
  nowPrice,
}: {
  hit: MergedHit;
  nowPrice: number | null | undefined;
}) {
  const scan = hit.priceAtScan;
  const now = nowPrice != null && nowPrice > 0 ? nowPrice : null;
  const ch = pctChange(scan, now);
  const lo = Math.min(scan, now ?? scan) * 0.995;
  const hi = Math.max(scan, now ?? scan) * 1.005;
  const span = hi - lo || 1;
  const scanPct = Math.min(100, Math.max(0, ((scan - lo) / span) * 100));
  const nowPct =
    now != null ? Math.min(100, Math.max(0, ((now - lo) / span) * 100)) : scanPct;
  const up = ch != null && ch >= 0;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-bold text-slate-900 truncate">
            {hit.name}{" "}
            <span className="font-mono text-[10px] font-semibold text-slate-500">
              {hit.symbol}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {hit.tags.map((t) => (
              <span
                key={t}
                className={`rounded border px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide ${
                  TAG_META[t]?.className || "border-slate-200 bg-slate-50 text-slate-700"
                }`}
              >
                {TAG_META[t]?.label || t}
              </span>
            ))}
            {(hit.stayCount ?? 1) >= 2 && (
              <span
                className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide text-slate-700"
                title="Consecutive monitor runs this coin stayed on the board"
              >
                ×{hit.stayCount} runs
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-600 leading-snug">{hit.detail}</p>
        </div>
        <Link
          href={`/chart?symbol=${encodeURIComponent(hit.symbol)}`}
          className="shrink-0 rounded-md bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-indigo-700"
        >
          Spot →
        </Link>
      </div>

      <div className="relative mt-1 mb-1 h-10 select-none">
        <div className="absolute left-0 right-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-slate-100" />
        {now != null && Math.abs(nowPct - scanPct) > 0.5 && (
          <div
            className={`absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full ${
              up ? "bg-emerald-300" : "bg-rose-300"
            }`}
            style={{
              left: `${Math.min(scanPct, nowPct)}%`,
              width: `${Math.abs(nowPct - scanPct)}%`,
            }}
          />
        )}
        <div
          className="absolute top-1/2 z-10 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-slate-500 shadow"
          style={{ left: `${scanPct}%` }}
          title={`At scan ${formatPhp(scan)}`}
        />
        {now != null && (
          <div
            className={`absolute top-1/2 z-20 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow ${
              up ? "bg-emerald-600" : "bg-rose-600"
            }`}
            style={{ left: `${nowPct}%` }}
            title={`Now ${formatPhp(now)}`}
          />
        )}
        <div
          className="absolute -bottom-0.5 text-[9px] font-bold text-slate-500"
          style={{ left: `${scanPct}%`, transform: "translateX(-50%)" }}
        >
          scan
        </div>
        {now != null && (
          <div
            className={`absolute -top-0.5 text-[9px] font-extrabold ${
              up ? "text-emerald-700" : "text-rose-700"
            }`}
            style={{ left: `${nowPct}%`, transform: "translateX(-50%)" }}
          >
            now
          </div>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-end justify-between gap-2 border-t border-slate-100 pt-2">
        <div className="font-mono text-[11px] text-slate-600">
          <span className="font-semibold text-slate-500">
            {(hit.stayCount ?? 1) > 1 ? "First scan" : "Scan"}
          </span>{" "}
          {formatPhp(scan)}
          <span className="mx-1 text-slate-300">→</span>
          <span className="font-semibold text-slate-500">Now</span>{" "}
          <span className="font-bold text-slate-900">
            {now != null ? formatPhp(now) : "—"}
          </span>
        </div>
        {ch != null && (
          <div
            className={`rounded-md px-2 py-0.5 text-[12px] font-extrabold tabular-nums ${
              up ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"
            }`}
          >
            {up ? "▲" : "▼"} {ch >= 0 ? "+" : ""}
            {ch.toFixed(2)}%
          </div>
        )}
      </div>
    </div>
  );
}

/** Combined research prompt: one deduped coin list (board tags + watch/plan). */
function buildEntryMonitorPrompt(
  merged: MergedHit[],
  watchPlan: CoinPx[]
): string {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const lines: string[] = [];
  lines.push(
    `You are a neutral crypto research assistant (Philippines PHP spot context — research only).`
  );
  lines.push(`Analysis date (Manila): **${today}**.`);
  lines.push(``);
  lines.push(`## Task`);
  lines.push(
    `Gather **verified news, events, unlocks, listings/delistings, upgrades, and security items** for the coins below.`
  );
  lines.push(
    `Windows: **past ~30 days**, **present / ~72h**, and **next ~30 days**. Security incidents: last ~90 days if still relevant.`
  );
  lines.push(
    `Do **not** recommend buy, sell, hold, add, average down, or size. Do **not** rank for entry. The list is only which tickers to research.`
  );
  lines.push(``);

  // Dedup: monitor board hits first, then watch/plan-only names
  type Row = {
    symbol: string;
    name: string;
    tags: string[];
    detail: string;
  };
  const bySym = new Map<string, Row>();

  for (const h of merged) {
    const sym = (h.symbol || "").toUpperCase();
    if (!sym) continue;
    const base = h.name || sym.replace(/PHP$/i, "");
    const tags = h.tags.map((tg) => TAG_META[tg].label);
    bySym.set(sym, {
      symbol: sym,
      name: base,
      tags,
      detail: h.detail || "monitor",
    });
  }

  for (const c of watchPlan) {
    if (!c || !String(c.symbol || "").trim()) continue;
    const sym = String(c.symbol).toUpperCase();
    const base = (c.name && String(c.name).trim()) || sym.replace(/PHP$/i, "");
    const prev = bySym.get(sym);
    if (prev) {
      if (!prev.tags.includes("Watch / plan")) prev.tags.push("Watch / plan");
    } else {
      bySym.set(sym, {
        symbol: sym,
        name: base,
        tags: ["Watch / plan"],
        detail: "watch / plan to buy · not held",
      });
    }
  }

  const rows = [...bySym.values()].sort((a, b) => a.name.localeCompare(b.name));

  lines.push(`## Coins to research (deduped)`);
  lines.push(
    `Tags are app labels only (30d support / RSI oversold / Near 20 SMA / LONG / Watch·plan) — not buy signals.`
  );
  if (!rows.length) {
    lines.push(`(none loaded — run Monitor board scan or flag Monitor=yes on Manage)`);
  } else {
    rows.forEach((r, i) => {
      const tagStr = r.tags.length ? ` · [${r.tags.join(" + ")}]` : "";
      lines.push(
        `${i + 1}. **${r.name}** (\`${r.symbol}\`)${tagStr} — ${r.detail}`
      );
    });
  }
  lines.push(``);

  lines.push(`## Rules`);
  lines.push(`- Neutral research only — no trading verdicts.`);
  lines.push(`- Verified sources only; no training-memory headlines; no invented dates.`);
  lines.push(`- Search by **project name / base ticker** (e.g. XLM not XLMPHP).`);
  lines.push(`- Nothing found after search for a category → **none verified** (do not stay silent).`);
  lines.push(``);
  lines.push(`## Output (required)`);
  lines.push(`1. Short bullets or table: Coin | Past 30d | Present | Next 30d | Security`);
  lines.push(`2. **Watch date lines — critical.** For **every** dated catalyst, emit exactly:`);
  lines.push(
    `   \`- **Watch date:** YYYY-MM-DD · unlock|delisting|event|integration|listing|hardfork · short detail\``
  );
  lines.push(
    `   Example: \`- **Watch date:** 2026-11-19 · event · SKY governance executive vote (Nov 9 proposal)\``
  );
  lines.push(
    `   Our app saves these into **Coin watch dates**. Missing this format means the calendar will not update.`
  );
  lines.push(`3. Omit a coin's Watch date lines only when no dated item was verified.`);
  lines.push(`4. End with a fenced markdown block the trader can paste to journal:`);
  lines.push(``);
  lines.push("```markdown");
  lines.push(`## Entry monitor research · ${today} (Manila)`);
  lines.push(`- **Agent:** Spot Trading Desk AI (name model)`);
  lines.push(`- **Prompt:** Home · Entry monitor · news/events only`);
  lines.push(`- **Coins covered:** …`);
  lines.push(`- **Watch date:** YYYY-MM-DD · event · short detail`);
  lines.push(`- **Notes:** …`);
  lines.push("```");
  return lines.join("\n");
}

/**
 * Merged Monitor board: Near support + RSI + Near 20 SMA + Spot LONG (top 8 each, deduped).
 * Home load = GET snapshot only. POST only when user clicks Run.
 */
export default function HomeMonitorBoard({
  universe,
  watchPlanCoins = [],
}: {
  universe: CoinPx[];
  /** Watch / plan · not held — included in Entry monitor prompt */
  watchPlanCoins?: CoinPx[];
}) {
  const [snap, setSnap] = useState<HomeMonitorSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  /** Manage-style chip filter: All or one MonitorTag */
  const [tagFilter, setTagFilter] = useState<MonitorTag | "All">("All");
  /** Consecutive-run filter: All or exact stayCount (2, 3, 4…) — chip only if any coin has that count */
  const [stayFilter, setStayFilter] = useState<number | "All">("All");

  const trackedUniverse = universe.filter(
    (c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false
  );

  const priceBySym = new Map<string, number | null>();
  for (const c of trackedUniverse) {
    if (c.symbol) priceBySym.set(c.symbol.toUpperCase(), c.currentPrice ?? null);
  }

  const merged = useMemo(() => mergeMonitorHits(snap), [snap]);

  /** Distinct stay counts ≥ 2 that exist in this snapshot (sorted). */
  const stayLevels = useMemo(() => {
    const set = new Set<number>();
    for (const h of merged) {
      const n = Math.max(1, h.stayCount ?? 1);
      if (n >= 2) set.add(n);
    }
    return [...set].sort((a, b) => a - b);
  }, [merged]);

  // Drop stay filter if that level vanished after a re-scan
  useEffect(() => {
    if (stayFilter !== "All" && !stayLevels.includes(stayFilter)) {
      setStayFilter("All");
    }
  }, [stayLevels, stayFilter]);

  const tagCount = useCallback(
    (t: MonitorTag | "All") => {
      if (t === "All") return merged.length;
      return merged.filter((h) => h.tags.includes(t)).length;
    },
    [merged]
  );

  const stayCountAt = useCallback(
    (n: number) => merged.filter((h) => Math.max(1, h.stayCount ?? 1) === n).length,
    [merged]
  );

  const filtered = useMemo(() => {
    let list = merged;
    if (tagFilter !== "All") {
      list = list.filter((h) => h.tags.includes(tagFilter));
    }
    if (stayFilter !== "All") {
      list = list.filter((h) => Math.max(1, h.stayCount ?? 1) === stayFilter);
    }
    return list;
  }, [merged, tagFilter, stayFilter]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/home-monitor-scan");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load");
      setSnap(data.snapshot ?? null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch("/api/home-monitor-scan", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Scan failed");
      setSnap(data.snapshot ?? null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const hasAnyList =
    (snap?.nearSupport?.length || 0) +
      (snap?.rsiOversold?.length || 0) +
      (snap?.nearSma20?.length || 0) +
      (snap?.longBias?.length || 0) +
      (snap?.shortBias?.length || 0) +
      watchPlanCoins.length >
    0;

  const nSupport = snap?.nearSupport?.length || 0;
  const nRsi = snap?.rsiOversold?.length || 0;
  const nSma = snap?.nearSma20?.length || 0;
  const nLong = snap?.longBias?.length || 0;
  const nBear = snap?.shortBias?.length || 0;

  return (
    <section className="mb-6 rounded-xl border border-indigo-100 bg-white p-4 shadow-sm space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-indigo-950">Monitor board</h2>
          <p className="text-[11px] text-slate-500 max-w-xl">
            Top 8 each: <span className="font-semibold">30d support</span>,{" "}
            <span className="font-semibold">RSI oversold</span>,{" "}
            <span className="font-semibold">near 20 SMA</span>,{" "}
            <span className="font-semibold">LONG</span>,{" "}
            <span className="font-semibold">Bullish</span>,{" "}
            <span className="font-semibold">Bearish</span> — then{" "}
            <span className="font-semibold">merged / deduped</span>. Shared coins show multiple
            labels. LONG / Bullish / Bearish use the same Spot confluence engine (SHORT = risk-off,
            not a short trade). One bulk scan, saved for reference. Home does not re-scan every
            visit.
          </p>
          {snap?.scannedAt && (
            <>
              <p className="mt-1 text-[11px] font-bold text-indigo-800">
                Last run: {snap.scannedAtManila || new Date(snap.scannedAt).toLocaleString()} ·{" "}
                {snap.coinCount} coins scanned · lists {nSupport}+{nRsi}+{nSma}+{nLong}+{nBear} →{" "}
                {merged.length} unique
              </p>
              {isOlderThanLastPoll(snap.scannedAt) ? (
                <p className="mt-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-semibold text-amber-950">
                  ⚠ Poll window: scan is older than last 3h print (
                  {lastCompletedManilaPollSlot().label} Manila). Prices may have moved — lists stay
                  until you re-run. Next print ~{nextManilaPollSlot().label} Manila.
                </p>
              ) : (
                <p className="mt-1 rounded-md border border-emerald-200 bg-emerald-50/80 px-2 py-1.5 text-[11px] font-medium text-emerald-900">
                  ✓ Poll window: scan is current vs last print (
                  {lastCompletedManilaPollSlot().label} Manila). Unchanged until next 3h slot (~
                  {nextManilaPollSlot().label}). Re-run only if you want a fresh ranking.
                </p>
              )}
            </>
          )}
          {!snap && !loading && (
            <p className="mt-1 text-[11px] font-semibold text-amber-800">
              No saved run yet — click Run monitor scan once.
            </p>
          )}
          {snap && !Array.isArray(snap.nearSma20) && (
            <p className="mt-1 text-[11px] font-semibold text-amber-800">
              Snapshot was saved by an older server build (no 20 SMA field). Deploy latest{" "}
              <code className="text-[10px]">homeMonitorScan.ts</code> then run scan again.
            </p>
          )}
          {snap && Array.isArray(snap.nearSma20) && snap.nearSma20.length === 0 && (
            <p className="mt-1 text-[11px] text-slate-600">
              Near 20 SMA list is empty this run (no coin inside the approach band). Support / RSI
              still apply.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={!hasAnyList}
            onClick={async () => {
              const text = buildEntryMonitorPrompt(merged, watchPlanCoins);
              try {
                await navigator.clipboard.writeText(text);
                setPromptCopied(true);
                window.setTimeout(() => setPromptCopied(false), 2000);
              } catch {
                /* ignore */
              }
            }}
            className="rounded-md border border-rose-400 bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
            title="Research prompt for merged board + Watch/plan"
          >
            {promptCopied ? "✅ Copied" : "📋 Entry monitor prompt"}
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void run()}
            className="rounded-md border border-indigo-300 bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {running ? "Scanning…" : "↻ Run monitor scan"}
          </button>
        </div>
      </div>

      {/* Tag filter chips — same pattern as Manage tier bar */}
      {merged.length > 0 && (
        <div
          role="group"
          aria-label="Filter monitor board by tag"
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="mr-0.5 text-[11px] font-semibold text-slate-500">Filter</span>
          <button
            type="button"
            aria-pressed={tagFilter === "All"}
            onClick={() => setTagFilter("All")}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              tagFilter === "All"
                ? "border-indigo-600 bg-indigo-600 text-white"
                : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
            }`}
          >
            All <span className="opacity-70">{tagCount("All")}</span>
          </button>
          {(Object.keys(TAG_META) as MonitorTag[]).map((t) => {
            const active = tagFilter === t;
            const count = tagCount(t);
            return (
              <button
                type="button"
                key={t}
                aria-pressed={active}
                disabled={count === 0}
                onClick={() => setTagFilter(active ? "All" : t)}
                title={
                  count === 0
                    ? `No coins with ${TAG_META[t].label} this run`
                    : `Show only ${TAG_META[t].label}`
                }
                className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-40 ${
                  active
                    ? TAG_META[t].className + " ring-1 ring-offset-1 ring-slate-400"
                    : `${TAG_META[t].className} opacity-80 hover:opacity-100`
                }`}
              >
                {TAG_META[t].label} <span className="opacity-70">{count}</span>
              </button>
            );
          })}
          {(tagFilter !== "All" || stayFilter !== "All") && (
            <button
              type="button"
              onClick={() => {
                setTagFilter("All");
                setStayFilter("All");
              }}
              className="ml-1 text-[11px] text-gray-500 underline hover:text-gray-800"
            >
              Clear filters
            </button>
          )}
          <span className="w-full sm:w-auto self-center text-[10px] text-slate-500">
            Multi-label coins stay visible under every matching tag. Entry monitor prompt always uses
            the full board.
          </span>
        </div>
      )}

      {/* Stay-count chips — only levels that exist (≥2 runs) */}
      {stayLevels.length > 0 && (
        <div
          role="group"
          aria-label="Filter monitor board by consecutive runs"
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="mr-0.5 text-[11px] font-semibold text-slate-500">Runs</span>
          <button
            type="button"
            aria-pressed={stayFilter === "All"}
            onClick={() => setStayFilter("All")}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              stayFilter === "All"
                ? "border-indigo-600 bg-indigo-600 text-white"
                : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
            }`}
          >
            Any run
          </button>
          {stayLevels.map((n) => {
            const active = stayFilter === n;
            const count = stayCountAt(n);
            return (
              <button
                type="button"
                key={n}
                aria-pressed={active}
                onClick={() => setStayFilter(active ? "All" : n)}
                title={`Coins on the board for exactly ${n} consecutive monitor runs`}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  active
                    ? "border-fuchsia-600 bg-fuchsia-600 text-white"
                    : "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-900 hover:bg-fuchsia-100"
                }`}
              >
                ×{n} run{n === 1 ? "" : "s"} <span className="opacity-70">{count}</span>
              </button>
            );
          })}
        </div>
      )}

      {error && <p className="text-xs text-rose-600">{error}</p>}
      {loading && <p className="text-xs text-slate-500">Loading last snapshot…</p>}

      {!loading && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">
              {tagFilter === "All" && stayFilter === "All"
                ? `Merged watchlist · ${merged.length} coin${merged.length === 1 ? "" : "s"}`
                : [
                    tagFilter !== "All" ? TAG_META[tagFilter].label : null,
                    stayFilter !== "All" ? `×${stayFilter} runs` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") + ` · ${filtered.length} of ${merged.length}`}
            </h3>
            <p className="text-[11px] text-slate-500">
              Deduped from support / RSI / 20 SMA / LONG / Bullish / Bearish top-8 lists. Scan → now path on each card.
            </p>
          </div>
          {merged.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">None in snapshot — run scan.</p>
          ) : filtered.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">
              No coins match this filter. Clear filters or try another chip.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {filtered.map((h) => (
                <HitRow
                  key={h.symbol}
                  hit={h}
                  nowPrice={priceBySym.get(h.symbol.toUpperCase()) ?? null}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
