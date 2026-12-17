import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { formatPhp } from "@/lib/format";
import type { HomeMonitorSnapshot, NearSupportHit } from "@/lib/homeMonitorScan";
import { compareByTier } from "@/lib/coinPriorityTiers";

type CoinPx = { symbol: string; name?: string; currentPrice?: number | null };

type BoardRow = {
  symbol: string;
  name: string;
  priceAtScan: number | null;
  now: number | null;
  detail: string | null;
  nearSupport: boolean;
  stayCount: number;
  positionPct?: number;
};

function pctChange(atScan: number, now: number | null | undefined): number | null {
  if (!(atScan > 0) || now == null || !(now > 0)) return null;
  return ((now - atScan) / atScan) * 100;
}

function buildEntryMonitorPrompt(rows: BoardRow[], filter: "All" | "support"): string {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const lines: string[] = [];
  lines.push(
    `You are a neutral crypto research assistant (Philippines PHP context).`
  );
  lines.push(`Analysis date (Manila): **${today}**.`);
  lines.push(``);
  lines.push(`## Task`);
  lines.push(
    `Gather **verified news, events, unlocks, listings/delistings, upgrades, and security items** for the coins below.`
  );
  lines.push(
    `Windows: **past ~30 days**, **present / ~72h**, and **next ~30 days**. Security: last ~90 days if still relevant.`
  );
  lines.push(`Do **not** invent prices or dates. Neutral only — no forced buy/sell.`);
  lines.push(``);
  lines.push(
    `## Filter applied in app: **${filter === "support" ? "30d support only" : "All monitored coins"}**`
  );
  lines.push(`## Coins (${rows.length})`);
  for (const r of rows) {
    const base = r.name || r.symbol.replace(/PHP$/i, "");
    const tag = r.nearSupport ? " · 30d support" : "";
    const px =
      r.now != null && Number.isFinite(r.now)
        ? ` · now ~${r.now}`
        : r.priceAtScan != null
          ? ` · scan ~${r.priceAtScan}`
          : "";
    const det = r.detail ? ` — ${r.detail}` : "";
    lines.push(`- **${base}** (${r.symbol})${tag}${px}${det}`);
  }
  lines.push(``);
  lines.push(`## Output`);
  lines.push(`1. Short neutral notes per coin or group.`);
  lines.push(
    `2. For every dated catalyst one line exactly:`
  );
  lines.push(
    `- **Watch date:** YYYY-MM-DD · unlock|delisting|event|integration|listing|hardfork · BASE short detail`
  );
  lines.push(`3. End with fenced markdown:`);
  lines.push("```markdown");
  lines.push(`## Coin research · ${today} (Manila)`);
  lines.push(`- **Agent:** Spot Trading Desk AI (name your model)`);
  lines.push(`- **Prompt:** Monitor · entry research (${filter === "support" ? "30d support" : "all"})`);
  lines.push(
    `- **Coins covered:** ${rows.map((r) => (r.name || r.symbol.replace(/PHP$/i, "")).toUpperCase()).join(", ") || "…"}`
  );
  lines.push(`- **Watch date:** …`);
  lines.push(`- **Notes:** …`);
  lines.push("```");
  return lines.join("\n");
}

/**
 * Monitor board: all tracked coins; label **30d support** when scan marks them.
 * Entry prompt follows the active filter (All / 30d support).
 */
export default function HomeMonitorBoard({
  universe,
}: {
  universe: CoinPx[];
  /** @deprecated kept for call-site compat */
  watchPlanCoins?: CoinPx[];
  onSnapshot?: (snap: HomeMonitorSnapshot | null) => void;
}) {
  const [snap, setSnap] = useState<HomeMonitorSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  const [tagFilter, setTagFilter] = useState<"All" | "support">("All");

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
    for (const h of snap?.nearSupport || []) {
      m.set(h.symbol.toUpperCase(), h);
    }
    return m;
  }, [snap]);

  const rows = useMemo((): BoardRow[] => {
    return trackedUniverse.map((c) => {
      const sym = (c.symbol || "").toUpperCase();
      const hit = supportBySym.get(sym);
      return {
        symbol: sym,
        name: c.name || sym.replace(/PHP$/i, ""),
        priceAtScan: hit?.priceAtScan ?? null,
        now: c.currentPrice ?? null,
        detail: hit?.detail ?? null,
        nearSupport: !!hit,
        stayCount: Math.max(1, hit?.stayCount ?? 1),
        positionPct: hit?.positionPct,
      };
    });
  }, [trackedUniverse, supportBySym]);

  const filtered = useMemo(() => {
    if (tagFilter === "support") return rows.filter((r) => r.nearSupport);
    return rows;
  }, [rows, tagFilter]);

  const nSupport = rows.filter((r) => r.nearSupport).length;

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

  return (
    <section className="mb-6 rounded-xl border border-indigo-100 bg-white p-4 shadow-sm space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-indigo-950">Monitor board</h2>
          <p className="text-[11px] text-slate-500 max-w-xl">
            All monitored coins. Label{" "}
            <span className="font-semibold">30d support</span> when the last scan marks
            them near range support. Entry prompt follows the active filter. No short/long
            plans here — use Bitget scan for that.
          </p>
          {snap?.scannedAt && (
            <p className="mt-1 text-[11px] font-bold text-indigo-800">
              Last run: {snap.scannedAtManila || new Date(snap.scannedAt).toLocaleString()} ·{" "}
              {snap.coinCount ?? "—"} coins scanned · {nSupport} near support
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={running || filtered.length === 0}
            onClick={async () => {
              const text = buildEntryMonitorPrompt(filtered, tagFilter);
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

      {error && (
        <p className="text-xs font-semibold text-rose-600">{error}</p>
      )}

      <div className="flex flex-wrap gap-1.5">
        {(
          [
            { id: "All" as const, label: `All (${rows.length})` },
            { id: "support" as const, label: `30d support (${nSupport})` },
          ] as const
        ).map((f) => {
          const active = tagFilter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={active}
              onClick={() => setTagFilter(f.id)}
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
      </div>

      {loading ? (
        <p className="text-xs text-slate-500">Loading snapshot…</p>
      ) : filtered.length === 0 ? (
        <p className="text-xs text-slate-500">
          {tagFilter === "support"
            ? "No 30d-support hits in the last scan. Run monitor scan or switch to All."
            : "No monitored coins."}
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((r) => {
            const scan = r.priceAtScan;
            const now = r.now;
            const ch =
              scan != null && scan > 0 ? pctChange(scan, now) : null;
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
                      {r.nearSupport && (
                        <span className="rounded-full border border-violet-300 bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-900">
                          30d support
                          {r.stayCount >= 2 ? ` · ${r.stayCount}×` : ""}
                        </span>
                      )}
                    </div>
                    {r.detail && (
                      <p className="mt-1 text-[11px] leading-snug text-slate-600">{r.detail}</p>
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
