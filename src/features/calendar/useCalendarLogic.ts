import { useEffect, useMemo, useState } from "react";
import { readPollCache, writePollCache, clearPollCache } from "@/lib/pollWindowCache";
import { useRouter } from "next/router";
import type { CoinSummary, DailyRecord, ChartPoint } from "@/validators/recordSchema";

export interface CoinOption {
  symbol: string;
  name: string;
  currentPrice?: number | null;
}

export type MultiCoinRecords = Record<string, DailyRecord[]>;

export function useCalendarLogic() {
  const router = useRouter();

  const [coinOptions, setCoinOptions] = useState<CoinOption[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState<string>("");
  const [hasAppliedInitialSymbol, setHasAppliedInitialSymbol] = useState(false);
  const [monthCursor, setMonthCursor] = useState<Date>(() => new Date());

  const [allCoinsData, setAllCoinsData] = useState<MultiCoinRecords>({});
  const [intradayPoints, setIntradayPoints] = useState<ChartPoint[] | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Bumps to force month / 3h series refetch after clearPollCache */
  const [refreshNonce, setRefreshNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/coins")
      .then((res) => res.json())
      .then((data: { coins: CoinSummary[] }) => {
        if (!cancelled && Array.isArray(data.coins)) {
          setCoinOptions(
            data.coins
              .filter((c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false)
              .map((c) => ({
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
    if (queriedSymbol) {
      const matched = coinOptions.find((c) => c.symbol === queriedSymbol);
      if (matched) {
        setSelectedSymbol(matched.symbol);
      }
    }
    setHasAppliedInitialSymbol(true);
  }, [router.isReady, router.query.symbol, coinOptions, hasAppliedInitialSymbol]);

  const monthParam = useMemo(() => {
    const y = monthCursor.getFullYear();
    const m = String(monthCursor.getMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
  }, [monthCursor]);

  useEffect(() => {
    if (coinOptions.length === 0) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    const cacheKey = `calendar:month:${monthParam}:n${coinOptions.length}`;
    const cached = readPollCache<MultiCoinRecords>(cacheKey);
    if (cached && Object.keys(cached).length > 0) {
      setAllCoinsData(cached);
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    Promise.all(
      coinOptions.map((coin) =>
        fetch(`/api/coins?type=calendar&symbol=${coin.symbol}&month=${monthParam}`)
          .then((res) => (res.ok ? res.json() : { days: [] }))
          .then((data: { days: DailyRecord[] }) => ({ symbol: coin.symbol, days: data.days || [] }))
          .catch(() => ({ symbol: coin.symbol, days: [] }))
      )
    )
      .then((results) => {
        if (!cancelled) {
          const map: MultiCoinRecords = {};
          results.forEach((r) => {
            map[r.symbol] = r.days;
          });
          writePollCache(cacheKey, map);
          setAllCoinsData(map);
        }
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [monthParam, coinOptions, refreshNonce]);

  useEffect(() => {
    if (!selectedSymbol) {
      setIntradayPoints(null);
      return;
    }
    let cancelled = false;
    const cacheKey = `calendar:3h:960:${selectedSymbol}`;
    const cached = readPollCache<ChartPoint[]>(cacheKey);
    if (cached && cached.length > 0) {
      setIntradayPoints(cached);
      return () => {
        cancelled = true;
      };
    }
    fetch(
      `/api/coins?type=chart&symbol=${encodeURIComponent(selectedSymbol)}&granularity=3h&hours=960`
    )
      .then((res) => (res.ok ? res.json() : { points: [] }))
      .then((data: { points?: ChartPoint[] }) => {
        const pts = Array.isArray(data.points) ? data.points : [];
        if (pts.length > 0) writePollCache(cacheKey, pts);
        if (!cancelled) setIntradayPoints(pts);
      })
      .catch(() => {
        if (!cancelled) setIntradayPoints([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSymbol, monthParam, refreshNonce]);

  const days = useMemo(() => {
    return selectedSymbol ? allCoinsData[selectedSymbol] || [] : [];
  }, [selectedSymbol, allCoinsData]);

  function goToPreviousMonth() {
    setMonthCursor((prev) => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
  }

  function goToNextMonth() {
    setMonthCursor((prev) => new Date(prev.getFullYear(), prev.getMonth() + 1, 1));
  }

  const refreshCalendar = () => {
    clearPollCache(`calendar:month:${monthParam}:n${coinOptions.length}`);
    if (selectedSymbol) clearPollCache(`calendar:3h:960:${selectedSymbol}`);
    setRefreshNonce((n) => n + 1);
  };

  return {
    coinOptions,
    selectedSymbol,
    setSelectedSymbol,
    monthCursor,
    goToPreviousMonth,
    goToNextMonth,
    refreshCalendar,
    days,
    allCoinsData,
    intradayPoints,
    loading,
    error,
  };
}
