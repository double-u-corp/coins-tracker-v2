import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { formatPhp } from "@/lib/format";
import type {
  FastPumpHit,
  HomeMonitorSnapshot,
  NearSupportHit,
  RsiOversoldHit,
} from "@/lib/homeMonitorScan";
import { compareByTier } from "@/lib/coinPriorityTiers";
import { buildCoinNewsResearchPrompt } from "@/lib/coinNewsResearchPrompt";

type CoinPx = { symbol: string; name?: string; currentPrice?: number | null };

type TagId = "support" | "rsi" | "pump";

type BoardRow = {
  symbol: string;
  name: string;
  priceAtScan: number | null;
  now: number | null;
  detail: string | null;
  tags: TagId[];
  stayCount: number;
  /** Fast-pump extras for short-watch */
  oneDayLiftPct?: number;
  extensionPct?: number;
  rsi?: number;
};

const TAG_META: Record<TagId, { label: string; className: string }> = {
  support: {
    label: "30d support",
    className: "border-violet-300 bg-violet-100 text-violet-900",
  },
  rsi: {
    label: "RSI oversold",
    className: "border-sky-300 bg-sky-100 text-sky-900",
  },
  pump: {
    label: "Above SMA · day pump",
    className: "border-rose-300 bg-rose-100 text-rose-900",
  },
};

function pctChange(atScan: number, now: number | null | undefined): number | null {
  if (!(atScan > 0) || now == null || !(now > 0)) return null;
  return ((now - atScan) / atScan) * 100;
}

function buildEntryMonitorPrompt(
  rows: BoardRow[],
  selected: TagId[]
): string {
  const filterLabel =
    selected.length === 0
      ? "All monitored"
      : selected.map((id) => TAG_META[id].label).join(" + ");

  const coins = rows.map((r) => ({ symbol: r.symbol, name: r.name }));
  const extraContext: string[] = [
    `Monitor filter: **${filterLabel}** (${rows.length} coin(s)).`,
  ];
  for (const r of rows) {
    const tags = r.tags.map((tg) => TAG_META[tg].label).join(", ");
    const bits: string[] = [];
    if (tags) bits.push(tags);
    if (r.detail) bits.push(r.detail);
    if (r.oneDayLiftPct != null) {
      bits.push(
        `day lift ${r.oneDayLiftPct >= 0 ? "+" : ""}${r.oneDayLiftPct.toFixed(1)}%` +
          (r.extensionPct != null
            ? ` · ${r.extensionPct >= 0 ? "+" : ""}${r.extensionPct.toFixed(1)}% vs 20 SMA`
            : "")
      );
    }
    if (r.rsi != null) bits.push(`RSI ${r.rsi.toFixed(0)}`);
    if (r.now != null) bits.push(`now ~${r.now}`);
    extraContext.push(
      `${r.name || r.symbol} (${r.symbol})${bits.length ? " — " + bits.join(" · ") : ""}`
    );
  }
  if (selected.includes("pump")) {
    extraContext.push(
      "These names screened as above 20 SMA with a same-day / quick lift — research only; do not prescribe leverage or short size."
    );
  }

  return buildCoinNewsResearchPrompt({
    coins,
    mode: "board",
    promptLabel: `Monitor · ${filterLabel}`,
    extraContext,
  });
}

/**
 * Monitor board: all tracked coins.
 * Labels: 30d support · RSI oversold · Above SMA · day pump (short-watch).
 * Entry prompt follows selected filter(s). Multi-select = must match all (e.g. RSI + 30d support).
 */
