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

/** Setup tags only — BTC/ETH/XAUT live under Home → Market direction anchors. */
const TAG_META: Record<
  Exclude<MonitorTag, "direction">,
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

type BoardTag = Exclude<MonitorTag, "direction">;
function tagLabel(t: string): string {
  return (TAG_META as Record<string, { label: string }>)[t]?.label || t;
}
function tagClass(t: string): string {
  return (
    (TAG_META as Record<string, { className: string }>)[t]?.className ||
    "border-slate-200 bg-slate-50 text-slate-700"
  );
}

/** Merge top-8 lists → unique coins (no BTC/ETH/XAUT — those are direction anchors only). */
function mergeMonitorHits(snap: HomeMonitorSnapshot | null): MergedHit[] {
  if (!snap) return [];
  const map = new Map<string, MergedHit>();

  const upsert = (
    h: MonitorHitBase,
    tag: Exclude<MonitorTag, "direction">,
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
        tradePlan: h.tradePlan,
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
    if (h.tradePlan) {
      if (!prev.tradePlan) prev.tradePlan = h.tradePlan;
      else if (tag === "bearish" || h.tradePlan.side === "short") prev.tradePlan = h.tradePlan;
      else if (prev.tradePlan.side !== "short" && (tag === "long" || tag === "bullish"))
        prev.tradePlan = h.tradePlan;
    }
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
            {hit.tags.map((t) => {
              const stay = Math.max(1, hit.stayCount ?? 1);
              const base = tagLabel(t);
              const label = stay >= 2 ? `${base} · ${stay}×` : base;
              return (
                <span
                  key={t}
                  title={
                    stay >= 2
                      ? `${base}: on board for ${stay} consecutive monitor runs`
                      : base
                  }
                  className={`rounded border px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide ${
                    tagClass(t)
                  }`}
                >
                  {label}
                </span>
              );
            })}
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

      {hit.tradePlan && (
        <div
          className={`mt-2 rounded-lg border px-2.5 py-2 text-[11px] ${
            hit.tradePlan.side === "long"
              ? "border-emerald-200 bg-emerald-50/70"
              : "border-rose-200 bg-rose-50/70"
          }`}
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide ${
                hit.tradePlan.side === "long"
                  ? "bg-emerald-600 text-white"
                  : "bg-rose-600 text-white"
              }`}
            >
              {hit.tradePlan.side === "long" ? "LONG plan" : "SHORT plan"}
            </span>
            <span className="font-semibold text-slate-700">
              Entry ~{formatPhp(hit.tradePlan.entry)}
            </span>
            <span className="text-slate-400">·</span>
            <span className="font-semibold text-slate-700">
              Stop ~{formatPhp(hit.tradePlan.stop)}
            </span>
            {hit.tradePlan.target != null && (
              <>
                <span className="text-slate-400">·</span>
                <span className="font-semibold text-slate-700">
                  Target ~{formatPhp(hit.tradePlan.target)}
                </span>
              </>
            )}
          </div>
          <p className="mt-1 text-[10px] leading-snug text-slate-600">{hit.tradePlan.note}</p>
        </div>
      )}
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
    `You are a neutral crypto research assistant for a Philippines PHP trader who may take **LONG or SHORT** bias (spot buy or short/risk-off — no forced long-only).`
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
    `App may suggest LONG or SHORT entry/stop levels — treat those as **hypothesis only**. Research can support, weaken, or flip the side.`
  );
  lines.push(
    `Do **not** invent prices. Prefer verified catalysts over forcing a trade.`
  );
  lines.push(``);

  // Dedup: monitor board hits first, then watch/plan-only names
  type Row = {
    symbol: string;
    name: string;
    tags: string[];
    detail: string;
    plan?: string;
  };
  const bySym = new Map<string, Row>();

  for (const h of merged) {
    const sym = (h.symbol || "").toUpperCase();
    if (!sym) continue;
    const base = h.name || sym.replace(/PHP$/i, "");
    const tags = h.tags.map((tg) => tagLabel(tg));
    const tp = h.tradePlan;
    const plan = tp
      ? `${tp.side.toUpperCase()} entry ~${tp.entry} · stop ~${tp.stop}${
          tp.target != null ? ` · target ~${tp.target}` : ""
        }`
      : undefined;
    bySym.set(sym, {
      symbol: sym,
      name: base,
      tags,
      detail: h.detail || "monitor",
      plan,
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
    `Tags are app labels (30d support / RSI / 20 SMA / LONG / Bullish / Bearish / Watch·plan). Suggested side may be LONG or SHORT.`
  );
  if (!rows.length) {
    lines.push(`(none loaded — run Monitor board scan or flag Monitor=yes on Manage)`);
  } else {
    rows.forEach((r, i) => {
      const tagStr = r.tags.length ? ` · [${r.tags.join(" + ")}]` : "";
      const planStr = r.plan ? ` · plan: ${r.plan}` : "";
      lines.push(
        `${i + 1}. **${r.name}** (\`${r.symbol}\`)${tagStr}${planStr} — ${r.detail}`
      );
    });
  }
  lines.push(``);

  lines.push(`## Rules`);
  lines.push(`- Bias may be **LONG or SHORT** — do not force long-only.`);
  lines.push(`- Neutral research; catalysts can support either side or say wait.`);
  lines.push(`- Verified sources only; no training-memory headlines; no invented dates.`);
  lines.push(`- Search by **project name / base ticker** (e.g. XLM not XLMPHP).`);
  lines.push(`- Nothing found after search for a category → **none verified** (do not stay silent).`);
  lines.push(``);
  lines.push(`## Output (required)`);
  lines.push(`1. Short bullets or table: Coin | Side lean (LONG/SHORT/WAIT) | Past 30d | Present | Next 30d | Security`);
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
  lines.push(`## Entry monitor · LONG/SHORT · ${today} (Manila)`);
  lines.push(`- **Agent:** Spot Trading Desk AI (name model)`);
  lines.push(`- **Prompt:** Home · Entry monitor · LONG or SHORT research`);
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
  onSnapshot,
}: {
  universe: CoinPx[];
  /** Watch / plan · not held — included in Entry monitor prompt */
  watchPlanCoins?: CoinPx[];
  /** Parent (Home) uses directionAnchors for Market direction cards */
  onSnapshot?: (snap: HomeMonitorSnapshot | null) => void;
}) {
  const [snap, setSnap] = useState<HomeMonitorSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  /** Manage-style chip filter: All or one MonitorTag (stay ×N is on the tag label, not a separate tab) */
  const [tagFilter, setTagFilter] = useState<Exclude<MonitorTag, "direction"> | "All">("All");

  const trackedUniverse = universe.filter(
    (c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false
  );

  const priceBySym = new Map<string, number | null>();
  for (const c of trackedUniverse) {
    if (c.symbol) priceBySym.set(c.symbol.toUpperCase(), c.currentPrice ?? null);
  }

  const merged = useMemo(() => mergeMonitorHits(snap), [snap]);


  const tagCount = useCallback(
    (t: MonitorTag | "All") => {
      if (t === "All") return merged.length;
      return merged.filter((h) => h.tags.includes(t)).length;
    },
    [merged]
  );

  /** Highest consecutive-run count among coins carrying each tag (for chip labels). */
  const maxStayByTag = useMemo(() => {
    const m = {} as Record<MonitorTag, number>;
    for (const h of merged) {
      const stay = Math.max(1, h.stayCount ?? 1);
      for (const t of h.tags) {
        m[t] = Math.max(m[t] ?? 0, stay);
      }
    }
    return m;
  }, [merged]);


  const filtered = useMemo(() => {
    let list = merged;
    if (tagFilter !== "All") {
      list = list.filter((h) => h.tags.includes(tagFilter));
    }
    return list;
  }, [merged, tagFilter]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/home-monitor-scan");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load");
      const next = data.snapshot ?? null;
      setSnap(next);
      onSnapshot?.(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [onSnapshot]);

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
      const next = data.snapshot ?? null;
      setSnap(next);
      onSnapshot?.(next);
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
            <span className="font-semibold">Bearish</span>.{" "}
            <span className="font-semibold">BTC · ETH · XAUT</span> always listed as{" "}
            <span className="font-semibold">Direction</span> flow. Stay counts appear on labels
            (e.g. RSI oversold · 2×) — no separate runs tab. LONG/SHORT plans use Spot confluence.
            One bulk scan; Home does not re-scan every visit.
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
          {(Object.keys(TAG_META) as Exclude<MonitorTag, "direction">[]).map((t) => {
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
                    ? `No coins with ${tagLabel(t)} this run`
                    : `Show only ${tagLabel(t)}`
                }
                className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-40 ${
                  active
                    ? tagClass(t) + " ring-1 ring-offset-1 ring-slate-400"
                    : `${tagClass(t)} opacity-80 hover:opacity-100`
                }`}
              >
                {tagLabel(t)}
                {(maxStayByTag[t] ?? 0) >= 2 ? ` · ${maxStayByTag[t]}×` : ""}{" "}
                <span className="opacity-70">{count}</span>
              </button>
            );
          })}
          {tagFilter !== "All" && (
            <button
              type="button"
              onClick={() => setTagFilter("All")}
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

      {error && <p className="text-xs text-rose-600">{error}</p>}
      {loading && <p className="text-xs text-slate-500">Loading last snapshot…</p>}

      {!loading && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">
              {tagFilter === "All"
                ? `Merged watchlist · ${merged.length} coin${merged.length === 1 ? "" : "s"}`
                : `${tagLabel(tagFilter)} · ${filtered.length} of ${merged.length}`}
            </h3>
            <p className="text-[11px] text-slate-500">
              Deduped from support / RSI / 20 SMA / LONG / Bullish / Bearish. BTC · ETH · XAUT are under Market direction anchors (not listed here).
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
