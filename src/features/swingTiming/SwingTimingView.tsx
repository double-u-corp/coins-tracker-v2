import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { readPollCache, writePollCache } from "@/lib/pollWindowCache";
import AlertBanner from "@/components/AlertBanner";

type DayFlowSummary = {
  day: number;
  label: string;
  upSharePct: number;
  avgSignedPct: number;
  lean: "buy-lean" | "sell-lean" | "mixed";
  sampleCount: number;
  hottestSlot: { hour: number; label: string; avgAbsPct: number; sampleCount: number } | null;
  topBuyLeanCoins: {
    symbol: string;
    name: string;
    upSharePct: number;
    samples: number;
    avgSignedPct?: number;
  }[];
  topSellLeanCoins: {
    symbol: string;
    name: string;
    upSharePct: number;
    samples: number;
    avgSignedPct?: number;
  }[];
};

type CoinWeekdayRow = {
  symbol: string;
  name: string;
  days: {
    day: number;
    dayLabel: string;
    samples: number;
    upSharePct: number;
    avgSignedPct: number;
    lean: "buy-lean" | "sell-lean" | "mixed";
  }[];
};

type TimingResponse = {
  days: number;
  generatedAt: string;
  dayFlow?: DayFlowSummary[];
  guidance?: string[];
  didYouKnow?: string[];
  coinWeekdayTable?: CoinWeekdayRow[];
  hottestSlot?: { label: string; avgAbsPct: number } | null;
  quietestSlot?: { label: string; avgAbsPct: number } | null;
  hottestWeekday?: { label: string; avgAbsPct: number; upSharePct?: number } | null;
  quietestWeekday?: { label: string; avgAbsPct: number; upSharePct?: number } | null;
  fromCache?: boolean;
  cacheUpdatedAt?: string | null;
};

type CoinMove = {
  symbol: string;
  name: string;
  priceBefore: number;
  pct24h: number | null;
  pct72h: number | null;
};

type MeetingImpact = {
  type: string;
  title: string;
  date: string;
  sampleCoins: number;
  downShare24h: number;
  downShare72h: number;
  avgSigned24h: number;
  avgSigned72h: number;
  regime24h: "risk-off" | "mixed" | "risk-on" | "thin";
  summary: string;
  topUp24h?: CoinMove[];
  topDown24h?: CoinMove[];
};

type MacroStore = {
  generatedAt: string | null;
  meetings: MeetingImpact[];
  tips: string[];
  tipsByType?: Record<string, string[]>;
  fromCache?: boolean;
  message?: string;
};

const DAYS_OPTIONS = [7, 14, 28] as const;
type DaysOpt = (typeof DAYS_OPTIONS)[number];

/** Macro tabs — GDP skipped for now; PCE is its own tab (not folded into CPI) */
const MACRO_TABS = ["NFP", "CPI", "PCE", "FOMC"] as const;
type MacroTab = (typeof MACRO_TABS)[number];

const CACHE_PREFIX = "timing-v4";

/** Binary lean from % of 3h prints up: ≥50 buy, else sell. No mixed. */
function binaryLean(upSharePct: number): "buy-lean" | "sell-lean" {
  return upSharePct >= 50 ? "buy-lean" : "sell-lean";
}

function leanStyle(lean: "buy-lean" | "sell-lean") {
  if (lean === "buy-lean") {
    return "border-emerald-400 bg-emerald-100 text-emerald-950 shadow-sm shadow-emerald-100";
  }
  return "border-rose-400 bg-rose-100 text-rose-950 shadow-sm shadow-rose-100";
}

function leanLabel(lean: "buy-lean" | "sell-lean") {
  return lean === "buy-lean" ? "BUY lean" : "SELL lean";
}

function fmtPct(n: number | null | undefined, digits = 1) {
  if (n == null || !Number.isFinite(n)) return "—";
  const s = n >= 0 ? `+${n.toFixed(digits)}` : n.toFixed(digits);
  return `${s}%`;
}

function baseSym(symbol: string) {
  const s = symbol.toUpperCase();
  return s.endsWith("PHP") ? s.slice(0, -3) : s;
}

function spotHref(symbol: string) {
  return `/chart?symbol=${encodeURIComponent(symbol)}`;
}

