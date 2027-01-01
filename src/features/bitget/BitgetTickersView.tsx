import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import BitgetFlowPanel from "./BitgetFlowPanel";
import BitgetMoversPanel from "./BitgetMoversPanel";
import BitgetBookPanel from "./BitgetBookPanel";
import BitgetCatalystPanel, { computeFlags } from "./BitgetCatalystPanel";
import BitgetSupport30Panel from "./BitgetSupport30Panel";
import BitgetSma20Panel from "./BitgetSma20Panel";
import BitgetPeerFlowPanel from "./BitgetPeerFlowPanel";
import BitgetSizePanel from "./BitgetSizePanel";
import { NO_BIAS, trendLine } from "@/lib/trendAge";
import BitgetSummaryPanel from "./BitgetSummaryPanel";
import CardSignal, { labelOf, withStreak, type SignalResult } from "./BitgetCardSignal";

const STORAGE_KEY = "bitget-tickers-v1";
const SIGNAL_KEY = "bitget-signals-v1";
// Order the "Run all" button works through, one after another to stay inside Bitget's rate limits
const STAGES = [["prices", "Prices & signals"], ["flow", "Buyers vs sellers"], ["movers", "15m movers"], ["book", "Order book"], ["news", "Catalysts"], ["support30", "30-day support"], ["sma20", "SMA20 touch"], ["peers", "Peer flow"], ["summary", "Run summary"]] as const;
const WHALE_KEY = "bitget-whale-v1";
type WhaleSet = { m15: number | null; h1: number | null; h4: number | null };
type Whale = { cur: WhaleSet & { at: number }; prev: WhaleSet | null };
const MONITOR_KEY = "bitget-monitor-v1";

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
  turnover24h?: number | null;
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
  | "down1"
  | "flat"
  | "sort_desc"
  | "rank"
  | "rank10"
  | "priority";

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
    localStorage.removeItem(STORAGE_KEY);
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
  const [pctMode, setPctMode] = useState<"since_check" | "24h" | "sup3d" | "rsi" | "sma">("since_check");
  const [signals, setSignals] = useState<Record<string, SignalResult>>({});
  const [monitored, setMonitored] = useState<string[]>([]);
  const [whale, setWhale] = useState<Whale | null>(null);
  const [fetchOpen, setFetchOpen] = useState(true);
  const [runStart, setRunStart] = useState<number | null>(null);
  const [stage, setStage] = useState<(typeof STAGES)[number][0] | "done" | null>(null);
  const [runRecap, setRunRecap] = useState<string[]>([]);
  const [dirFilter, setDirFilter] = useState<{ tf: string; dir: string } | null>(null);
  const [sideFilter, setSideFilter] = useState("all");
  const [scanning, setScanning] = useState<string | null>(null);
  const [scanStatus, setScanStatus] = useState("");
  const busy = useRef(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    try {
      localStorage.removeItem("bitget-archive-v1"); // archive feature removed
      setMonitored((JSON.parse(localStorage.getItem(MONITOR_KEY) || "[]") as string[]).filter((x) => /:(sup3d|rsi|sma)$/.test(x)));
      setSignals(JSON.parse(localStorage.getItem(SIGNAL_KEY) || "{}"));
      const savedWhale: Whale | null = JSON.parse(localStorage.getItem(WHALE_KEY) || "null");
      if (savedWhale && "m15" in savedWhale.cur) setWhale(savedWhale); // older saved format had no 15m or 1h
    } catch {
      /* ignore bad storage */
    }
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

      // One coin at a time to stay gentle on rate and time limits
      const next: Record<string, SignalResult> = {};
      let before: Record<string, SignalResult> = {};
      try {
        before = JSON.parse(localStorage.getItem(SIGNAL_KEY) || "{}");
      } catch {
        /* ignore bad storage */
      }
      for (const [i, c] of nextRows.entries()) {
        if (!c.available) continue;
        setScanning(c.symbol);
        setScanStatus(`Scanning signals ${i + 1} of ${nextRows.length}`);
        try {
          const r = await fetch(`/api/bitget-signals?symbol=${c.bitgetSymbol}`);
          const j = await r.json();
          if (!r.ok) throw new Error(j.error);
          const last = before[c.symbol]?.prev ?? before[c.symbol];
          next[c.symbol] = withStreak(j, last);
        } catch (e) {
          next[c.symbol] = { error: (e as Error).message, prev: before[c.symbol]?.prev ?? before[c.symbol] };
        }
        setSignals((old) => ({ ...old, [c.symbol]: next[c.symbol] }));
        await new Promise((done) => setTimeout(done, 250));
      }
      try {
        localStorage.removeItem(SIGNAL_KEY);
        localStorage.setItem(SIGNAL_KEY, JSON.stringify(next));
      } catch {
        /* quota / private mode */
      }
      setScanStatus("");
      setScanning(null);
      fetch("/api/bitget-mood").then((x) => x.json())
        .then((x: WhaleSet & { at: number }) => {
          let old: Whale | null = null;
          try {
            old = JSON.parse(localStorage.getItem(WHALE_KEY) || "null");
          } catch {
            /* ignore bad storage */
          }
          // Same server reading as before: keep the earlier comparison
          const next: Whale = old && old.cur.at === x.at ? old : { cur: x, prev: old && "m15" in old.cur ? { m15: old.cur.m15, h1: old.cur.h1, h4: old.cur.h4 } : null };
          try {
            localStorage.removeItem(WHALE_KEY);
            localStorage.setItem(WHALE_KEY, JSON.stringify(next));
          } catch {
            /* quota / private mode */
          }
          setWhale(next);
        })
        .catch(() => undefined); // keep the last saved reading
    } catch (e) {
      setError(`Fetch failed: ${(e as Error).message}. Showing older data, if any.`);
      setScanning(null);
      setScanStatus("");
    } finally {
      setLoading(false);
    }
  }, [rows, prevPrices]);

  const run = async () => {
    if (busy.current) return;
    busy.current = true;
    await refresh();
    busy.current = false;
  };

  const countMon = (t: string) => rows.filter((r) => monitored.includes(`${r.symbol}:${t}`)).length;
  // Is the monitored condition true right now?
  const isMet = (symbol: string, type: string, price: number | null) => {
    const t = signals[symbol]?.timeframes;
    if (type === "rsi") return (t?.["1H"]?.rsi ?? 99) <= 30;
    if (type === "sma") return !!t?.["1H"]?.smaUp;
    const d = t?.["3D"];
    return !!(d && price != null && price <= d.support + 0.5 * d.atr);
  };


  const buildRunRecap = (): string[] => {
    const lines: string[] = [];
    try {
      const notes = JSON.parse(localStorage.getItem("bitget-summary-v1") || "[]") as { lean?: string; ideas?: { name: string; side: string; kind?: string; group?: string; confirmed?: boolean }[] }[];
      const n = notes[0];
      if (n) {
        lines.push(`Market lean: ${n.lean ?? "n/a"}`);
        const ideas = n.ideas ?? [];
        const lean = ideas.filter((i) => i.kind === "lean" || (i.group || "").startsWith("lean"));
        const ham = ideas.filter((i) => i.kind === "hammer");
        if (lean.length) lines.push(`Trade ideas: ${lean.map((i) => `${i.name} ${i.side}`).join(", ")}`);
        else lines.push("Trade ideas: none passed the filters this run");
        if (ham.length) {
          const watch = ham.filter((i) => i.confirmed === false).length;
          const ready = ham.filter((i) => i.confirmed !== false).length;
          lines.push(`Candle patterns: ${ham.length} (${ready} armed/ready, ${watch} still on WATCH) — ${ham.map((i) => `${i.name} ${i.side}`).join(", ")}`);
        } else lines.push("Candle patterns: none");
      } else {
        lines.push("No summary note was written this run");
      }
    } catch {
      lines.push("Could not read the summary note");
    }
    try {
      const flags = computeFlags(rows, signals);
      const confirmed = flags.filter((f) => f.confirmed);
      if (confirmed.length) lines.push(`Confirmed catalysts: ${confirmed.map((f) => f.pair.replace(/USDT$/, "")).join(", ")}`);
      else lines.push("Confirmed catalysts: none");
    } catch {
      lines.push("Catalysts: could not read flags");
    }
    try {
      const s = JSON.parse(localStorage.getItem("bitget-support30-v1") || "null") as { rows?: { name: string; at?: boolean; near?: boolean; distPct?: number }[] } | null;
      const rows30 = s?.rows ?? [];
      const at = rows30.filter((r) => r.at);
      const near = rows30.filter((r) => r.near && !r.at);
      if (!rows30.length) lines.push("30-day support: no data (step may have failed)");
      else if (!at.length && !near.length) lines.push("30-day support: no coin at or near the 30-day low");
      else {
        if (at.length) lines.push(`30-day support — at: ${at.map((r) => r.name).join(", ")}`);
        if (near.length) lines.push(`30-day support — near: ${near.slice(0, 8).map((r) => r.name).join(", ")}${near.length > 8 ? "…" : ""}`);
      }
    } catch {
      lines.push("30-day support: could not read data");
    }
    try {
      const s = JSON.parse(localStorage.getItem("bitget-sma20-v1") || "null") as { rows?: { name: string; touching?: boolean; near?: boolean; smaUp?: boolean; distPct?: number }[] } | null;
      const rowsS = s?.rows ?? [];
      const touch = rowsS.filter((r) => r.touching);
      const near = rowsS.filter((r) => r.near && !r.touching);
      const rising = rowsS.filter((r) => r.smaUp);
      if (!rowsS.length) lines.push("SMA20 touch: none with price above SMA20 and close enough to touch");
      else {
        if (touch.length) lines.push(`SMA20 touching from above: ${touch.map((r) => r.name).join(", ")}`);
        if (near.length) lines.push(`SMA20 near from above: ${near.slice(0, 8).map((r) => r.name).join(", ")}${near.length > 8 ? "…" : ""}`);
        if (rising.length) lines.push(`SMA20 rising under price (more constructive): ${rising.slice(0, 8).map((r) => r.name).join(", ")}${rising.length > 8 ? "…" : ""}`);
      }
    } catch {
      lines.push("SMA20 touch: could not read data");
    }
    try {
      const s = JSON.parse(localStorage.getItem("bitget-peerflow-v1") || "null") as { groups?: { group: string; side: string; bull: number; bear: number; n: number }[] } | null;
      const gs = (s?.groups ?? []).filter((g) => ["btc", "eth", "l1", "ai", "defi", "payments", "meme"].includes(g.group));
      const decided = gs.filter((g) => g.side !== "mixed");
      if (!gs.length) lines.push("Peer flow: no group data");
      else if (!decided.length) lines.push("Peer flow: all groups mixed on 15m");
      else lines.push("Peer flow: " + decided.map((g) => `${g.group} ${g.side} (${g.bull}/${g.bear})`).join("; "));
    } catch {
      lines.push("Peer flow: could not read data");
    }
    return lines;
  };

  const advance = (from: (typeof STAGES)[number][0]) => setStage(STAGES[STAGES.findIndex(([k]) => k === from) + 1]?.[0] ?? null);

  const runAll = async () => {
    if (stage || loading) return;
    setRunStart(Date.now());
    setStage("prices");
    await run();
    setStage("flow");
  };
  const stageIndex = stage === "done" ? STAGES.length : STAGES.findIndex(([k]) => k === stage);

  const toggleMonitor = (symbol: string) => {
    const next = monitored.includes(symbol) ? monitored.filter((x) => x !== symbol) : [...monitored, symbol];
    setMonitored(next);
    try {
      localStorage.removeItem(MONITOR_KEY);
      localStorage.setItem(MONITOR_KEY, JSON.stringify(next));
    } catch {
      /* quota / private mode */
    }
  };

  const clearFilters = () => {
    setPctFilter("all");
    setCoinFilter("all");
    setSideFilter("all");
    setDirFilter(null);
    setPctMode("since_check");
  };

  const showGroup = (f: "up" | "down" | "flat") => {
    if (pctFilter === f) return setPctFilter("all"); // tap again to show everything
    clearFilters();
    if (pctMode === "24h") setPctMode("24h");
    setPctFilter(f);
  };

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
        pctMode !== "24h" && sincePct != null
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

  const matches = (symbol: string, v: string) =>
    v === "RSI_OVERSOLD"
        ? (signals[symbol]?.timeframes?.["1H"]?.rsi ?? 99) <= 30
        : v === "SMA_UP"
          ? !!signals[symbol]?.timeframes?.["1H"]?.smaUp
          : labelOf(signals[symbol]) === v;

  const filtered = useMemo(() => {
    let list = enriched;
    if (coinFilter !== "all") {
      list = list.filter((r) => r.symbol.toUpperCase() === coinFilter);
    }
    if (pctMode !== "since_check" && pctMode !== "24h") list = list.filter((r) => monitored.includes(`${r.symbol}:${pctMode}`));
    if (dirFilter) list = list.filter((r) => !NO_BIAS.has(r.bitgetSymbol) && signals[r.symbol]?.timeframes?.[dirFilter.tf as "1H"]?.direction === dirFilter.dir);
    if (sideFilter !== "all") list = list.filter((r) => matches(r.symbol, sideFilter));
    list = list.filter((r) => {
      const p = r.displayPct;
      if (pctFilter === "all" || pctFilter === "sort_desc" || pctFilter === "rank" || pctFilter === "rank10" || pctFilter === "priority") return true;
      if (p == null) return false;
      if (pctFilter === "flat") return p === 0;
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
      return pctFilter === "sort_desc" ? bp - ap : Math.abs(bp) - Math.abs(ap);
    });
  }, [enriched, coinFilter, pctFilter, pctMode, monitored, sideFilter, dirFilter, signals]);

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

  // Market mood from candle direction across all coins (1H, 4H, 1D), 24h breadth, and BTC as an anchor
  const mood = (() => {
    const breadth = (tf: "15m" | "1H" | "4H" | "1D") => {
      let bull = 0, bear = 0, n = 0;
      for (const r of rows) {
        if (NO_BIAS.has(r.bitgetSymbol)) continue;
        const d = signals[r.symbol]?.timeframes?.[tf]?.direction;
        if (!d) continue;
        n++;
        if (d === "Bullish") bull++;
        else if (d === "Bearish") bear++;
      }
      return { bull, bear, n, score: n ? (bull - bear) / n : 0 };
    };
    const [m15, h1, h4, d1] = [breadth("15m"), breadth("1H"), breadth("4H"), breadth("1D")];
    if (!h1.n) {
      const label = summary.flow === "Bullish lean" ? "Bullish" : summary.flow === "Bearish lean" ? "Bearish" : "Mixed";
      return { label, lines: ["Price moves only. Scan signals for a full read."], frames: [] as { tf: string; bull: number; bear: number; mixed: number }[], btc: [] as string[] };
    }
    const priced = rows.filter((r) => r.price24hPcnt != null && !NO_BIAS.has(r.bitgetSymbol));
    const b24 = priced.length ? priced.reduce((sum, r) => sum + Math.sign(r.price24hPcnt as number), 0) / priced.length : 0;
    const btc = rows.find((r) => r.symbol === "BTCPHP");
    const btcDir = (tf: "4H" | "1D") => signals[btc?.symbol ?? ""]?.timeframes?.[tf]?.direction ?? "n/a";
    const anchor = btcDir("4H") === "Bullish" && btcDir("1D") === "Bullish" ? 0.15 : btcDir("4H") === "Bearish" && btcDir("1D") === "Bearish" ? -0.15 : 0;
    const score = (b24 + h1.score + h4.score + d1.score) / 4 + anchor;
    return {
      label: score >= 0.2 ? "Bullish" : score <= -0.2 ? "Bearish" : "Mixed",
      lines: [] as string[],
      frames: [m15, h1, h4, d1].map((x, i) => ({ tf: ["15m", "1H", "4H", "1D"][i], bull: x.bull, bear: x.bear, mixed: x.n - x.bull - x.bear })),
      btc: [btcDir("4H"), btcDir("1D")],
    };
  })();
  const whaleText = (n: number | null | undefined) => (n == null ? "n/a" : `net ${n >= 0 ? "buying" : "selling"} ${Math.abs(n).toFixed(1)}%`);

  const btcRow = rows.find((r) => r.bitgetSymbol === "BTCUSDT");
  const btcTrend = trendLine("1H", btcRow ? signals[btcRow.symbol]?.timeframes?.["1H"] : null);

  const flowCls = "border-slate-200 bg-slate-50 text-slate-800"; // card stays neutral; only the Market text is colored

  const failed = rows.filter((r) => r.available && (!signals[r.symbol] || signals[r.symbol].error));
  const missing = rows.filter((r) => !r.available);

  const countFor = (v: string) =>
    v === "all"
      ? rows.length
      : rows.filter((r) => matches(r.symbol, v)).length;

  // 15m labels can change first; use the oldest scanned coin
  const scanned = rows.flatMap((r) => signals[r.symbol]?.timeframes?.["15m"]?.candleTs ?? []);
  const nextAt = scanned.length ? Math.min(...scanned) + 2 * 9e5 : null;
  const nextScan =
    nextAt == null
      ? "Scan to get labels"
      : now >= nextAt
        ? "New 15m candle: scan now to revalidate"
        : `Scan again after ${new Date(nextAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} (${Math.ceil((nextAt - now) / 60_000)} min)`;

  // Average hourly range as % of price; the 5 widest are highlighted
  function swing(symbol: string) {
    const h = signals[symbol]?.timeframes?.["1H"];
    return h?.atr && h.close ? (h.atr / h.close) * 100 : 0;
  }
  // Priority: across the 15m, 1H and 4H labels, a ready LONG/SHORT first, then the nearest check price
  const checkFor = (symbol: string, price: number | null) => {
    const s = signals[symbol];
    if (!s || s.error || !price) return null;
    const frames = [["15m", s.m15], ["1H", s], ["4H", s.h4]] as const;
    let best: { tf: string; label: string; at?: number; away: number } | null = null;
    for (const [tf, x] of frames) {
      const label = labelOf(x);
      const ready = label === "LONG" || label === "SHORT";
      const at = x?.watch?.price;
      if (!ready && !at) continue;
      const away = ready ? 0 : Math.abs(at! / price - 1) * 100;
      if (!best || away < best.away) best = { tf, label, at: ready ? undefined : at, away };
    }
    return best;
  };
  const checks = rows.flatMap((r) => {
    const c = checkFor(r.symbol, r.lastPrice);
    return c ? [{ symbol: r.symbol, ...c }] : [];
  }).sort((a, b) => a.away - b.away);
  const checkOf = (symbol: string) => checks.findIndex((c) => c.symbol === symbol);

  // Overall rank from Bitget data: 60% hourly swing, 40% 24h traded value
  const eligible = rows.filter((r) => swing(r.symbol) > 0);
  const order = (value: (r: (typeof eligible)[number]) => number) =>
    [...eligible].sort((a, b) => value(b) - value(a)).map((r) => r.symbol);
  const bySwing = order((r) => swing(r.symbol));
  const byValue = order((r) => r.turnover24h ?? 0);
  const points = (x: string) => 0.6 * bySwing.indexOf(x) + 0.4 * byValue.indexOf(x);
  const ranked = [...bySwing].sort((a, b) => points(a) - points(b));

  return (
    <div className="flex flex-col gap-4">
      {stage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-labelledby="run-all-title">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-slate-300 bg-white p-4 shadow-xl">
            {stage === "done" ? (
              <>
                <h2 id="run-all-title" className="text-base font-bold text-slate-900">Run all complete</h2>
                <p className="mt-1 text-xs text-slate-500">Short scan summary — close when you have read it.</p>
                <ul className="mt-3 list-disc space-y-1.5 pl-4 text-sm text-slate-800">
                  {(runRecap.length ? runRecap : ["No summary details available."]).map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => { setStage(null); setRunRecap([]); setRunStart(null); }}
                  className="mt-4 w-full rounded-md bg-indigo-600 px-3 py-2 text-sm font-bold text-white hover:bg-indigo-700"
                >
                  Close
                </button>
              </>
            ) : (
              <>
                <h2 id="run-all-title" className="text-base font-bold text-slate-900">Run all in progress</h2>
                <p className="mt-1 text-xs text-slate-500">Steps run one after another to stay inside Bitget rate limits. Keep this tab open until finished.</p>
                <ol className="mt-3 flex flex-col gap-2">
                  {STAGES.map(([key, label], i) => {
                    const done = stageIndex > i;
                    const running = stageIndex === i;
                    return (
                      <li
                        key={key}
                        className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                          done ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                            : running ? "border-indigo-400 bg-indigo-50 text-indigo-900"
                            : "border-slate-200 bg-slate-50 text-slate-500"
                        }`}
                      >
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold">
                          {done ? "✓" : running ? (
                            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" aria-hidden />
                          ) : (
                            i + 1
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="font-bold">{label}</span>
                          <span className="ml-2 text-[11px] font-medium uppercase tracking-wide">
                            {done ? "done" : running ? "running" : "waiting"}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ol>
                <p className="mt-3 text-[11px] text-slate-500">
                  Step {Math.max(1, stageIndex + 1)} of {STAGES.length}
                  {stageIndex >= 0 && stageIndex < STAGES.length ? `: ${STAGES[stageIndex][1]}` : ""}. About 5 minutes total.
                </p>
              </>
            )}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Bitget prices</h1>
          <p className="mt-1 text-sm text-gray-500">Quick USD last prices from Bitget for your monitored list. Browser-only history, no DB writes.</p>
        </div>
        <div className="flex w-full flex-col gap-1 sm:w-auto sm:items-end">
          <button type="button" disabled={!!stage || loading} onClick={() => void runAll()} className="w-full rounded-md border border-indigo-500 bg-indigo-600 px-4 py-3 text-sm font-bold text-white disabled:opacity-60 sm:w-auto sm:px-3 sm:py-2 sm:text-xs">
            {stage === "done" ? "Run all complete" : stage ? `Step ${stageIndex + 1} of ${STAGES.length}: ${STAGES[stageIndex]?.[1] ?? "…"}…` : "▶ Run all"}
          </button>
          {!stage && <span className="text-[11px] text-slate-500 sm:max-w-[16rem] sm:text-right sm:text-[10px]">Runs every fetch below, one after another (about 5 minutes), then writes the summary note. The size calculator is not included.</span>}
        </div>
      </div>
      {!loading && rows.length > 0 && (failed.length > 0 || missing.length > 0) && (
        <div role="alert" className="rounded-md border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900">
          <p className="font-bold">Scan incomplete: {failed.length + missing.length} of {rows.length} coins have no signal</p>
          {failed.length > 0 && <p>Failed or not scanned: {failed.map((r) => r.name).join(", ")}. Fetch again to retry.</p>}
          {missing.length > 0 && <p>No Bitget price: {missing.map((r) => r.name).join(", ")}.</p>}
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-2xl">
          {fetchedAt && (
            <p className="mt-1 text-[11px] text-slate-500">
              Last fetch:{" "}
              {new Date(fetchedAt).toLocaleString(undefined, { timeZone: "Asia/Manila" })} Manila
            </p>
          )}
        </div>
      </div>

      <BitgetFlowPanel coins={rows.filter((r) => r.available).map((r) => ({ name: r.name, symbol: r.bitgetSymbol }))} autoRun={stage === "flow"} onAutoDone={() => advance("flow")} />

      <BitgetMoversPanel coins={rows.filter((r) => r.available).map((r) => ({ name: r.name, symbol: r.bitgetSymbol }))} autoRun={stage === "movers"} onAutoDone={() => advance("movers")} />


      <BitgetBookPanel coins={rows.filter((r) => r.available).map((r) => ({ name: r.name, symbol: r.bitgetSymbol }))} autoRun={stage === "book"} onAutoDone={() => advance("book")} />

      <BitgetCatalystPanel rows={rows} signals={signals} autoRun={stage === "news"} onAutoDone={() => advance("news")} />

      <BitgetSupport30Panel coins={rows.filter((r) => r.available).map((r) => ({ name: r.name, symbol: r.bitgetSymbol }))} autoRun={stage === "support30"} onAutoDone={() => advance("support30")} />

      <BitgetSma20Panel coins={rows.filter((r) => r.available).map((r) => ({ name: r.name, symbol: r.symbol, lastPrice: r.lastPrice }))} signals={signals} autoRun={stage === "sma20"} onAutoDone={() => advance("sma20")} />

      <BitgetPeerFlowPanel coins={rows.filter((r) => r.available).map((r) => ({ name: r.name, symbol: r.symbol }))} signals={signals} autoRun={stage === "peers"} onAutoDone={() => advance("peers")} />

      <BitgetSummaryPanel rows={rows} signals={signals} mood={{ label: mood.label, frames: mood.frames }} whale={whale ? { m15: whale.cur.m15, h1: whale.cur.h1, at: whale.cur.at } : null} pricesAt={fetchedAt ? Date.parse(fetchedAt) : null} since={stage ? runStart ?? undefined : undefined} autoRun={stage === "summary"} onAutoDone={() => {
        setRunRecap(buildRunRecap());
        setStage("done");
      }} />

      <BitgetSizePanel coins={rows.filter((r) => r.available).map((r) => ({ name: r.name, price: r.lastPrice, atr: signals[r.symbol]?.timeframes?.["1H"]?.atr ?? null, candle: signals[r.symbol]?.timeframes?.["1H"]?.high != null ? { high: signals[r.symbol].timeframes!["1H"]!.high, low: signals[r.symbol].timeframes!["1H"]!.low } : null }))} />

      <section className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
        <div className="flex items-center gap-2 px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">Prices & signals</h2>
              {loading ? (
                <span className="truncate text-[11px] font-medium text-indigo-600">{scanStatus || "fetching…"}</span>
              ) : fetchedAt ? (
                <span className="truncate text-[11px] text-slate-500">
                  {rows.filter((r) => r.available).length} coins · {new Date(fetchedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                </span>
              ) : (
                <span className="text-[11px] text-slate-400">Bitget SPOT USDT</span>
              )}
            </div>
          </div>
          <button
            type="button"
            aria-expanded={fetchOpen}
            aria-label={fetchOpen ? "Collapse prices and signals" : "Expand prices and signals"}
            onClick={() => setFetchOpen(!fetchOpen)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
          >
            <span className="text-sm leading-none" aria-hidden>{fetchOpen ? "▲" : "▼"}</span>
          </button>
        </div>
        {fetchOpen && (
          <div className="flex flex-col gap-4 border-t border-slate-100 px-3 pb-3 pt-2">
            <div className="flex flex-col items-start gap-2">
            <button
              type="button"
              onClick={() => void run()}
              disabled={loading}
              className="rounded-md border border-slate-400 px-3 py-1 font-bold disabled:opacity-50"
            >
              {loading ? scanStatus || "Fetching Bitget…" : "↻ Fetch prices and signals"}
            </button>
            {!loading && <span className="text-xs font-bold text-indigo-700">{nextScan}</span>}
            </div>

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Summary */}
      <div className={`rounded-xl border-2 px-4 py-3 shadow-sm ${flowCls}`}>
        <div className="text-xs font-extrabold uppercase tracking-wide opacity-80">Book snapshot</div>
        <div className="mt-1 flex flex-wrap gap-2">
          {([
            ["up", `${summary.up} up`],
            ["down", `${summary.down} down`],
            ["flat", `${summary.flat} flat`],
          ] as const).map(([f, text]) => (
            <button
              key={f}
              type="button"
              aria-pressed={pctFilter === f}
              onClick={() => showGroup(f)}
              className={`cursor-pointer rounded-md border px-3 py-1 text-sm font-extrabold ${pctFilter === f ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-800"}`}
            >
              {text}
            </button>
          ))}
          <span className={`self-center text-sm font-extrabold uppercase ${mood.label === "Bullish" ? "text-emerald-700" : mood.label === "Bearish" ? "text-rose-700" : "text-slate-700"}`}>Market: {mood.label}</span>
        </div>
        <ul className="mt-1 space-y-0.5 text-[12px] font-medium opacity-90">
          <li>{summary.available}/{summary.total} pairs found on Bitget. XAUT, a gold token, is left out of the market lines below but still shown in the cards and trade ideas.</li>
          {mood.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
          {mood.frames.filter((f) => f.tf !== "1D").map((f) => {
            const dirButton = (dir: string, n: number, word: string, hot?: boolean) => {
              const on = dirFilter?.tf === f.tf && dirFilter.dir === dir;
              return (
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => setDirFilter(on ? null : { tf: f.tf, dir })}
                  className={`cursor-pointer rounded px-1 underline decoration-dotted ${hot && n > 0 ? "font-bold text-rose-700" : ""} ${on ? "bg-white ring-2 ring-indigo-500" : ""}`}
                >
                  {n} {word}
                </button>
              );
            };
            return (
              <li key={f.tf}>
                {f.tf}: {dirButton("Bullish", f.bull, "bullish")} / {dirButton("Bearish", f.bear, "bearish", true)} / {dirButton("Mixed", f.mixed, "mixed")}
              </li>
            );
          })}
          {btcTrend && <li>BTC trend: {btcTrend.short}</li>}
          {whale && ([["m15", "15m"], ["h1", "1h"], ["h4", "4h"]] as const).map(([k, name]) => {
            const net = whale.cur[k];
            const prev = whale.prev?.[k];
            const d = net != null && prev != null ? net - prev : null;
            return (
              <li key={k} className="text-slate-900">
                BTC whale flow {name}:{" "}
                {net == null ? (
                  "n/a"
                ) : (
                  <>
                    <span className="font-bold text-emerald-700">buying {((100 + net) / 2).toFixed(1)}%</span> /{" "}
                    <span className="font-bold text-rose-700">selling {((100 - net) / 2).toFixed(1)}%</span> ({whaleText(net)}
                    {d != null && (
                      <>
                        ,{" "}
                        <span className={Math.abs(d) < 0.05 ? "" : d > 0 ? "font-bold text-emerald-700" : "font-bold text-rose-700"}>
                          {Math.abs(d) < 0.05 ? "no change" : `${d > 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(1)} pts vs last check`}
                        </span>
                      </>
                    )}
                    )
                  </>
                )}
              </li>
            );
          })}
          <li>Not a trade signal. Tap up, down, flat or any bullish, bearish or mixed count to list those coins; tap again to clear.</li>
        </ul>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
        <label className="text-[11px] font-bold text-slate-600">
          % mode
          <select
            value={pctMode}
            onChange={(e) => setPctMode(e.target.value as "since_check" | "24h" | "sup3d" | "rsi" | "sma")}
            className="ml-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-900"
          >
            <option value="since_check">Since last check</option>
            <option value="24h">Bitget 24h</option>
            <option value="sup3d">3D Support monitor ({countMon("sup3d")})</option>
            <option value="rsi">RSI Oversold monitor ({countMon("rsi")})</option>
            <option value="sma">SMA Up monitor ({countMon("sma")})</option>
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
            <option value="priority">Check first (priority)</option>
            <option value="rank">Best to trade (rank)</option>
            <option value="rank10">Top 10 by rank only</option>
            <option value="sort_desc">Biggest to smallest</option>
            <option value="up">Up only</option>
            <option value="down">Down only</option>
            <option value="flat">Flat only</option>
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
        <label className="text-xs text-slate-600">
          Signal{" "}
          <select value={sideFilter} onChange={(e) => setSideFilter(e.target.value)} className="rounded-md border border-slate-300 px-2 py-1 text-xs">
            <option value="all">All ({countFor("all")})</option>
            <option value="LONG">LONG ({countFor("LONG")})</option>
            <option value="SHORT">SHORT ({countFor("SHORT")})</option>
            <option value="MONITOR LONG">MONITOR LONG ({countFor("MONITOR LONG")})</option>
            <option value="MONITOR SHORT">MONITOR SHORT ({countFor("MONITOR SHORT")})</option>
            <option value="WAIT">WAIT ({countFor("WAIT")})</option>
          </select>
        </label>
        <button type="button" onClick={clearFilters} className="rounded-md border border-slate-300 px-2 py-1 text-xs font-bold text-slate-700">
          Clear filters
        </button>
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
          {(pctFilter === "priority" ? [...filtered].sort((a, b) => ((checkOf(a.symbol) + 1) || 999) - ((checkOf(b.symbol) + 1) || 999)) : (pctFilter === "rank" || pctFilter === "rank10") ? [...filtered].sort((a, b) => ((ranked.indexOf(a.symbol) + 1) || 999) - ((ranked.indexOf(b.symbol) + 1) || 999)) : filtered).slice(0, pctFilter === "rank10" ? 10 : undefined).map((r) => {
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
                className={`rounded-xl border p-3 shadow-sm ${ranked.indexOf(r.symbol) >= 0 && ranked.indexOf(r.symbol) < 5 ? `${borderCls.replace(/\bborder-\S+/g, "")} border-purple-500` : borderCls}`}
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
                  <span className="text-xs font-semibold text-teal-700">
                    {pctMode !== "24h" ? "since last check" : "24h Bitget"}
                    {r.price24hPcnt != null && pctMode !== "24h" && (
                      <span className={`ml-1 ${r.price24hPcnt < 0 ? "font-bold text-rose-600" : "text-teal-700"}`}>
                        · 24h {formatPct(r.price24hPcnt)}
                      </span>
                    )}
                  </span>
                </div>

                <CardSignal s={signals[r.symbol]} loading={scanning === r.symbol}
                />
                <div className="mt-2 grid grid-cols-3 gap-1">
                  {([["sup3d", "3D Support"], ["rsi", "RSI Oversold"], ["sma", "SMA Up"]] as const).map(([k, text]) => {
                    const on = monitored.includes(`${r.symbol}:${k}`);
                    const met = on && isMet(r.symbol, k, r.lastPrice);
                    const tone = {
                      sup3d: { off: "border-sky-300 bg-white text-sky-700", on: "border-sky-600 bg-sky-100 text-sky-900", met: "border-sky-700 bg-sky-600 text-white" },
                      rsi: { off: "border-violet-300 bg-white text-violet-700", on: "border-violet-600 bg-violet-100 text-violet-900", met: "border-violet-700 bg-violet-600 text-white" },
                      sma: { off: "border-amber-300 bg-white text-amber-700", on: "border-amber-600 bg-amber-100 text-amber-900", met: "border-amber-600 bg-amber-500 text-white" },
                    }[k];
                    return (
                      <button key={k} type="button" aria-pressed={on} onClick={() => toggleMonitor(`${r.symbol}:${k}`)} className={`rounded-md border px-1 py-1 text-[10px] font-bold ${met ? tone.met : on ? tone.on : tone.off}`}>
                        {met ? "✓ " : ""}{text}
                      </button>
                    );
                  })}
                </div>
                {monitored.includes(`${r.symbol}:sup3d`) && signals[r.symbol]?.timeframes?.["3D"] && r.lastPrice != null && (
                  <p className="mt-1 text-[11px] text-slate-600">
                    3D support {signals[r.symbol].timeframes!["3D"]!.support.toLocaleString(undefined, { maximumSignificantDigits: 5 })} USDT ({((r.lastPrice / signals[r.symbol].timeframes!["3D"]!.support - 1) * 100).toFixed(1)}% above)
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
          </div>
        )}
      </section>
    </div>
  );
}
