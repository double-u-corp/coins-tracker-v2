import { useCallback, useEffect, useMemo, useState } from "react";
import { readPollCache, writePollCache } from "@/lib/pollWindowCache";
import { useRouter } from "next/router";
import { useAuth } from "@/features/auth/useAuth";
import { chartBucketKey } from "@/lib/chartBucket";
import type { CoinSummary, ChartPoint } from "@/validators/recordSchema";
import type { JournalEntryView } from "@/validators/journalSchema";

export interface Transaction {
  id: number;
  symbol: string;
  name: string;
  type: "buy" | "sell";
  phpAmount: number;
  price: number;
  coinAmount: number;
  isManual: boolean;
  transactedAt: string;
}

export interface PortfolioItem {
  symbol: string;
  name: string;
  holdings: number;
  spent: number;
  sold: number;
  currentPrice: number;
  currentValue: number;
  gainLoss: number;
}

export interface CoinOption {
  symbol: string;
  name: string;
  currentPrice?: number | null;
}

export type ChartRange = "1m" | "3m" | "6m" | "1y" | "3y";

const RANGE_MONTHS_MAP: Record<ChartRange, number> = {
  "1m": 1,
  "3m": 3,
  "6m": 6,
  "1y": 12,
  "3y": 36,
};

export function useChartLogic() {
  const router = useRouter();
  const { authenticated } = useAuth();

  const [coinOptions, setCoinOptions] = useState<CoinOption[]>([]);
  const [allCoins, setAllCoins] = useState<CoinSummary[]>([]);
  const [symbol, setSymbol] = useState("");
  const [hasAppliedInitialSymbol, setHasAppliedInitialSymbol] = useState(false);
  const [range, setRange] = useState<ChartRange>("1y");

  const [points, setPoints] = useState<ChartPoint[]>([]);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState<string | null>(null);

  // Intraday series used specifically for swing structure / entry ladder in
  // TradingInsightCard, so this view matches the Morning Scan's confluence
  // read for the same coin instead of silently falling back to daily-only
  // swing detection. Best-effort: null on failure, no error surfaced —
  // Technicals.tsx already falls back to daily bars when this is absent.
  const [intradayPoints, setIntradayPoints] = useState<ChartPoint[] | null>(null);

  // Fixed ≥1y daily series for confluence only — must match Watchlist Scan (SCAN_YEARS=1.00)
  // so bias does not change when the user switches chart range (1m/3m/…).
  const [confluencePoints, setConfluencePoints] = useState<ChartPoint[]>([]);

  const [entries, setEntries] = useState<JournalEntryView[]>([]);
  const [journalLoading, setJournalLoading] = useState(false);
  const [journalError, setJournalError] = useState<string | null>(null);

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [portfolio, setPortfolio] = useState<PortfolioItem[]>([]);
  const [txLoading, setTxLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/coins")
      .then((res) => res.json())
      .then((data: { coins: CoinSummary[] }) => {
        if (!cancelled) {
          setAllCoins(data.coins);
          // Hide paused (trackingEnabled=false) from Spot dropdown — Manage still lists them
          const active = data.coins.filter(
            (c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false
          );
          setCoinOptions(
            active.map((c) => ({
              symbol: c.symbol,
              name: c.name,
              currentPrice: c.currentPrice,
            }))
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (hasAppliedInitialSymbol) return;
    if (!router.isReady) return;
    if (coinOptions.length === 0) return;

    const queriedSymbol =
      typeof router.query.symbol === "string" ? router.query.symbol.toUpperCase() : "";
    const matched = coinOptions.find((c) => c.symbol === queriedSymbol);

    setSymbol(matched?.symbol ?? "");
    setHasAppliedInitialSymbol(true);
  }, [router.isReady, router.query.symbol, coinOptions, hasAppliedInitialSymbol]);

  const rangeStart = useMemo(() => {
    const d = new Date();
    const months = RANGE_MONTHS_MAP[range] ?? 12;
    d.setMonth(d.getMonth() - months);
    return d;
  }, [range]);

  const loadChart = useCallback(() => {
    if (!symbol) return;
    setChartLoading(true);
    setChartError(null);

    const months = RANGE_MONTHS_MAP[range] ?? 12;
    const yearsParam = (months / 12).toFixed(2);
    const cacheKey = `spot:daily:${symbol}:y${yearsParam}`;

    const cached = readPollCache<ChartPoint[]>(cacheKey);
    if (cached && cached.length > 0) {
      setPoints(cached);
      setChartLoading(false);
      return;
    }

    fetch(`/api/coins?type=chart&symbol=${symbol}&years=${yearsParam}&granularity=daily`)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load chart data (${res.status})`);
        return res.json();
      })
      .then((data: { points: ChartPoint[] }) => {
        const pts = data.points || [];
        if (pts.length > 0) writePollCache(cacheKey, pts);
        setPoints(pts);
      })
      .catch((err) => setChartError((err as Error).message))
      .finally(() => setChartLoading(false));
  }, [symbol, range]);

  // 336 hours (14 days) matches useCoinScanner's Morning Scan window exactly
  // — both views need to agree on swing structure for the same coin, so
  // they use the identical lookback, not just the same endpoint.
  const loadIntradayChart = useCallback(() => {
    if (!symbol) {
      setIntradayPoints(null);
      return;
    }
    const cacheKey = `spot:3h:336:${symbol}`;
    const cached = readPollCache<ChartPoint[]>(cacheKey);
    if (cached && cached.length > 0) {
      setIntradayPoints(cached);
      return;
    }
    fetch(`/api/coins?type=chart&symbol=${symbol}&granularity=3h&hours=336`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { points: ChartPoint[] } | null) => {
        const pts = data?.points?.length ? data.points : null;
        if (pts && pts.length > 0) writePollCache(cacheKey, pts);
        setIntradayPoints(pts);
      })
      .catch(() => setIntradayPoints(null));
  }, [symbol]);

  const loadJournal = useCallback(() => {
    setJournalLoading(true);
    setJournalError(null);
    const from = rangeStart.toISOString().slice(0, 10);
    fetch(`/api/journal?symbol=${symbol}&from=${from}`)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load journal (${res.status})`);
        return res.json();
      })
      .then((data: { entries: JournalEntryView[] }) => {
        // When a coin symbol is active, return entries for that coin.
        // When symbol is empty (""), return only general entries (!e.symbol).
        const filteredEntries = data.entries.filter((e) =>
          symbol ? e.symbol === symbol : !e.symbol
        );
        setEntries(filteredEntries);
      })
      .catch((err) => setJournalError((err as Error).message))
      .finally(() => setJournalLoading(false));
  }, [symbol, rangeStart]);

  const loadTransactions = useCallback(() => {
    setTxLoading(true);
    fetch("/api/transactions")
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load transactions (${res.status})`);
        return res.json();
      })
      .then((data) => {
        setTransactions(data.transactions || []);
        
        // Rebuild portfolio from transaction replay (source of truth for open bags).
        // Avoids stale API holdings after a full sell (e.g. TRUMP still showing 75.815).
        const rawPortfolio: PortfolioItem[] = data.portfolio || [];
        const txs: Transaction[] = data.transactions || [];
        const EPS = 1e-8;

        const sorted = [...txs].sort(
          (a, b) =>
            new Date(a.transactedAt || 0).getTime() - new Date(b.transactedAt || 0).getTime()
        );

        const coinMap = new Map<string, { bought: number; sold: number; units: number }>();
        for (const tx of sorted) {
          if (!tx.symbol || tx.symbol === "PHP") continue;
          if (!coinMap.has(tx.symbol)) coinMap.set(tx.symbol, { bought: 0, sold: 0, units: 0 });
          const stats = coinMap.get(tx.symbol)!;
          const php = Number(tx.phpAmount) || 0;
          const coins = Number(tx.coinAmount) || 0;
          if (tx.type === "buy") {
            stats.bought += php;
            stats.units += coins;
          } else if (tx.type === "sell") {
            stats.sold += php;
            stats.units -= coins;
          }
          if (Math.abs(stats.units) < EPS) stats.units = 0;
          if (stats.units < 0) stats.units = 0;
        }

        const adjustedPortfolio = rawPortfolio.map((p) => {
          const stats = coinMap.get(p.symbol);
          const bought = stats ? stats.bought : 0;
          const sold = stats ? stats.sold : 0;
          const units = stats ? stats.units : Number(p.holdings) || 0;
          // Open cost basis only while coins remain; fully sold → 0 open spent
          const netSpent = units > EPS ? Math.max(0, bought - sold) : 0;
          const price = Number(p.currentPrice) || 0;
          const val = units > EPS && price > 0 ? units * price : 0;
          return {
            ...p,
            holdings: units > EPS ? units : 0,
            spent: netSpent,
            sold,
            currentValue: val,
            gainLoss: val - netSpent,
          };
        });

        setPortfolio(adjustedPortfolio);
      })
      .catch((err) => console.error(err))
      .finally(() => setTxLoading(false));
  }, []);

  useEffect(() => {
    loadChart();
  }, [loadChart]);


  // Same window as useCoinScanner SCAN_YEARS — SMA200 / macro need real bar count in the array
  const loadConfluenceDaily = useCallback(() => {
    if (!symbol) {
      setConfluencePoints([]);
      return;
    }
    const cacheKey = `spot:daily:${symbol}:y1.00`;
    const cached = readPollCache<ChartPoint[]>(cacheKey);
    if (cached && cached.length > 0) {
      setConfluencePoints(cached);
      return;
    }
    fetch(`/api/coins?type=chart&symbol=${symbol}&years=1.00&granularity=daily`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { points: ChartPoint[] } | null) => {
        const pts = data?.points?.length ? data.points : [];
        if (pts.length > 0) writePollCache(cacheKey, pts);
        setConfluencePoints(pts);
      })
      .catch(() => setConfluencePoints([]));
  }, [symbol]);

  useEffect(() => {
    loadIntradayChart();
  }, [loadIntradayChart]);

  useEffect(() => {
    loadConfluenceDaily();
  }, [loadConfluenceDaily]);

  useEffect(() => {
    loadJournal();
  }, [loadJournal]);

  useEffect(() => {
    loadTransactions();
  }, [loadTransactions]);

  const journalLabelsInView = useMemo(() => {
    const labels = new Set<string>();
    for (const entry of entries) {
      const { label } = chartBucketKey(new Date(entry.entryDate), "daily");
      if (points.some((p) => p.label === label)) labels.add(label);
    }
    return labels;
  }, [entries, points]);

  async function addJournalEntry(input: {
    symbol: string | null;
    entryDate: string;
    title: string;
    notes: string;
  }) {
    const res = await fetch("/api/journal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(
        (errData as { error?: string; message?: string }).error ||
          (errData as { message?: string }).message ||
          "Failed to save journal entry"
      );
    }
    loadJournal();
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("coin-watch-refresh"));
    }
  }

  async function updateJournalEntry(id: number, input: { title?: string; notes?: string }) {
     const res = await fetch("/api/journal", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, ...input }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || errData.message || "Failed to update entry");
    }
    loadJournal();
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("coin-watch-refresh"));
    }
  }


  async function deleteJournalEntry(id: number) {
    const res = await fetch("/api/journal", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) throw new Error("Failed to delete journal entry");
    loadJournal();
  }

  return {
    coinOptions,
    allCoins,
    symbol,
    setSymbol,
    range,
    setRange,
    points,
    chartLoading,
    chartError,
    intradayPoints,
    confluencePoints,
    entries,
    journalLoading,
    journalError,
    journalLabelsInView,
    addJournalEntry,
    deleteJournalEntry,
    updateJournalEntry,
    authenticated,
    transactions,
    portfolio,
    txLoading,
  };
}