function CoinSpotLink({
  symbol,
  name,
  className = "",
}: {
  symbol: string;
  name?: string;
  className?: string;
}) {
  const label = name ? (
    <>
      {name}{" "}
      <span className="font-mono text-[10px] font-semibold text-slate-500">{baseSym(symbol)}</span>
    </>
  ) : (
    <>{baseSym(symbol)}</>
  );
  return (
    <Link
      href={spotHref(symbol)}
      className={`hover:text-indigo-600 hover:underline underline-offset-2 ${className}`}
      title={`Open Spot · ${symbol}`}
    >
      {label}
    </Link>
  );
}

export default function SwingTimingView() {
  const [days, setDays] = useState<DaysOpt>(28);
  const [dataByDays, setDataByDays] = useState<Partial<Record<DaysOpt, TimingResponse>>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fullRunning, setFullRunning] = useState(false);
  const [fullMsg, setFullMsg] = useState<string | null>(null);

  const [macro, setMacro] = useState<MacroStore | null>(null);
  const [macroTab, setMacroTab] = useState<MacroTab>("CPI");
  const [macroLoading, setMacroLoading] = useState(false);

  const [carouselIdx, setCarouselIdx] = useState(0);
  /** Empty = book view; set = single-coin activity (no summary / did-you-know) */
  const [coinFilter, setCoinFilter] = useState<string>("");

  const data = dataByDays[days] || null;

  const loadDays = useCallback(async (d: DaysOpt, force = false) => {
    const cacheKey = `${CACHE_PREFIX}-${d}`;
    if (!force) {
      // readPollCache returns T | null (the payload itself — not { data: T })
      const cached = readPollCache<TimingResponse>(cacheKey);
      if (
        cached?.dayFlow?.length &&
        Array.isArray(cached.didYouKnow) &&
        cached.didYouKnow.length >= 5
      ) {
        setDataByDays((prev) => ({ ...prev, [d]: { ...cached, fromCache: true } }));
        return;
      }
    }
    setLoading(true);
    setError(null);
    try {
      // force=1 required — API does not recompute 7/14/28 without it
      const res = await fetch(`/api/swing-timing?days=${d}&force=1&_=${Date.now()}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as TimingResponse & { error?: string };
      if (!res.ok) throw new Error(json.error || "Failed to load timing");
      setDataByDays((prev) => ({ ...prev, [d]: json }));
      if (json.dayFlow?.length && (json.didYouKnow?.length || 0) >= 5) {
        writePollCache(cacheKey, json);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load timing");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMacro = useCallback(async (force = false) => {
    setMacroLoading(true);
    try {
      const q = force ? `?force=1&_=${Date.now()}` : `?_=${Date.now()}`;
      const res = await fetch(`/api/timing-macro-impact${q}`, { cache: "no-store" });
      const json = (await res.json()) as MacroStore & { error?: string };
      if (!res.ok) throw new Error(json.error || "Macro impact failed");
      setMacro(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Macro impact failed");
    } finally {
      setMacroLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDays(days, false);
  }, [days, loadDays]);

  useEffect(() => {
    void loadMacro(false);
  }, [loadMacro]);

  /** Monday ~08:20 Manila: one button recomputes 7/14/28 + macro and saves pools */
  const runFullWeeklyAnalysis = useCallback(async () => {
    setFullRunning(true);
    setFullMsg(null);
    setError(null);
    try {
      const next: Partial<Record<DaysOpt, TimingResponse>> = {};
      for (const d of DAYS_OPTIONS) {
        const res = await fetch(`/api/swing-timing?days=${d}&force=1&_=${Date.now()}`, {
          cache: "no-store",
        });
        const json = (await res.json()) as TimingResponse & { error?: string };
        if (!res.ok) throw new Error(json.error || `Timing ${d}d failed`);
        next[d] = json;
        writePollCache(`${CACHE_PREFIX}-${d}`, json);

        // Persist Did-you-know pool for Home rotation
        const tips = json.didYouKnow || [];
        if (tips.length) {
          await fetch("/api/catalyst-ai", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              promptId: `timing-dyk-${d}d`,
              category: "Daily",
              storeOnly: JSON.stringify({
                generatedAt: json.generatedAt,
                days: d,
                tips,
              }),
            }),
          }).catch(() => null);
        }
      }
      setDataByDays(next);

      const macroRes = await fetch(`/api/timing-macro-impact?force=1&_=${Date.now()}`, {
        cache: "no-store",
      });
      const macroJson = (await macroRes.json()) as MacroStore & { error?: string };
      if (!macroRes.ok) throw new Error(macroJson.error || "Macro impact failed");
      setMacro(macroJson);

      // Save macro tips by type for Home
      if (macroJson.tipsByType || macroJson.tips?.length) {
        await fetch("/api/catalyst-ai", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            promptId: "timing-dyk-macro",
            category: "Daily",
            storeOnly: JSON.stringify({
              generatedAt: macroJson.generatedAt,
              tips: macroJson.tips || [],
              tipsByType: macroJson.tipsByType || {},
            }),
          }),
        }).catch(() => null);
      }

      // Optional weekly brief hook (existing endpoint)
      await fetch("/api/timing-weekly-brief", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "full-weekly-analysis" }),
      }).catch(() => null);

      setFullMsg(
        `Saved 7d / 14d / 28d activity + macro impact · ${new Date().toLocaleString(undefined, {
          timeZone: "Asia/Manila",
        })} Manila`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Full weekly analysis failed");
    } finally {
      setFullRunning(false);
    }
  }, []);

  /** Force Mon → Sun; force binary buy/sell lean (no mixed). */
  const dayFlow = useMemo(() => {
    const raw = data?.dayFlow || [];
    const order = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    return [...raw]
      .map((d) => ({
        ...d,
        lean: binaryLean(d.upSharePct) as DayFlowSummary["lean"],
      }))
      .sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
  }, [data?.dayFlow]);
  const didYouKnow = data?.didYouKnow || [];

  const summaryLines = useMemo(() => {
    const lines: string[] = [];
    if (!data) return lines;
    const buyDays = dayFlow.filter((d) => binaryLean(d.upSharePct) === "buy-lean");
    const sellDays = dayFlow.filter((d) => binaryLean(d.upSharePct) === "sell-lean");
    if (buyDays.length) {
      lines.push(
        `BUY lean days (≥50% of 3h prints up): ${buyDays
          .map((d) => `${d.label} ${d.upSharePct.toFixed(0)}% up`)
          .join(", ")}. Awareness only — check Spot before adding.`
      );
    }
    if (sellDays.length) {
      lines.push(
        `SELL lean days (<50% of 3h prints up): ${sellDays
          .map((d) => {
            const downish = Math.max(0, 100 - d.upSharePct);
            return `${d.label} ~${downish.toFixed(0)}% not-up`;
          })
          .join(", ")}. Prefer not chasing without Spot bias.`
      );
    }
    if (data.hottestSlot) {
      lines.push(
        `Hottest poll slot (activity, not direction): ${data.hottestSlot.label} · ${data.hottestSlot.avgAbsPct}% avg |move|.`
      );
    }
    lines.push(
      "Each weekday is either BUY or SELL lean — no Mixed. % = share of 3h polls that rose vs the prior poll that weekday."
    );
    lines.push("Not a calendar buy button — confirm on Spot + news.");
    return lines;
  }, [data, dayFlow]);

  const meetingsForTab = useMemo(() => {
    if (!macro?.meetings?.length) return [];
    return macro.meetings
      .filter((m) => {
        const t = (m.type || "").toUpperCase();
        // Each tab is its own family (PCE no longer folded into CPI)
        return t === macroTab;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [macro, macroTab]);

  const latestMeeting = meetingsForTab[0] || null;
  const prevMeeting = meetingsForTab[1] || null;

  const macroTips = useMemo(() => {
    // Strict: only this tab's family. Never show CPI tips under PCE (etc.).
    const byKey = macro?.tipsByType?.[macroTab] || macro?.tipsByType?.[macroTab.toLowerCase()];
    if (byKey?.length) {
      return byKey.filter((t) => {
        const u = t.toUpperCase();
        // Drop tips that primarily name a different family
        return !MACRO_TABS.some(
          (o) => o !== macroTab && (u.includes(`LAST TWO ${o}`) || u.startsWith(`${o} `) || u.includes(`${o} (`))
        );
      });
    }
    // Build from meetings for this tab only when tipsByType missing (old cache)
    const rows = (macro?.meetings || [])
      .filter((m) => (m.type || "").toUpperCase() === macroTab)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 2);
    if (!rows.length) return [];
    const out: string[] = [];
    if (rows.length >= 2) {
      const avgDown = (rows[0].downShare24h + rows[1].downShare24h) / 2;
      const avgMove = (rows[0].avgSigned24h + rows[1].avgSigned24h) / 2;
      out.push(
        `Last two ${macroTab} (${rows[1].date} & ${rows[0].date}): ~${avgDown.toFixed(0)}% of alts down 24h after (avg ${avgMove.toFixed(2)}%). Alts only — not a trade rule.`
      );
    }
    for (const r of rows) {
      out.push(
        `After ${macroTab} ${r.date}: ${r.regime24h} · 24h ↓${r.downShare24h}% (avg ${r.avgSigned24h}%).`
      );
    }
    out.push(`${macroTab}: alt-book path only — not official print numbers. Confirm on Spot.`);
    return out;
  }, [macro, macroTab]);

  const macroPatternSummary = useMemo(() => {
    const lines: string[] = [];
    if (!latestMeeting) {
      lines.push(`No saved ${macroTab} impact yet — run Full weekly analysis after macro dates exist.`);
      return lines;
    }
    lines.push(
      `Last ${macroTab}: ${latestMeeting.date} · ${latestMeeting.regime24h} · 24h ↓ ${latestMeeting.downShare24h}% of alts (avg ${fmtPct(latestMeeting.avgSigned24h)}).`
    );
    if (prevMeeting) {
      lines.push(
        `Prior ${macroTab}: ${prevMeeting.date} · ${prevMeeting.regime24h} · 24h ↓ ${prevMeeting.downShare24h}% (avg ${fmtPct(prevMeeting.avgSigned24h)}).`
      );
      const bothOff =
        latestMeeting.regime24h === "risk-off" && prevMeeting.regime24h === "risk-off";
      const bothOn =
        latestMeeting.regime24h === "risk-on" && prevMeeting.regime24h === "risk-on";
      if (bothOff) {
        lines.push(
          `Pattern: last two ${macroTab} prints both leaned risk-off on your alt book (24h). Not a rule — size down if you trade through the next print.`
        );
      } else if (bothOn) {
        lines.push(
          `Pattern: last two ${macroTab} prints both leaned risk-on on alts (24h). Still not a buy signal.`
        );
      } else {
        lines.push(
          `Pattern: last two ${macroTab} regimes differed (${prevMeeting.regime24h} → ${latestMeeting.regime24h}). Treat each event on its own.`
        );
      }
    } else {
      lines.push(`Only one past ${macroTab} in store — need a second event to compare repeat behavior.`);
    }
    lines.push("BTC / ETH / XAUT excluded from alt tables.");
    return lines;
  }, [latestMeeting, prevMeeting, macroTab]);

  // Mobile carousel bound
  useEffect(() => {
    setCarouselIdx(0);
  }, [days, coinFilter]);

  /** Coin options for filter — prefer 28d table, else any loaded window */
  const coinOptions = useMemo(() => {
    const table =
      dataByDays[28]?.coinWeekdayTable ||
      dataByDays[14]?.coinWeekdayTable ||
      dataByDays[7]?.coinWeekdayTable ||
      data?.coinWeekdayTable ||
      [];
    return [...table].sort((a, b) => a.name.localeCompare(b.name));
  }, [dataByDays, data?.coinWeekdayTable]);

  /** When filtering a coin: ensure 7/14/28 are loaded for comparison */
  useEffect(() => {
    if (!coinFilter) return;
    for (const d of DAYS_OPTIONS) {
      if (!dataByDays[d]?.coinWeekdayTable?.length) {
        void loadDays(d, false);
      }
    }
  }, [coinFilter, dataByDays, loadDays]);

  const coinFilterActive = Boolean(coinFilter);

  /** Per-window weekday cards for selected coin (binary buy/sell) */
  const coinDayCardsByWindow = useMemo(() => {
    if (!coinFilter) return null;
    const order = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    const out: Partial<
      Record<
        DaysOpt,
        {
          label: string;
          lean: "buy-lean" | "sell-lean";
          upSharePct: number;
          avgSignedPct: number;
          samples: number;
        }[]
      >
    > = {};
    for (const d of DAYS_OPTIONS) {
      const row = dataByDays[d]?.coinWeekdayTable?.find(
        (c) => c.symbol.toUpperCase() === coinFilter.toUpperCase()
      );
      if (!row) {
        out[d] = [];
        continue;
      }
      const cards = row.days.map((day) => ({
        label: day.dayLabel,
        lean: binaryLean(day.upSharePct),
        upSharePct: day.upSharePct,
        avgSignedPct: day.avgSignedPct,
        samples: day.samples,
      }));
      cards.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
      out[d] = cards;
    }
    return out;
  }, [coinFilter, dataByDays]);

  const selectedCoinMeta = useMemo(() => {
    if (!coinFilter) return null;
    return coinOptions.find((c) => c.symbol.toUpperCase() === coinFilter.toUpperCase()) || null;
  }, [coinFilter, coinOptions]);

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-3 py-4 sm:px-4">
      <header className="space-y-2">
        <h1 className="text-xl font-extrabold text-slate-900 sm:text-2xl">Timing</h1>
        <p className="text-sm text-slate-600">
          Two blocks only: <strong>activity window</strong> (7 / 14 / 28) and{" "}
          <strong>macro event context</strong> (NFP / CPI / PCE / FOMC). Not buy/sell signals —
          confirm on Spot.
        </p>
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-950">
          <p className="font-bold">Monday ~08:20 Manila</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-4">
            <li>
              Tap <strong>Full weekly analysis</strong> (recomputes 7d+14d+28d + macro impact, saves
              Did-you-know pools for Home).
            </li>
            <li>
              Optional: message Grok <code className="rounded bg-white px-1">Monday weekly timing review</code>{" "}
              for a narrative brief.
            </li>
          </ol>
        </div>
      </header>

      {error && <AlertBanner variant="error" message={error} />}
      {fullMsg && <AlertBanner variant="info" message={fullMsg} />}

      {/* ═══ Component 1 — Activity ═══ */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold text-slate-900">1 · Activity window</h2>
            <p className="text-xs text-slate-500">
              From your 3h polls · tracked coins only · Manila weekdays
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* <label className="flex flex-col gap-0.5 text-[10px] font-bold uppercase text-slate-500">
              Coin */}
              <select
                value={coinFilter}
                onChange={(e) => setCoinFilter(e.target.value)}
                className="min-w-[9.5rem] rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm font-semibold text-slate-900"
              >
                <option value="">All coins (book)</option>
                {coinOptions.map((c) => (
                  <option key={c.symbol} value={c.symbol}>
                    {c.name} ({baseSym(c.symbol)})
                  </option>
                ))}
              </select>
            {/* </label> */}
            {coinFilterActive && (
              <button
                type="button"
                onClick={() => setCoinFilter("")}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-800 hover:bg-slate-50"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              disabled={fullRunning}
              onClick={() => void runFullWeeklyAnalysis()}
              className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-60"
              title="Run every Monday ~08:20 Manila"
            >
              {fullRunning ? "Running 7 / 14 / 28 + macro…" : "📅 Full weekly analysis"}
            </button>
          </div>
        </div>

        {!coinFilterActive && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {DAYS_OPTIONS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`rounded-full border px-3 py-1 text-xs font-bold transition ${
                  days === d
                    ? "border-indigo-600 bg-indigo-600 text-white"
                    : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {d}d
              </button>
            ))}
            {data?.generatedAt && (
              <span className="self-center text-[10px] text-slate-500">
                {data.fromCache ? "Cache · " : ""}
                {new Date(data.generatedAt).toLocaleString(undefined, { timeZone: "Asia/Manila" })}{" "}
                MNL
              </span>
            )}
          </div>
        )}

        {loading && !data && !coinFilterActive && (
          <p className="mt-4 text-sm text-slate-500">Loading {days}d activity…</p>
        )}

        {/* Single-coin filter: 7d / 14d / 28d status only — no book summary / did-you-know */}
        {coinFilterActive && (
          <div className="mt-4 space-y-4">
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2">
              <p className="text-sm font-extrabold text-indigo-950">
                <Link
                  href={spotHref(coinFilter)}
                  className="hover:text-indigo-700 hover:underline underline-offset-2"
                  title={`Open Spot · ${coinFilter}`}
                >
                  {selectedCoinMeta?.name || baseSym(coinFilter)}{" "}
                  <span className="font-mono text-xs font-semibold text-indigo-700">
                    {coinFilter}
                  </span>
                </Link>
                <Link
                  href={spotHref(coinFilter)}
                  className="ml-2 inline-flex rounded-md bg-indigo-600 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-indigo-700"
                >
                  Spot →
                </Link>
              </p>
              <p className="text-[11px] text-indigo-900/80">
                Green / red = lean from print direction. Big number = avg signed 3h move that weekday
                (e.g. +5.5% / −2.8%). Awareness only — confirm on Spot.
              </p>
            </div>
            {DAYS_OPTIONS.map((d) => {
              const cards = coinDayCardsByWindow?.[d] || [];
              return (
                <div key={d} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-extrabold text-slate-900">{d}-day window</h3>
                    {!cards.length && (
                      <p className="text-[11px] font-semibold text-slate-500">
                        {loading ? "Loading…" : "No data — run Full weekly analysis"}
                      </p>
                    )}
                  </div>
                  {cards.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
                      {cards.map((c) => {
                        const lean = c.lean;
                        return (
                          <div
                            key={`${d}-${c.label}`}
                            className={`rounded-lg border-2 px-2 py-2 ${leanStyle(lean)}`}
                          >
                            <p className="text-[11px] font-extrabold">{c.label.slice(0, 3)}</p>
                            <p className="mt-0.5 text-sm font-black tabular-nums">
                              {fmtPct(c.avgSignedPct, 1)}
                            </p>
                            <p className="text-[9px] opacity-80">avg · n={c.samples}</p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Book view — weekday cards (hidden when coin filtered) */}
        {!coinFilterActive && dayFlow.length > 0 && (
          <>
            {/* Mobile carousel */}
            <div className="mt-4 sm:hidden">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  className="rounded-md border border-slate-200 px-2 py-1 text-xs font-bold"
                  onClick={() =>
                    setCarouselIdx((i) => (i - 1 + dayFlow.length) % dayFlow.length)
                  }
                >
                  ←
                </button>
                <span className="text-xs font-bold text-slate-600">
                  {carouselIdx + 1} / {dayFlow.length}
                </span>
                <button
                  type="button"
                  className="rounded-md border border-slate-200 px-2 py-1 text-xs font-bold"
                  onClick={() => setCarouselIdx((i) => (i + 1) % dayFlow.length)}
                >
                  →
                </button>
              </div>
              <div className="mt-2">
                <WeekdayCard day={dayFlow[carouselIdx]} />
              </div>
              <div className="mt-2 flex justify-center gap-1">
                {dayFlow.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    aria-label={`Day ${i + 1}`}
                    onClick={() => setCarouselIdx(i)}
                    className={`h-1.5 w-1.5 rounded-full ${
                      i === carouselIdx ? "bg-indigo-600" : "bg-slate-300"
                    }`}
                  />
                ))}
              </div>
            </div>

            {/* Desktop grid */}
            <div className="mt-4 hidden gap-3 sm:grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {dayFlow.map((d) => (
                <WeekdayCard key={d.day} day={d} />
              ))}
            </div>
          </>
        )}

        {/* Summary + Did you know — book view only */}
        {!coinFilterActive && (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-600">
              Summary · {days}d
            </h3>
            <ul className="mt-2 space-y-1.5 text-xs text-slate-800">
              {summaryLines.map((line, i) => (
                <li key={i} className="leading-snug">
                  · {line}
                </li>
              ))}
              {!summaryLines.length && (
                <li className="text-slate-500">Run Full weekly analysis to populate.</li>
              )}
            </ul>
          </div>
          <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-violet-800">
              Did you know · {days}d only ({didYouKnow.length})
            </h3>
            <p className="mt-0.5 text-[10px] text-violet-700">
              Saved for Home rotation when you run Full weekly analysis.
            </p>
            <ul className="mt-2 max-h-48 space-y-1.5 overflow-y-auto text-xs text-violet-950">
              {didYouKnow.map((tip, i) => (
                <li key={i} className="leading-snug">
                  · {tip}
                </li>
              ))}
              {!didYouKnow.length && (
                <li className="text-violet-700/80">No tips yet for this window.</li>
              )}
            </ul>
          </div>
        </div>
        )}
      </section>

      {/* ═══ Component 2 — Macro ═══ */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-extrabold text-slate-900">2 · Macro event context</h2>
            <p className="text-xs text-slate-500">
              Alt book only after past NFP / CPI / PCE / FOMC · independent of 7/14/28
            </p>
          </div>
          {macro?.generatedAt && (
            <span className="text-[10px] text-slate-500">
              Impact store ·{" "}
              {new Date(macro.generatedAt).toLocaleString(undefined, { timeZone: "Asia/Manila" })}{" "}
              MNL
            </span>
          )}
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          {MACRO_TABS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setMacroTab(t)}
              className={`rounded-full border px-3 py-1 text-xs font-bold transition ${
                macroTab === t
                  ? "border-amber-600 bg-amber-500 text-white"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        {macroLoading && !macro && (
          <p className="mt-4 text-sm text-slate-500">Loading macro impact…</p>
        )}

        {latestMeeting ? (
          <div className="mt-4 space-y-5">
            <MeetingResult meeting={latestMeeting} which="last" />
            {prevMeeting ? (
              <MeetingResult meeting={prevMeeting} which="previous" />
            ) : (
              <p className="text-[11px] text-slate-500">
                Only one past {macroTab} in the impact store — the previous event will appear once a
                second date has enough alt poll history.
              </p>
            )}
          </div>
        ) : (
          <div className="mt-4 space-y-1 text-sm text-slate-600">
            <p>
              No <strong>{macroTab}</strong> row in the impact store yet.
            </p>
            <p className="text-xs text-slate-500">
              Macro watch “Past scan snapshots” only lists calendar dates. Impact needs{" "}
              <strong>Full weekly analysis</strong> to measure your alt 3h paths after those dates.
              Older builds also kept only 4 meetings total and could drop FOMC — fixed to last 2 per
              type. Re-run Full weekly analysis once after deploy.
            </p>
          </div>
        )}

        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-600">
              Summary · last 2 · {macroTab}
            </h3>
            <ul className="mt-2 space-y-1.5 text-xs text-slate-800">
              {macroPatternSummary.map((line, i) => (
                <li key={i} className="leading-snug">
                  · {line}
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-amber-900">
              Did you know · {macroTab} ({macroTips.length})
            </h3>
            <p className="mt-0.5 text-[10px] text-amber-800">
              Home can rotate these after Full weekly analysis saves the pool.
            </p>
            <ul className="mt-2 max-h-48 space-y-1.5 overflow-y-auto text-xs text-amber-950">
              {macroTips.map((tip, i) => (
                <li key={i} className="leading-snug">
                  · {tip}
                </li>
              ))}
              {!macroTips.length && (
                <li className="text-amber-800/80">No macro tips yet for this tab.</li>
              )}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}

/** Avg signed move for a coin; old caches had no avgSignedPct, so fall back to % of prints up. */
function coinMoveLabel(c: { avgSignedPct?: number; upSharePct: number }) {
  return c.avgSignedPct != null ? fmtPct(c.avgSignedPct, 1) : `${c.upSharePct.toFixed(0)}% up`;
}

function coinMoveTitle(c: { name: string; upSharePct: number; samples: number }) {
  return `${c.name} · ${c.upSharePct.toFixed(0)}% of prints up · n=${c.samples}`;
}

function WeekdayCard({ day }: { day: DayFlowSummary }) {
  const lean = binaryLean(day.upSharePct);
  // Rank by avg signed move; if an old cache has none, rank by % of prints up
  const rankKey = (c: { avgSignedPct?: number; upSharePct: number }) =>
    c.avgSignedPct ?? c.upSharePct - 50;
  const up = [...(day.topBuyLeanCoins || [])].sort((a, b) => rankKey(b) - rankKey(a)).slice(0, 5);
  const down = [...(day.topSellLeanCoins || [])].sort((a, b) => rankKey(a) - rankKey(b)).slice(0, 5);

  return (
    <article className={`rounded-xl border-2 p-3 ${leanStyle(lean)}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-extrabold">{day.label}</h3>
          <p className="text-[11px] font-black uppercase tracking-wide">{leanLabel(lean)}</p>
        </div>
        <div className="text-right">
          <p className="text-lg font-black tabular-nums">{fmtPct(day.avgSignedPct, 1)}</p>
          <p className="text-[10px] font-semibold opacity-90">avg 3h move</p>
        </div>
      </div>
      <p className="mt-1 text-[10px] leading-snug opacity-90">
        {lean === "buy-lean"
          ? "Book more often rose this weekday — check Spot for possible adds"
          : "Book more often fell / flat this weekday — avoid chasing without Spot bias"}
      </p>
      <p className="mt-1 text-[10px] opacity-80">n={day.sampleCount}</p>
      {day.hottestSlot ? (
        <p className="mt-2 rounded-md bg-white/80 px-2 py-1 text-[11px] font-semibold text-slate-800">
          Hottest: {day.hottestSlot.label.replace(" Manila", "")} ·{" "}
          {day.hottestSlot.avgAbsPct.toFixed(2)}% |move|
        </p>
      ) : (
        <p className="mt-2 text-[11px] opacity-70">Hottest slot: —</p>
      )}
      <div className="mt-2 grid grid-cols-2 gap-2 text-[10px]">
        <div>
          <p className="font-bold text-emerald-900">Top up</p>
          <ul className="mt-0.5 space-y-0.5">
            {up.map((c) => (
              <li key={c.symbol} className="flex justify-between gap-1 truncate" title={coinMoveTitle(c)}>
                <CoinSpotLink symbol={c.symbol} name={c.name} className="min-w-0 truncate font-semibold text-slate-800" />
                <span className="shrink-0 tabular-nums font-semibold text-emerald-800">
                  {coinMoveLabel(c)}
                </span>
              </li>
            ))}
            {!up.length && <li className="opacity-60">—</li>}
          </ul>
        </div>
        <div>
          <p className="font-bold text-rose-900">Top down</p>
          <ul className="mt-0.5 space-y-0.5">
            {down.map((c) => (
              <li key={c.symbol} className="flex justify-between gap-1 truncate" title={coinMoveTitle(c)}>
                <CoinSpotLink symbol={c.symbol} name={c.name} className="min-w-0 truncate font-semibold text-slate-800" />
                <span className="shrink-0 tabular-nums font-semibold text-rose-800">
                  {coinMoveLabel(c)}
                </span>
              </li>
            ))}
            {!down.length && <li className="opacity-60">—</li>}
          </ul>
        </div>
      </div>
    </article>
  );
}

function MeetingResult({
  meeting,
  which,
}: {
  meeting: MeetingImpact;
  which: "last" | "previous";
}) {
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded px-2 py-0.5 text-[10px] font-bold text-white ${
              which === "last" ? "bg-slate-900" : "bg-slate-500"
            }`}
          >
            {which === "last" ? "LAST" : "PREVIOUS"} · {meeting.type}
          </span>
          <span className="text-sm font-bold text-slate-900">{meeting.date}</span>
          <span className="text-xs text-slate-600">{meeting.title}</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
              meeting.regime24h === "risk-off"
                ? "bg-rose-100 text-rose-800"
                : meeting.regime24h === "risk-on"
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-slate-100 text-slate-700"
            }`}
          >
            {meeting.regime24h}
          </span>
        </div>
        <p className="mt-2 text-xs text-slate-700">{meeting.summary}</p>
        <p className="mt-1 text-[10px] text-slate-500">
          24h ↓ {meeting.downShare24h}% · avg {fmtPct(meeting.avgSigned24h)} · 72h ↓{" "}
          {meeting.downShare72h}% · avg {fmtPct(meeting.avgSigned72h)} · n={meeting.sampleCoins}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <MoveList
          title={`Top 8 up · 24h after ${which} event · ${meeting.date}`}
          rows={(meeting.topUp24h || []).slice(0, 8)}
          positive
        />
        <MoveList
          title={`Top 8 down · 24h after ${which} event · ${meeting.date}`}
          rows={(meeting.topDown24h || []).slice(0, 8)}
          positive={false}
        />
      </div>
    </div>
  );
}

function MoveList({
  title,
  rows,
  positive,
}: {
  title: string;
  rows: CoinMove[];
  positive: boolean;
}) {
  return (
    <div
      className={`rounded-lg border p-3 ${
        positive ? "border-emerald-200 bg-emerald-50/50" : "border-rose-200 bg-rose-50/50"
      }`}
    >
      <h4 className="text-xs font-extrabold text-slate-800">{title}</h4>
      <ul className="mt-2 space-y-1 text-xs">
        {rows.map((r) => (
          <li key={r.symbol} className="flex justify-between gap-2 tabular-nums">
            <CoinSpotLink
              symbol={r.symbol}
              name={r.name}
              className="min-w-0 truncate font-semibold text-slate-800"
            />
            <span className={positive ? "font-bold text-emerald-700" : "font-bold text-rose-700"}>
              {fmtPct(r.pct24h)}
            </span>
          </li>
        ))}
        {!rows.length && <li className="text-slate-500">No rows</li>}
      </ul>
    </div>
  );
}
