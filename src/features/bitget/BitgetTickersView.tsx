import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

const STORAGE_KEY = "bitget-tickers-v1";

type TickerRow = {
  symbol: string;
  name: string;
  bitgetSymbol: string;
  lastPrice: number | null;
  openPrice24h: number | null;
  highPrice24h: number | null;
  lowPrice24h: number | null;
  price24hPcnt: number | null;
  volume24h: number | null;
  available: boolean;
};

type StoredSnapshot = {
  fetchedAt: string;
  rows: TickerRow[];
  /** Previous fetch prices by app symbol — for “since last check” */
  prevPrices?: Record<string, number>;
};

type PctFilter =
  | "all"
  | "up"
  | "down"
  | "abs1"
  | "abs2"
  | "abs5"
  | "up1"
  | "down1";

function formatUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n >= 1000) return `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  if (n >= 1) return `$${n.toFixed(4)}`;
  if (n >= 0.01) return `$${n.toFixed(5)}`;
  return `$${n.toFixed(8)}`;
}

function formatPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

function loadStored(): StoredSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as StoredSnapshot;
    if (!j || !Array.isArray(j.rows)) return null;
    return j;
  } catch {
    return null;
  }
}

function saveStored(snap: StoredSnapshot) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snap));
  } catch {
    /* quota / private mode */
  }
}

export default function BitgetTickersView() {
  const [rows, setRows] = useState<TickerRow[]>([]);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [prevPrices, setPrevPrices] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pctFilter, setPctFilter] = useState<PctFilter>("all");
  const [coinFilter, setCoinFilter] = useState<string>("all");
  /** Prefer “since last check” when we have prev; else 24h */
  const [pctMode, setPctMode] = useState<"since_check" | "24h">("since_check");

  useEffect(() => {
    const stored = loadStored();
    if (stored) {
      setRows(stored.rows);
      setFetchedAt(stored.fetchedAt);
      setPrevPrices(stored.prevPrices || {});
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/bitget-tickers?_=${Date.now()}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const nextRows = (data.rows || []) as TickerRow[];

      // Build prev map from current on-screen rows (last successful fetch)
      const nextPrev: Record<string, number> = {};
      for (const r of rows) {
        if (r.lastPrice != null && r.lastPrice > 0) {
          nextPrev[r.symbol.toUpperCase()] = r.lastPrice;
        }
      }
      // If first load and we had stored prev, keep those until we have new baseline
      const mergedPrev =
        Object.keys(nextPrev).length > 0
          ? nextPrev
          : { ...prevPrices };

      const snap: StoredSnapshot = {
        fetchedAt: data.fetchedAt || new Date().toISOString(),
        rows: nextRows,
        prevPrices: mergedPrev,
      };
      saveStored(snap);
      setRows(nextRows);
      setFetchedAt(snap.fetchedAt);
      setPrevPrices(mergedPrev);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [rows, prevPrices]);

  const enriched = useMemo(() => {
    return rows.map((r) => {
      const sym = r.symbol.toUpperCase();
      const prev = prevPrices[sym];
      let sincePct: number | null = null;
      if (
        prev != null &&
        prev > 0 &&
        r.lastPrice != null &&
        Number.isFinite(r.lastPrice)
      ) {
        sincePct = ((r.lastPrice - prev) / prev) * 100;
      }
      const displayPct =
        pctMode === "since_check" && sincePct != null
          ? sincePct
          : r.price24hPcnt;
      return {
        ...r,
        prevPrice: prev ?? null,
        sincePct,
        displayPct: displayPct != null && Number.isFinite(displayPct) ? displayPct : null,
      };
    });
  }, [rows, prevPrices, pctMode]);

  const filtered = useMemo(() => {
    let list = enriched;
    if (coinFilter !== "all") {
      list = list.filter((r) => r.symbol.toUpperCase() === coinFilter);
    }
    list = list.filter((r) => {
      const p = r.displayPct;
      if (pctFilter === "all") return true;
      if (p == null) return pctFilter === "all";
      if (pctFilter === "up") return p > 0;
      if (pctFilter === "down") return p < 0;
      if (pctFilter === "abs1") return Math.abs(p) >= 1;
      if (pctFilter === "abs2") return Math.abs(p) >= 2;
      if (pctFilter === "abs5") return Math.abs(p) >= 5;
      if (pctFilter === "up1") return p >= 1;
      if (pctFilter === "down1") return p <= -1;
      return true;
    });
    // Sort: largest |move| first among available
    return [...list].sort((a, b) => {
      const ap = a.displayPct;
      const bp = b.displayPct;
      if (ap == null && bp == null) return a.symbol.localeCompare(b.symbol);
      if (ap == null) return 1;
      if (bp == null) return -1;
      return Math.abs(bp) - Math.abs(ap);
    });
  }, [enriched, coinFilter, pctFilter]);

  const summary = useMemo(() => {
    const usable = enriched.filter((r) => r.available && r.displayPct != null);
    const up = usable.filter((r) => (r.displayPct as number) > 0);
    const down = usable.filter((r) => (r.displayPct as number) < 0);
    const flat = usable.length - up.length - down.length;
    const avg =
      usable.length > 0
        ? usable.reduce((s, r) => s + (r.displayPct as number), 0) / usable.length
        : null;
    let flow: "Bullish lean" | "Bearish lean" | "Mixed / flat" = "Mixed / flat";
    if (usable.length >= 3) {
      const upShare = up.length / usable.length;
      if (upShare >= 0.6 || (avg != null && avg >= 0.35)) flow = "Bullish lean";
      else if (upShare <= 0.4 || (avg != null && avg <= -0.35)) flow = "Bearish lean";
    }
    return {
      total: enriched.length,
      available: enriched.filter((r) => r.available).length,
      up: up.length,
      down: down.length,
      flat,
      avg,
      flow,
    };
  }, [enriched]);

  const coinOptions = useMemo(() => {
    return [...enriched]
      .map((r) => ({ symbol: r.symbol, name: r.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [enriched]);

  const flowCls =
    summary.flow === "Bullish lean"
      ? "border-emerald-300 bg-emerald-50 text-emerald-950"
      : summary.flow === "Bearish lean"
        ? "border-rose-300 bg-rose-50 text-rose-950"
        : "border-slate-200 bg-slate-50 text-slate-800";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-2xl">
          <p className="text-sm text-slate-600">
            Live <span className="font-semibold">Bitget SPOT USDT</span> last prices for your tracked
            coins. Stored only in <span className="font-semibold">this browser</span> (localStorage) —
            not the database. Compare to the previous check for since-last-scan %, or use Bitget 24h %.
          </p>
          {fetchedAt && (
            <p className="mt-1 text-[11px] text-slate-500">
              Last fetch:{" "}
              {new Date(fetchedAt).toLocaleString(undefined, { timeZone: "Asia/Manila" })} Manila
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="rounded-md border border-indigo-500 bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          {loading ? "Fetching Bitget…" : "↻ Fetch Bitget prices"}
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Summary */}
      <div className={`rounded-xl border-2 px-4 py-3 shadow-sm ${flowCls}`}>
        <div className="text-xs font-extrabold uppercase tracking-wide opacity-80">Book snapshot</div>
        <h2 className="mt-0.5 text-base font-extrabold leading-snug">
          {summary.available === 0
            ? "No prices yet — click Fetch Bitget prices"
            : `${summary.up} coin${summary.up === 1 ? "" : "s"} up · ${summary.down} down${
                summary.flat ? ` · ${summary.flat} flat` : ""
              } · ${summary.flow}`}
        </h2>
        <p className="mt-1 text-[12px] font-medium opacity-90">
          {summary.available}/{summary.total} pairs found on Bitget
          {summary.avg != null ? ` · avg move ${formatPct(summary.avg)}` : ""}
          {pctMode === "since_check"
            ? " (vs last check in this browser)"
            : " (Bitget 24h change)"}
          . Not a trade signal — confirm on Spot.
        </p>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
        <label className="text-[11px] font-bold text-slate-600">
          % mode
          <select
            value={pctMode}
            onChange={(e) => setPctMode(e.target.value as "since_check" | "24h")}
            className="ml-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-900"
          >
            <option value="since_check">Since last check</option>
            <option value="24h">Bitget 24h</option>
          </select>
        </label>
        <label className="text-[11px] font-bold text-slate-600">
          % filter
          <select
            value={pctFilter}
            onChange={(e) => setPctFilter(e.target.value as PctFilter)}
            className="ml-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-900"
          >
            <option value="all">All</option>
            <option value="up">Up only</option>
            <option value="down">Down only</option>
            <option value="up1">Up ≥ 1%</option>
            <option value="down1">Down ≤ −1%</option>
            <option value="abs1">|move| ≥ 1%</option>
            <option value="abs2">|move| ≥ 2%</option>
            <option value="abs5">|move| ≥ 5%</option>
          </select>
        </label>
        <label className="text-[11px] font-bold text-slate-600">
          Coin
          <select
            value={coinFilter}
            onChange={(e) => setCoinFilter(e.target.value)}
            className="ml-1.5 max-w-[12rem] rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-900"
          >
            <option value="all">All coins</option>
            {coinOptions.map((c) => (
              <option key={c.symbol} value={c.symbol.toUpperCase()}>
                {c.name} ({c.symbol})
              </option>
            ))}
          </select>
        </label>
        <span className="text-[11px] text-slate-500 ml-auto">
          Showing {filtered.length}
          {filtered.length !== enriched.length ? ` / ${enriched.length}` : ""}
        </span>
      </div>

      {rows.length === 0 && !loading ? (
        <p className="text-sm text-slate-500 py-8 text-center">
          Click <span className="font-semibold">Fetch Bitget prices</span> to load tickers for your
          monitored list.
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filtered.map((r) => {
            const pct = r.displayPct;
            const up = pct != null && pct > 0;
            const down = pct != null && pct < 0;
            const borderCls = !r.available
              ? "border-slate-200 bg-slate-50"
              : up
                ? "border-teal-200 bg-teal-50/40"
                : down
                  ? "border-rose-200 bg-rose-50/40"
                  : "border-slate-200 bg-white";
            const pctCls = up
              ? "text-teal-700"
              : down
                ? "text-rose-700"
                : "text-slate-500";
            return (
              <div
                key={r.symbol}
                className={`rounded-xl border-2 p-3 shadow-sm ${borderCls}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-slate-900 truncate">
                      {r.name}{" "}
                      <span className="font-mono text-[10px] font-semibold text-slate-500">
                        {r.symbol}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400">{r.bitgetSymbol}</div>
                  </div>
                  <Link
                    href={`/chart?symbol=${encodeURIComponent(r.symbol)}`}
                    className="shrink-0 rounded-md bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-indigo-700"
                  >
                    Spot →
                  </Link>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <div className="font-semibold text-slate-500 uppercase tracking-wide text-[9px]">
                      Current
                    </div>
                    <div className="text-base font-extrabold tabular-nums text-slate-900">
                      {r.available ? formatUsd(r.lastPrice) : "Not on Bitget"}
                    </div>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-500 uppercase tracking-wide text-[9px]">
                      Last check
                    </div>
                    <div className="text-sm font-bold tabular-nums text-slate-700">
                      {r.prevPrice != null ? formatUsd(r.prevPrice) : "—"}
                    </div>
                  </div>
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100/80 pt-2">
                  <span className={`text-sm font-extrabold tabular-nums ${pctCls}`}>
                    {pct != null ? (
                      <>
                        {up ? "▲" : down ? "▼" : "•"} {formatPct(pct)}
                      </>
                    ) : (
                      "—"
                    )}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {pctMode === "since_check" ? "since last check" : "24h Bitget"}
                    {r.price24hPcnt != null && pctMode === "since_check" && (
                      <span className="ml-1 text-slate-400">
                        · 24h {formatPct(r.price24hPcnt)}
                      </span>
                    )}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
