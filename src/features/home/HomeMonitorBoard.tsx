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
    if (!prev) {
      map.set(key, {
        symbol: h.symbol,
        name: h.name,
        priceAtScan: h.priceAtScan,
        detail: h.detail,
        score: h.score,
        tags: [tag],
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
    // Keep a representative scan price (average of known scans if both differ a lot is overkill)
    if (h.priceAtScan > 0) prev.priceAtScan = h.priceAtScan;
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
                className={`rounded border px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide ${TAG_META[t].className}`}
              >
                {TAG_META[t].label}
              </span>
            ))}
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
          <span className="font-semibold text-slate-500">Scan</span> {formatPhp(scan)}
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

/** Combined research prompt: merged board lists + Watch/plan. */
function buildEntryMonitorPrompt(
  merged: MergedHit[],
  near: MonitorHitBase[],
  rsi: MonitorHitBase[],
  sma20: MonitorHitBase[],
  longBias: MonitorHitBase[],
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
    `Do **not** recommend buy, sell, hold, add, average down, or size. Do **not** rank for entry. Lists are only which tickers to research.`
  );
  lines.push(``);
  lines.push(
    `## Research priority (app labels — not buy signals): S core · A priority alts · B conditional · C low/pause`
  );
  lines.push(
    `When many names compete, prefer researching **A/S** first if a technical setup exists. Never force a buy.`
  );
  lines.push(``);

  lines.push(
    `## Merged monitor board (unique coins · tags: 30d support / RSI oversold / Near 20 SMA / Spot LONG)`
  );
  if (!merged.length) lines.push(`(none in merged board right now)`);
  else {
    const sorted = [...merged].sort((a, b) =>
      compareByTier(a.symbol, b.symbol, a.name, b.name)
    );
    sorted.forEach((h, i) => {
      const base = h.name || h.symbol.replace(/PHP$/i, "");
      const tier = getCoinTier(h.symbol);
      const tags = h.tags.map((t) => TAG_META[t].label).join(" + ");
      lines.push(
        `${i + 1}. **${base}** (\`${h.symbol}\`) · tier ${tier} · [${tags}] — ${h.detail || "monitor"}`
      );
    });
  }
  lines.push(``);

  lines.push(`## List A — Near 30-day support · top 8 (source list)`);
  if (!near.length) lines.push(`(none in list right now)`);
  else {
    [...near]
      .sort((a, b) => compareByTier(a.symbol, b.symbol, a.name, b.name))
      .forEach((h, i) => {
        const base = h.name || h.symbol.replace(/PHP$/i, "");
        lines.push(
          `${i + 1}. **${base}** (\`${h.symbol}\`) · tier ${getCoinTier(h.symbol)} — ${h.detail || "near support"}`
        );
      });
  }
  lines.push(``);

  lines.push(`## List B — Watch / plan · not held`);
  const plan = watchPlan
    .filter((c) => c && String(c.symbol || "").trim())
    .sort((a, b) =>
      compareByTier(String(a.symbol), String(b.symbol), a.name, b.name)
    );
  if (!plan.length) {
    lines.push(
      `(none on watch/plan right now — flag Monitor=yes on Manage for coins you plan to buy)`
    );
  } else {
    plan.forEach((c, i) => {
      const sym = String(c.symbol).toUpperCase();
      const base = (c.name && String(c.name).trim()) || sym.replace(/PHP$/i, "");
      const tier = getCoinTier(sym);
      const px =
        c.currentPrice != null && Number(c.currentPrice) > 0
          ? ` · ~${Number(c.currentPrice)}`
          : "";
      lines.push(`${i + 1}. **${base}** (\`${sym}\`) · tier ${tier}${px}`);
    });
  }
  lines.push(``);

  lines.push(`## List C — RSI oversold · top 8 (source list)`);
  if (!rsi.length) lines.push(`(none loaded)`);
  else {
    [...rsi]
      .sort((a, b) => compareByTier(a.symbol, b.symbol, a.name, b.name))
      .forEach((r, i) => {
        const sym = (r.symbol || "").toUpperCase();
        const base = r.name || sym.replace(/PHP$/i, "");
        lines.push(
          `${i + 1}. **${base}** (\`${sym}\`) · tier ${getCoinTier(sym)} — ${r.detail || "RSI oversold"}`
        );
      });
  }
  lines.push(``);

  lines.push(`## List D — Near / touch 20 SMA · top 8 (source list)`);
  if (!sma20.length) lines.push(`(none loaded)`);
  else {
    [...sma20]
      .sort((a, b) => compareByTier(a.symbol, b.symbol, a.name, b.name))
      .forEach((r, i) => {
        const sym = (r.symbol || "").toUpperCase();
        const base = r.name || sym.replace(/PHP$/i, "");
        lines.push(
          `${i + 1}. **${base}** (\`${sym}\`) · tier ${getCoinTier(sym)} — ${r.detail || "near 20 SMA"}`
        );
      });
  }
  lines.push(``);

  lines.push(`## List E — Spot LONG / STRONG LONG · top 8 (same confluence as Spot page)`);
  if (!longBias.length) lines.push(`(none loaded)`);
  else {
    [...longBias]
      .sort((a, b) => compareByTier(a.symbol, b.symbol, a.name, b.name))
      .forEach((r, i) => {
        const sym = (r.symbol || "").toUpperCase();
        const base = r.name || sym.replace(/PHP$/i, "");
        lines.push(
          `${i + 1}. **${base}** (\`${sym}\`) · tier ${getCoinTier(sym)} — ${r.detail || "LONG"}`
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

  const trackedUniverse = universe.filter(
    (c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false
  );

  const priceBySym = new Map<string, number | null>();
  for (const c of trackedUniverse) {
    if (c.symbol) priceBySym.set(c.symbol.toUpperCase(), c.currentPrice ?? null);
  }

  const merged = useMemo(() => mergeMonitorHits(snap), [snap]);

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
      watchPlanCoins.length >
    0;

  const nSupport = snap?.nearSupport?.length || 0;
  const nRsi = snap?.rsiOversold?.length || 0;
  const nSma = snap?.nearSma20?.length || 0;
  const nLong = snap?.longBias?.length || 0;

  return (
    <section className="mb-6 rounded-xl border border-indigo-100 bg-white p-4 shadow-sm space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-indigo-950">Monitor board</h2>
          <p className="text-[11px] text-slate-500 max-w-xl">
            Top 8 each: <span className="font-semibold">30d support</span>,{" "}
            <span className="font-semibold">RSI oversold</span>,{" "}
            <span className="font-semibold">near 20 SMA</span>,{" "}
            <span className="font-semibold">Spot LONG</span> — then{" "}
            <span className="font-semibold">merged / deduped</span> (up to ~32 unique). Shared coins
            show multiple labels. LONG uses the same confluence engine as Spot. One bulk scan, saved
            for reference. Home does not re-scan every visit.
          </p>
          {snap?.scannedAt && (
            <>
              <p className="mt-1 text-[11px] font-bold text-indigo-800">
                Last run: {snap.scannedAtManila || new Date(snap.scannedAt).toLocaleString()} ·{" "}
                {snap.coinCount} coins scanned · lists {nSupport}+{nRsi}+{nSma}+{nLong} →{" "}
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
              const text = buildEntryMonitorPrompt(
                merged,
                snap?.nearSupport || [],
                snap?.rsiOversold || [],
                snap?.nearSma20 || [],
                snap?.longBias || [],
                watchPlanCoins
              );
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

      {/* Legend */}
      <div className="flex flex-wrap gap-1.5 text-[10px]">
        {(Object.keys(TAG_META) as MonitorTag[]).map((t) => (
          <span
            key={t}
            className={`rounded border px-1.5 py-0.5 font-bold uppercase ${TAG_META[t].className}`}
          >
            {TAG_META[t].label}
          </span>
        ))}
        <span className="self-center text-slate-500">· multi-label = same coin hit 2–3 lists</span>
      </div>

      {error && <p className="text-xs text-rose-600">{error}</p>}
      {loading && <p className="text-xs text-slate-500">Loading last snapshot…</p>}

      {!loading && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">
              Merged watchlist · {merged.length} coin{merged.length === 1 ? "" : "s"}
            </h3>
            <p className="text-[11px] text-slate-500">
              Deduped from three top-8 source lists. Scan → now path on each card.
            </p>
          </div>
          {merged.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">None in snapshot — run scan.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {merged.map((h) => (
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