export default function HomeMonitorBoard({
  universe,
}: {
  universe: CoinPx[];
  watchPlanCoins?: CoinPx[];
  onSnapshot?: (snap: HomeMonitorSnapshot | null) => void;
}) {
  const [snap, setSnap] = useState<HomeMonitorSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  /** Empty = All. Multi-select: coin must match every selected tag (AND). */
  const [selectedTags, setSelectedTags] = useState<TagId[]>([]);

  const trackedUniverse = useMemo(
    () =>
      universe
        .filter((c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false)
        .slice()
        .sort((a, b) => compareByTier(a.symbol, b.symbol, a.name, b.name)),
    [universe]
  );

  const supportBySym = useMemo(() => {
    const m = new Map<string, NearSupportHit>();
    for (const h of snap?.nearSupport || []) m.set(h.symbol.toUpperCase(), h);
    return m;
  }, [snap]);

  const rsiBySym = useMemo(() => {
    const m = new Map<string, RsiOversoldHit>();
    for (const h of snap?.rsiOversold || []) m.set(h.symbol.toUpperCase(), h);
    return m;
  }, [snap]);

  const pumpBySym = useMemo(() => {
    const m = new Map<string, FastPumpHit>();
    for (const h of snap?.fastPump || []) m.set(h.symbol.toUpperCase(), h);
    return m;
  }, [snap]);

  const rows = useMemo((): BoardRow[] => {
    return trackedUniverse.map((c) => {
      const sym = (c.symbol || "").toUpperCase();
      const ns = supportBySym.get(sym);
      const rs = rsiBySym.get(sym);
      const fp = pumpBySym.get(sym);
      const tags: TagId[] = [];
      if (ns) tags.push("support");
      if (rs) tags.push("rsi");
      if (fp) tags.push("pump");

      const details = [ns?.detail, rs?.detail, fp?.detail].filter(Boolean) as string[];
      const priceAtScan =
        fp?.priceAtScan ?? rs?.priceAtScan ?? ns?.priceAtScan ?? null;
      const stayCount = Math.max(
        1,
        fp?.stayCount ?? 1,
        rs?.stayCount ?? 1,
        ns?.stayCount ?? 1
      );

      return {
        symbol: sym,
        name: c.name || sym.replace(/PHP$/i, ""),
        priceAtScan,
        now: c.currentPrice ?? null,
        detail: details.length ? details.join(" · ") : null,
        tags,
        stayCount,
        oneDayLiftPct: fp?.oneDayLiftPct,
        extensionPct: fp?.extensionPct,
        rsi: rs?.rsi,
      };
    });
  }, [trackedUniverse, supportBySym, rsiBySym, pumpBySym]);

  const filtered = useMemo(() => {
    if (selectedTags.length === 0) return rows;
    // AND: must have every selected label
    return rows.filter((r) => selectedTags.every((t) => r.tags.includes(t)));
  }, [rows, selectedTags]);

  const toggleTag = (id: TagId) => {
    setSelectedTags((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const nSupport = rows.filter((r) => r.tags.includes("support")).length;
  const nRsi = rows.filter((r) => r.tags.includes("rsi")).length;
  const nPump = rows.filter((r) => r.tags.includes("pump")).length;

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

  const filterChips: { id: TagId; label: string }[] = [
    { id: "support", label: `30d support (${nSupport})` },
    { id: "rsi", label: `RSI oversold (${nRsi})` },
    { id: "pump", label: `Above SMA · day pump (${nPump})` },
  ];

  return (
    <section className="mb-6 rounded-xl border border-indigo-100 bg-white p-4 shadow-sm space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-indigo-950">Monitor board</h2>
          <p className="text-[11px] text-slate-500 max-w-xl">
            All monitored coins. Labels from last scan:{" "}
            <span className="font-semibold">30d support</span>,{" "}
            <span className="font-semibold">RSI oversold</span>,{" "}
            <span className="font-semibold">Above SMA · day pump</span> (same-day /
            quick lift above 20 SMA — short-watch, not a trade signal). Entry prompt
            follows selected filter(s). Multi-select = must match all (e.g. RSI + 30d support).
          </p>
          {snap?.scannedAt && (
            <p className="mt-1 text-[11px] font-bold text-indigo-800">
              Last run: {snap.scannedAtManila || new Date(snap.scannedAt).toLocaleString()} ·{" "}
              {snap.coinCount ?? "—"} scanned · support {nSupport} · RSI {nRsi} · pump{" "}
              {nPump}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={running || filtered.length === 0}
            onClick={async () => {
              const text = buildEntryMonitorPrompt(filtered, selectedTags);
              try {
                await navigator.clipboard.writeText(text);
                setPromptCopied(true);
                window.setTimeout(() => setPromptCopied(false), 2000);
              } catch {
                /* ignore */
              }
            }}
            className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
          >
            {promptCopied ? "✅ Copied" : "📋 Entry monitor prompt"}
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void run()}
            className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {running ? "Scanning…" : "↻ Run monitor scan"}
          </button>
        </div>
      </div>

      {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-pressed={selectedTags.length === 0}
          onClick={() => setSelectedTags([])}
          className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
            selectedTags.length === 0
              ? "border-indigo-600 bg-indigo-600 text-white"
              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          All ({rows.length})
        </button>
        {filterChips.map((f) => {
          const active = selectedTags.includes(f.id);
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={active}
              onClick={() => toggleTag(f.id)}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                active
                  ? "border-indigo-600 bg-indigo-600 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {f.label}
            </button>
          );
        })}
        {selectedTags.length > 0 && (
          <span className="text-[10px] font-semibold text-slate-500">
            Showing {filtered.length} · must match all selected
          </span>
        )}
      </div>

      {loading ? (
        <p className="text-xs text-slate-500">Loading snapshot…</p>
      ) : filtered.length === 0 ? (
        <p className="text-xs text-slate-500">
          {selectedTags.length === 0
            ? "No monitored coins."
            : "No coins match all selected labels. Clear a filter or run monitor scan."}
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((r) => {
            const scan = r.priceAtScan;
            const now = r.now;
            const ch = scan != null && scan > 0 ? pctChange(scan, now) : null;
            const up = ch != null && ch >= 0;
            return (
              <div
                key={r.symbol}
                className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 truncate">
                      {r.name}{" "}
                      <span className="font-mono text-[10px] font-semibold text-slate-500">
                        {r.symbol}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {r.tags.map((t) => {
                        const meta = TAG_META[t];
                        const stay =
                          r.stayCount >= 2 && t === r.tags[0]
                            ? ` · ${r.stayCount}×`
                            : "";
                        return (
                          <span
                            key={t}
                            className={`rounded-full border px-1.5 py-0.5 text-[10px] font-bold ${meta.className}`}
                          >
                            {meta.label}
                            {stay}
                          </span>
                        );
                      })}
                    </div>
                    {r.detail && (
                      <p className="mt-1 text-[11px] leading-snug text-slate-600">{r.detail}</p>
                    )}
                    {r.tags.includes("pump") && r.oneDayLiftPct != null && (
                      <p className="mt-0.5 text-[10px] font-semibold text-rose-800">
                        Day lift {r.oneDayLiftPct >= 0 ? "+" : ""}
                        {r.oneDayLiftPct.toFixed(1)}%
                        {r.extensionPct != null
                          ? ` · ${r.extensionPct >= 0 ? "+" : ""}${r.extensionPct.toFixed(1)}% vs 20 SMA`
                          : ""}
                        {" · "}short-watch only
                      </p>
                    )}
                  </div>
                  <Link
                    href={`/chart?symbol=${encodeURIComponent(r.symbol)}`}
                    className="shrink-0 rounded-md bg-indigo-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-indigo-700"
                  >
                    Spot →
                  </Link>
                </div>
                <div className="mt-2 flex flex-wrap items-end justify-between gap-2 border-t border-slate-100 pt-2">
                  <div className="font-mono text-[11px] text-slate-600">
                    {scan != null ? (
                      <>
                        <span className="font-semibold text-slate-500">Scan</span>{" "}
                        {formatPhp(scan)}
                        <span className="mx-1 text-slate-300">→</span>
                      </>
                    ) : null}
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
          })}
        </div>
      )}
    </section>
  );
}
