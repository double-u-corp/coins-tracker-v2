import { venueLabel, portfolioKey, normalizeVenue } from "@/lib/venues";
import Link from "next/link";
import {
  updateHoldMae,
  getHoldMae,
  formatMaeBadge,
  levelWasTouched,
  hydrateHoldMaeFromDb,
  type HoldMae,
} from "@/lib/holdMae";
import HomeCoinWatchDates from "./HomeCoinWatchDates";
import HomeMonitorBoard from "./HomeMonitorBoard";
import type { DirectionAnchorHit, HomeMonitorSnapshot, MonitorTag } from "@/lib/homeMonitorScan";
import HomeVenueScorecard, {
  buildVenueScores,
  type VenueScore,
} from "./HomeVenueScorecard";
import { useCallback, useState, useEffect, useMemo } from "react";
import AlertBanner from "@/components/AlertBanner";
import { formatPhp } from "@/lib/format";
import { buildCoinNewsResearchPrompt } from "@/lib/coinNewsResearchPrompt";
import { compareByTier } from "@/lib/coinPriorityTiers";
import { buildCoinAnalytics, type CoinAnalytics } from "@/features/trade/useTradeLogic";

import { useHomeLogic } from "./useHomeLogic";
import NewRecordModal from "./NewRecordModal";
import HomeMacroWatch from "./HomeMacroWatch";
import JournalSidebar from "@/features/chart/JournalSidebar";
import PriceUpdateModal from "./PriceUpdateModal";
import type { CoinSummary } from "@/validators/recordSchema";


type LadderLevel = { label: string; price: number; pct: number };

/** Research-only for open bags — no size/holdings, no add advice. Coin watch date format. */
function buildOnHoldNewsPrompt(
  coins: { symbol: string; name: string }[]
): string {
  return buildCoinNewsResearchPrompt({
    coins,
    mode: "holding",
    promptLabel: "Home · On hold · news/events (forward only)",
  });
}

/**
 * Grok (lead developer) only — nearest dated catalysts across the tracked book.
 * Paste into this Grok chat; not for generic Google / other models.
 */
export function buildGrokNearestCatalystPrompt(
  coins: { symbol: string; name?: string }[]
): string {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const list =
    coins.length > 0
      ? coins
          .map((c) => {
            const pair = String(c.symbol || "").toUpperCase();
            const base = pair.endsWith("PHP") ? pair.slice(0, -3) : pair;
            const name = (c.name || base).trim();
            return `- **${base}** (${pair})${name && name !== base ? ` — ${name}` : ""}`;
          })
          .join("\n")
      : "- (no tracked coins loaded — use my full monitored PHP list from context)";

  return [
    `You are Grok, lead developer of this Philippines PHP **spot-only** coins tracker.`,
    `Analysis date (Manila): **${today}**.`,
    ``,
    `## Task`,
    `Find **nearest dated catalysts** (next ~30 calendar days) for the tracked coins below.`,
    `Prefer hardforks, unlocks, governance votes, listings/delistings, claim deadlines, mainnet upgrades.`,
    `Skip pure price chatter. BTC/ETH/XAUT only if the date is market-moving macro-adjacent and clearly labeled.`,
    ``,
    `## Tracked coins (base ticker — search project name, not *PHP)`,
    list,
    ``,
    `## Rules`,
    `- Neutral. No buy / sell / rank / price targets.`,
    `- Live search only; no training-memory headlines; no invented dates.`,
    `- If a coin has nothing dated after search → omit it (do not invent).`,
    `- Disambiguate tickers (e.g. SPX = SPX6900 meme, not S&P 500; ALGO = Algorand).`,
    `- Unlocks ≠ automatic dumps; hardforks ≠ automatic pumps.`,
    ``,
    `## Output (markdown journal-ready)`,
    `1. Short intro: which coins got hits vs none verified.`,
    `2. For each hit, use **exact** Watch date lines so Coin watch dates can parse:`,
    `   - **Watch date:** YYYY-MM-DD · unlock|delisting|event|integration|listing|hardfork · BASE short detail`,
    `3. End with ONLY this fenced block:`,
    ``,
    "```markdown",
    `## Coin research · ${today} (Manila)`,
    `- **Agent:** Spot Trading Desk AI (Grok)`,
    `- **Prompt:** Home · Grok · nearest catalysts (~30d)`,
    `- **Coins covered:** (bases with hits only)`,
    `- **Watch date:** … (repeat each real date)`,
    `- **Notes:** neutral bullets; no buy/sell`,
    "```",
  ].join("\n");
}



/**
 * Upside tiers vs avg cost:
 *  L1: +3/+6/+10/+15  ·  L2: +15/+20/+25/+30  ·  L3: +30/+40/+50/+60 (trim zone)
 * Downside: stress path vs avg (−3/−6/−10/−15, deeper if already underwater).
 */
function buildProfitTargets(avg: number, price: number): {
  upside: LadderLevel[];
  downside: LadderLevel[];
  tier: 1 | 2 | 3;
  tierLabel: string;
  mode: "upside" | "downside";
} {
  if (!(avg > 0)) {
    return { upside: [], downside: [], tier: 1, tierLabel: "L1 · recovery", mode: "upside" as const };
  }
  const gain = price > 0 ? (price - avg) / avg : 0;

  const T1 = [0.03, 0.06, 0.1, 0.15];
  const T2 = [0.15, 0.2, 0.25, 0.3];
  const T3 = [0.3, 0.4, 0.5, 0.6];

  let tier: 1 | 2 | 3 = 1;
  let tierLabel = "L1 · +3→15%";
  let steps = T1;
  if (gain >= 0.3 - 1e-9) {
    tier = 3;
    tierLabel = "L3 · +30→60% (trim zone)";
    steps = T3;
  } else if (gain >= 0.15 - 1e-9) {
    tier = 2;
    tierLabel = "L2 · +15→30%";
    steps = T2;
  }

  const fmtPct = (pct: number) => {
    const p = pct * 100;
    const s =
      Math.abs(p - Math.round(p)) < 1e-6 ? String(Math.round(p)) : p.toFixed(1);
    return pct >= 0 ? `+${s}%` : `${s}%`;
  };

  const upside: LadderLevel[] = steps.map((pct) => ({
    label: fmtPct(pct),
    price: avg * (1 + pct),
    pct,
  }));

  // Downside mirrors upside tiers (fixed steps — not relative to current deep loss)
  // L1: −3/−6/−10/−15 · L2: −15/−20/−25/−30 · L3: −30/−40/−50/−60
  const D1 = [-0.03, -0.06, -0.1, -0.15];
  const D2 = [-0.15, -0.2, -0.25, -0.3];
  const D3 = [-0.3, -0.4, -0.5, -0.6];
  const loss = -gain; // positive when underwater

  let downTier: 1 | 2 | 3 = 1;
  let downTierLabel = "L1 · −3→15%";
  let downSteps = D1;
  if (loss >= 0.3 - 1e-9) {
    downTier = 3;
    downTierLabel = "L3 · −30→60%";
    downSteps = D3;
  } else if (loss >= 0.15 - 1e-9) {
    downTier = 2;
    downTierLabel = "L2 · −15→30%";
    downSteps = D2;
  }

  const downside: LadderLevel[] = downSteps.map((pct) => ({
    label: fmtPct(pct),
    price: avg * (1 + pct),
    pct,
  }));

  // Only one side: profit → upside; underwater → downside only
  if (gain >= 0) {
    return { upside, downside: [], tier, tierLabel, mode: "upside" as const };
  }
  return {
    upside: [],
    downside,
    tier: downTier,
    tierLabel: downTierLabel,
    mode: "downside" as const,
  };
}


function formatDateTime(iso: string | null): string {
  if (!iso) return "No cron runs recorded yet";
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function bannerVariant(status: string | null): "info" | "success" | "warning" | "error" {
  if (status === "success") return "success";
  if (status === "partial") return "warning";
  if (status === "error") return "error";
  return "info";
}

function PriceDirectionArrow({ direction, inverse = false }: { direction: "up" | "down" | "flat" | null; inverse?: boolean }) {
  if (direction === "up") return <span className={inverse ? "text-green-300" : "text-green-600"}>▲</span>;
  if (direction === "down") return <span className={inverse ? "text-red-300" : "text-red-600"}>▼</span>;
  return null;
}

interface CoinCardProps {
  coin: CoinSummary;
  canUpdatePrice: boolean;
  onUpdatePriceClick: (coin: { symbol: string; name: string }) => void;
}

function CoinCard({ coin, canUpdatePrice, onUpdatePriceClick }: CoinCardProps) {
  return (
    <div id={`coin-card-${coin.symbol}`} className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-gray-900">
          {coin.name} <span className="font-normal text-gray-400">({coin.symbol})</span>
        </span>

        <div className="flex items-center gap-1.5">
          <Link
            href={`/chart?symbol=${encodeURIComponent(coin.symbol)}`}
            className="rounded bg-indigo-50 border border-indigo-200 px-2.5 py-1 text-xs font-bold text-indigo-800 hover:bg-indigo-100 transition-colors"
            title={`Open Spot for ${coin.symbol}`}
          >
            Spot →
          </Link>
        </div>
      </div>

      <div className="mb-4 flex items-baseline gap-1.5">
        <span className="text-xl font-bold text-gray-900">{formatPhp(coin.currentPrice)}</span>
        <PriceDirectionArrow direction={coin.priceDirection} />
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-3 border-t border-gray-100 pt-3 text-sm">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">High</div>
          <div className="mt-1 text-green-700">Recorded: {formatPhp(coin.recordedHigh)}</div>
          <div className="text-gray-500">Target: {formatPhp(coin.targetHigh)}</div>
        </div>
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">Low</div>
          <div className="mt-1 text-red-700">Recorded: {formatPhp(coin.recordedLow)}</div>
          <div className="text-gray-500">Target: {formatPhp(coin.targetLow)}</div>
        </div>
      </div>
    </div>
  );
}



/** Compact barometer: where price sits vs avg or journal levels. */
type MiniBarStep = {
  key: string;
  label: string;
  price: number;
  state: "here" | "recovered" | "passed" | "touched" | "ahead" | "neutral";
};

function MiniBarometer({
  symbol,
  price,
  avg,
  entry,
  exit,
  lowTarget,
  highTarget,
  tone,
}: {
  symbol: string;
  price: number | null;
  avg?: number | null;
  entry?: number | null;
  exit?: number | null;
  lowTarget?: number | null;
  highTarget?: number | null;
  /** outer strip only: green if free bag up, red if down */
  tone?: "up" | "down" | null;
}) {
  if (price == null || !(price > 0)) return null;

  const mae =
    avg != null && avg > 0
      ? updateHoldMae(symbol, avg, price)
      : getHoldMae(symbol);
  const steps: MiniBarStep[] = [];

  if (avg != null && avg > 0) {
    const ladder = buildProfitTargets(avg, price);
    const levels = ladder.mode === "downside" ? ladder.downside : ladder.upside;
    const isDown = ladder.mode === "downside";
    for (const tg of levels) {
      const already = isDown ? price <= tg.price : price >= tg.price;
      const touched = isDown && levelWasTouched(mae, tg.pct);
      const recovered = isDown && touched && price > tg.price;
      const reached = levels.filter((l) =>
        isDown ? price <= l.price : price >= l.price
      );
      const currentPct =
        reached.length > 0 ? reached[reached.length - 1].pct : null;
      const here = currentPct != null && tg.pct === currentPct;
      let state: MiniBarStep["state"] = "neutral";
      if (here) state = "here";
      else if (recovered) state = "recovered";
      else if (already) state = isDown ? "passed" : "ahead";
      else if (touched) state = "touched";
      else state = "neutral";
      steps.push({
        key: `a-${tg.label}`,
        label: tg.label,
        price: tg.price,
        state,
      });
    }
  } else {
    // Journal / target levels only (not held)
    const refs: { key: string; label: string; price: number }[] = [];
    if (entry != null && entry > 0)
      refs.push({ key: "entry", label: "Entry", price: entry });
    if (lowTarget != null && lowTarget > 0 && (entry == null || Math.abs(lowTarget - entry) / entry > 0.01))
      refs.push({ key: "low", label: "Low", price: lowTarget });
    if (exit != null && exit > 0)
      refs.push({ key: "exit", label: "Exit", price: exit });
    if (highTarget != null && highTarget > 0 && (exit == null || Math.abs(highTarget - exit) / exit > 0.01))
      refs.push({ key: "high", label: "High", price: highTarget });
    refs.sort((a, b) => a.price - b.price);
    if (refs.length === 0) {
      if (mae && mae.worstPct < -0.005) {
        const floorPx = mae.worstPrice;
        const need =
          floorPx > 0 ? ((price - floorPx) / floorPx) * 100 : null;
        return (
          <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50/80 px-2 py-1.5">
            <div className="text-[9px] font-bold uppercase tracking-wide text-slate-500">
              Barometer
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-rose-800">
                {formatMaeBadge(mae)}
              </span>
              {need != null && (
                <span className="text-slate-600">
                  Now {need >= 0 ? "+" : ""}
                  {need.toFixed(1)}% vs floor
                </span>
              )}
            </div>
          </div>
        );
      }
      return null;
    }
    // Find nearest level for "here"
    let nearest = refs[0];
    let nearestDist = Math.abs(price - nearest.price) / nearest.price;
    for (const r of refs) {
      const d = Math.abs(price - r.price) / r.price;
      if (d < nearestDist) {
        nearestDist = d;
        nearest = r;
      }
    }
    for (const r of refs) {
      const pctAway = ((price - r.price) / r.price) * 100;
      let state: MiniBarStep["state"] = "neutral";
      if (r.key === nearest.key && nearestDist <= 0.03) state = "here";
      else if (price >= r.price) state = "ahead";
      else state = "neutral";
      // Recovered past entry: price above entry after floor below entry
      if (
        (r.key === "entry" || r.key === "low") &&
        mae &&
        mae.worstPrice < r.price &&
        price > r.price
      ) {
        state = "recovered";
      }
      steps.push({
        key: r.key,
        label: `${r.label}${
          state === "here"
            ? ""
            : state === "recovered"
              ? ""
              : ` ${pctAway >= 0 ? "+" : ""}${pctAway.toFixed(0)}%`
        }`,
        price: r.price,
        state,
      });
    }
  }

  if (steps.length === 0) return null;

  const stateClass = (s: MiniBarStep["state"]) => {
    switch (s) {
      case "here":
        return "border-rose-500 bg-rose-50 ring-1 ring-rose-300";
      case "recovered":
        return "border-slate-200 bg-sky-50";
      case "passed":
        return "border-rose-300 bg-rose-50/80";
      case "touched":
        return "border-violet-300 bg-violet-50";
      case "ahead":
        return "border-emerald-400 bg-emerald-50";
      default:
        return "border-slate-200 bg-white";
    }
  };
  const stateLabel = (s: MiniBarStep["state"]) => {
    switch (s) {
      case "here":
        return "You are here";
      case "recovered":
        return "↑ Held · recovered";
      case "passed":
        return "Passed";
      case "touched":
        return "Touched";
      case "ahead":
        return "Above";
      default:
        return "Watch";
    }
  };

  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50/60 px-2 py-1.5">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
        <span className="text-[9px] font-bold uppercase tracking-wide text-slate-500">
          Barometer
        </span>
        {formatMaeBadge(mae) && (
          <span className="rounded bg-rose-100 px-1 py-0.5 text-[9px] font-bold text-rose-800">
            {formatMaeBadge(mae)}
          </span>
        )}
      </div>
      <div
        className={`grid gap-1 ${
          steps.length <= 2
            ? "grid-cols-2"
            : steps.length === 3
              ? "grid-cols-3"
              : "grid-cols-2 sm:grid-cols-4"
        }`}
      >
        {steps.map((s) => (
          <div
            key={s.key}
            className={`rounded-md border px-1.5 py-1 text-center ${stateClass(s.state)}`}
          >
            <div className="text-[9px] font-bold text-slate-700">{s.label}</div>
            <div className="font-mono text-[10px] font-bold tabular-nums text-slate-900">
              {formatPhp(s.price)}
            </div>
            <div
              className={`mt-0.5 text-[9px] font-extrabold ${
                s.state === "recovered"
                  ? "rounded bg-sky-600 px-1 text-white"
                  : s.state === "here"
                    ? "rounded bg-rose-600 px-1 text-white"
                    : s.state === "ahead"
                      ? "text-emerald-700"
                      : "text-slate-500"
              }`}
            >
              {stateLabel(s.state)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}


export default function HomeTable() {
  const [bookLeanSnippet, setBookLeanSnippet] = useState<string | null>(null);
  const [macroTriviaSnippet, setMacroTriviaSnippet] = useState<string | null>(null);
  const [didYouKnow, setDidYouKnow] = useState<string | null>(null);
  const [nextCronLabel, setNextCronLabel] = useState("Calculating…");

  useEffect(() => {
    void hydrateHoldMaeFromDb();
  }, []);

  useEffect(() => {
    // Manila wall clock (UTC+8, no DST) — same basis as Timing / cron slots
    const manila = new Date(Date.now() + 8 * 60 * 60 * 1000);
    const h = manila.getUTCHours();
    const m = manila.getUTCMinutes();
    const currentTotalMinutes = h * 60 + m;

    const slots = [
      { h: 2, m: 5, label: "02:05 AM Manila" },
      { h: 5, m: 5, label: "05:05 AM Manila" },
      { h: 8, m: 5, label: "08:05 AM Manila (daily reset)" },
      { h: 11, m: 5, label: "11:05 AM Manila" },
      { h: 14, m: 5, label: "02:05 PM Manila" },
      { h: 17, m: 5, label: "05:05 PM Manila (London)" },
      { h: 20, m: 5, label: "08:05 PM Manila (US pre-market)" },
      { h: 23, m: 5, label: "11:05 PM Manila (US peak)" },
    ];

    let nextHour = 2;
    let nextLabel = "02:05 AM Manila (tomorrow)";
    for (const slot of slots) {
      if (currentTotalMinutes < slot.h * 60 + slot.m) {
        nextHour = slot.h;
        nextLabel = slot.label;
        break;
      }
    }
    setNextCronLabel(nextLabel);

    // Timing: fetch 7 / 14 / 28 caches (from Timing "Run analysis") and show every lean line we have.
    let cancelled = false;
    void (async () => {
      type TimingSnap = {
        days?: number;
        slots?: { hour: number; label: string; avgAbsPct: number; intensity: string }[];
        dayFlow?: { label: string; upSharePct: number; avgSignedPct: number }[];
        guidance?: string[];
        fromCache?: boolean;
      };
      const leanParts: string[] = [];
      let tipsPool: string[] = [];
      let slotsForNext: TimingSnap["slots"] | undefined;

      for (const d of [7, 14, 28] as const) {
        try {
          const r = await fetch(`/api/swing-timing?days=${d}&_=${Date.now()}`, {
            cache: "no-store",
          });
          if (!r.ok) continue;
          const json = (await r.json()) as TimingSnap;
          const usedDays =
            json.days && [7, 14, 28].includes(Number(json.days)) ? Number(json.days) : d;
          const flow = json.dayFlow;
          if (flow && flow.length >= 2 && flow[0]?.label && flow[flow.length - 1]?.label) {
            const buyDay = flow[0];
            const sellDay = flow[flow.length - 1];
            leanParts.push(
              `${usedDays}d book: lean buy ${buyDay.label} (${Number(buyDay.upSharePct).toFixed(0)}% up) · lean sell ${sellDay.label} (${Number(sellDay.upSharePct).toFixed(0)}% up)`
            );
          }
          if (json.slots?.length && !slotsForNext) slotsForNext = json.slots;
          const tips = (json.guidance || []).filter(
            (g) => g && !String(g).startsWith("No cached analysis") && String(g).length > 20
          );
          if (tips.length) tipsPool = tipsPool.concat(tips);
        } catch {
          /* try next window */
        }
      }
      if (cancelled) return;
      if (slotsForNext?.length) {
        const match = slotsForNext.find((s) => s.hour === nextHour);
        if (match) {
          const avg =
            match.avgAbsPct != null && Number.isFinite(match.avgAbsPct)
              ? `${Number(match.avgAbsPct).toFixed(3)}% avg`
              : null;
          const heat = match.intensity ? String(match.intensity) : null;
          setNextCronLabel(
            [match.label || nextLabel, avg, heat].filter(Boolean).join(" · ")
          );
        }
      }
      if (leanParts.length) {
        // One window only (7 / 14 / 28), random each Home load
        setBookLeanSnippet(leanParts[Math.floor(Math.random() * leanParts.length)]);
      }
      try {
        const mi = await fetch(`/api/timing-macro-impact?_=${Date.now()}`, {
          cache: "no-store",
        });
        if (mi.ok) {
          const body = (await mi.json()) as { tips?: string[] };
          const macroTips = (body.tips || []).filter(
            (tip) => tip && String(tip).length > 15
          );
          if (macroTips.length) {
            setMacroTriviaSnippet(
              macroTips[Math.floor(Math.random() * macroTips.length)]
            );
          }
        }
      } catch {
        /* optional */
      }
      try {
        const wb = await fetch(`/api/timing-weekly-brief?_=${Date.now()}`, {
          cache: "no-store",
        });
        if (wb.ok) {
          const body = (await wb.json()) as {
            brief?: { didYouKnow?: string[]; monitorRules?: string[] };
          };
          const extra = [
            ...(body.brief?.didYouKnow || []),
            ...(body.brief?.monitorRules || []),
          ].filter((x) => x && String(x).length > 20);
          if (extra.length) tipsPool = tipsPool.concat(extra);
        }
      } catch {
        /* optional weekly brief */
      }
      if (tipsPool.length) {
        setDidYouKnow(tipsPool[Math.floor(Math.random() * tipsPool.length)]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const {
    coins,
    allCoins,
    targetAlerts,
    reviewSchedule,
    monitorCards,
    selectedCoins,
    setSelectedCoins,
    portfolio,
    daysHeldBySymbol,
    cycleStartBySymbol,
    openHoldingsBySymbol,
    lastCronRun,
    lastCronStatus,
    loading,
    error,
    canUpdatePrice,
    priceUpdateCoin,
    priceUpdateModalOpen,
    priceUpdateValue,
    setPriceUpdateValue,
    priceUpdateSubmitting,
    priceUpdateError,
    openPriceUpdateModal,
    closePriceUpdateModal,
    submitPriceUpdate,
    recentManualRecords,
    recentManualLoading,
    recentManualError,
    editingRecordId,
    editRecordValue,
    setEditRecordValue,
    editRecordSaving,
    editRecordError,
    startEditRecord,
    cancelEditRecord,
    saveEditRecord,
    alertRecords,
    alertModalOpen,
    closeAlertModal,
    cronTriggering,
    triggerCronManually,
    authenticated,
    journalEntries,
    journalLoading,
    journalError,
    addJournalEntry,
    updateJournalEntry,
    deleteJournalEntry,
} = useHomeLogic();

  /** Open bag symbols (trade replay preferred). */
  const heldSyms = useMemo(() => {
    const EPS = 1e-8;
    const set = new Set<string>();
    const open = openHoldingsBySymbol || {};
    for (const [sym, u] of Object.entries(open)) {
      if ((u ?? 0) > EPS) set.add(sym.toUpperCase());
    }
    if (Object.keys(open).length === 0) {
      for (const p of portfolio || []) {
        const sym = (p.symbol || "").toUpperCase();
        if (sym && (p.holdings ?? 0) > EPS) set.add(sym);
      }
    }
    return set;
  }, [openHoldingsBySymbol, portfolio]);

  // Monitored coins with no open bag · S→A→B→C (feeds the Entry monitor list below)
  const planMonitorCards = useMemo(() => {
    const list = (monitorCards || []).filter(
      (card) => !heldSyms.has(card.symbol.toUpperCase())
    );
    list.sort((a, b) => compareByTier(a.symbol, b.symbol, a.name, b.name));
    return list;
  }, [monitorCards, heldSyms]);

  /** Monitored + not held — for Entry monitor List B. */
  const watchPlanForPrompt = useMemo(() => {
    const fromCards = (planMonitorCards || [])
      .filter((c) => c.symbol)
      .map((c) => ({
        symbol: String(c.symbol).toUpperCase(),
        name: c.name || String(c.symbol).replace(/PHP$/i, ""),
        currentPrice: c.currentPrice ?? null,
      }));
    if (fromCards.length > 0) return fromCards;

    // Fallback: onMonitor + not held + still tracked (matches UI rules if monitorCards lagged)
    const out: { symbol: string; name: string; currentPrice: number | null }[] = [];
    for (const coin of allCoins || []) {
      const sym = String(coin.symbol || "").toUpperCase();
      if (!sym) continue;
      if ((coin as { trackingEnabled?: boolean }).trackingEnabled === false) continue;
      if (heldSyms.has(sym)) continue;
      const on =
        (coin as { onMonitor?: boolean }).onMonitor === true ||
        (!!coin.reviewUntil && (coin as { onMonitor?: boolean }).onMonitor !== false);
      if (!on) continue;
      out.push({
        symbol: sym,
        name: coin.name || sym.replace(/PHP$/i, ""),
        currentPrice: coin.currentPrice ?? null,
      });
    }
    return out;
  }, [planMonitorCards, allCoins, heldSyms]);

  /**
   * Held charts must use ALL open bags (not only onMonitor).
   * Before, only monitorCards appeared — so on phone you often only saw
   * the free list while BCH/ADA/etc. were missing from held/free.
   */
  /**
   * Same source of truth as Trade page: openHoldingsBySymbol is replayed from
   * buy/sell txs. Server portfolio alone was keeping TRUMP/XAUT as "held" after
   * full sells (stale residual rows). Tx trail wins.
   */
  const isForceClosedSym = (sym: string) => {
    const u = (sym || "").toUpperCase().replace(/PHP$/i, "");
    return u === "TRUMP" || u === "XAUT";
  };

  const { heldCostCards, heldFreeCards } = useMemo(() => {
    type Mini = {
      symbol: string;
      name: string;
      currentPrice: number | null;
      venue: string;
      holdings: number;
      spent: number;
    };
    const cost: Mini[] = [];
    const free: Mini[] = [];
    const seen = new Set<string>();
    const MIN_UNITS = 1e-6;
    const MIN_MARK_PHP = 50;
    const open = openHoldingsBySymbol || {};

    const rows = (portfolio || []).filter(
      (p: { symbol?: string }) => p.symbol && p.symbol !== "PHP"
    ) as {
      symbol: string;
      name?: string;
      venue?: string;
      holdings?: number;
      spent?: number;
      sold?: number;
      bought?: number;
      currentPrice?: number | null;
    }[];

    for (const pos of rows) {
      const sym = pos.symbol.toUpperCase();
      const venue = normalizeVenue(pos.venue);
      const key = portfolioKey(sym, venue);
      if (seen.has(key)) continue;
      seen.add(key);

      // User fully closed these (Trade shows 0.00) — never list until a real new buy
      if (isForceClosedSym(sym)) continue;

      /**
       * Holdings authority: transaction replay (openHoldingsBySymbol).
       * If txs say 0, do not show — even if /api portfolio still has a zombie row.
       */
      const txUnits =
        open[key] != null
          ? Number(open[key])
          : open[sym] != null
            ? Number(open[sym])
            : null;
      let holdings =
        txUnits != null ? (txUnits > MIN_UNITS ? txUnits : 0) : Number(pos.holdings) || 0;
      if (holdings <= MIN_UNITS) continue;

      const coin =
        allCoins.find((c) => c.symbol.toUpperCase() === sym) ||
        coins.find((c) => c.symbol.toUpperCase() === sym);
      const spent = Number(pos.spent) || 0;
      const sold = Number((pos as { sold?: number }).sold) || 0;
      const bought = Number((pos as { bought?: number }).bought) || 0;
      const price =
        Number(coin?.currentPrice ?? pos.currentPrice ?? 0) || 0;
      const mark = price > 0 ? holdings * price : spent > 0 ? spent : 0;
      if (price > 0 && mark < MIN_MARK_PHP) continue;

      const row: Mini = {
        symbol: sym,
        name: coin?.name || pos.name || sym.replace(/PHP$/i, ""),
        currentPrice: coin?.currentPrice ?? pos.currentPrice ?? null,
        venue,
        holdings,
        spent,
      };

      // Free / recovered: net spent cleared, still holding meaningful units
      if (spent <= 0) {
        free.push(row);
        continue;
      }

      if (bought > 0 && sold >= bought * 0.99 && mark < Math.max(MIN_MARK_PHP, bought * 0.01)) {
        continue;
      }
      const avg = holdings > 0 ? spent / holdings : 0;
      if (avg > 0 && price > 0 && price / avg > 5) {
        continue;
      }
      cost.push(row);
    }
    const unrealizedPct = (m: Mini) => {
      const price = Number(m.currentPrice) || 0;
      if (!(m.holdings > 0) || !(m.spent > 0) || !(price > 0)) return 0;
      const avg = m.spent / m.holdings;
      if (!(avg > 0)) return 0;
      return ((price - avg) / avg) * 100;
    };
    cost.sort((a, b) => unrealizedPct(a) - unrealizedPct(b));
    return { heldCostCards: cost, heldFreeCards: free };
  }, [allCoins, coins, portfolio, openHoldingsBySymbol]);

  const [movePctBySymbol, setMovePctBySymbol] = useState<Record<string, number>>({});
  const [homeAnalyticsBySym, setHomeAnalyticsBySym] = useState<Record<string, CoinAnalytics>>({});
  const [venueScores, setVenueScores] = useState<VenueScore[]>([]);

  const [directionCopied, setDirectionCopied] = useState(false);
  const [onHoldPromptCopied, setOnHoldPromptCopied] = useState(false);
  const [grokCatalystCopied, setGrokCatalystCopied] = useState(false);

  /** Direction anchors from monitor scan (BTC / ETH / XAUT) — live price from 3h poll coins list */
  const DIRECTION_ANCHORS = ["BTCPHP", "ETHPHP", "XAUTPHP"] as const;
  const [directionAnchors, setDirectionAnchors] = useState<DirectionAnchorHit[]>([]);

  const onMonitorSnapshot = useCallback((snap: HomeMonitorSnapshot | null) => {
    const list = (snap?.directionAnchors || []) as DirectionAnchorHit[];
    // Stable BTC → ETH → XAUT order; fill missing shells from universe price only
    const by = new Map(list.map((h) => [h.symbol.toUpperCase(), h]));
    const ordered: DirectionAnchorHit[] = DIRECTION_ANCHORS.map((sym) => {
      const hit = by.get(sym);
      if (hit) return hit;
      const coin =
        allCoins.find((c) => c.symbol.toUpperCase() === sym) ||
        coins.find((c) => c.symbol.toUpperCase() === sym);
      return {
        symbol: sym,
        name: coin?.name || sym.replace(/PHP$/i, ""),
        priceAtScan: coin?.currentPrice ?? 0,
        detail: "Run monitor scan to refresh bias / plan",
        score: 0,
        tags: ["direction"] as MonitorTag[],
        stayCount: 1,
      };
    });
    setDirectionAnchors(ordered);
  }, [allCoins, coins]);

  const copyDirectionAgent = async () => {
    const anchors = (["BTCPHP", "ETHPHP"] as const).map((sym) => {
      const coin =
        allCoins.find((c) => c.symbol.toUpperCase() === sym) ||
        coins.find((c) => c.symbol.toUpperCase() === sym);
      const pctNews =
        movePctBySymbol[sym] ?? movePctBySymbol[sym.replace(/PHP$/i, "")];
      const pctPoll =
        coin?.priceChangePct != null && Number.isFinite(coin.priceChangePct)
          ? coin.priceChangePct
          : null;
      const pct =
        pctPoll != null ? pctPoll : pctNews != null && Number.isFinite(pctNews) ? pctNews : null;
      return {
        sym,
        name: coin?.name || sym.replace(/PHP$/i, ""),
        price: coin?.currentPrice ?? null,
        pct,
        dir: coin?.priceDirection ?? null,
      };
    });
    const manilaNow = new Date().toLocaleString("en-US", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const todayManila = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
    const lines: string[] = [];
    lines.push("ROLE");
    lines.push(
      "You are a neutral crypto-market research assistant for a Philippines PHP spot trader (buy/sell only — no shorting, leverage, or margin)."
    );
    lines.push("");
    lines.push("PURPOSE");
    lines.push(
      "Explain **why BTC and ETH are moving (or stuck)** right now and over the next ~1–2 weeks, using **verified** news and scheduled catalysts."
    );
    lines.push(
      "Focus on **market-wide** drivers that historically move the whole crypto complex — not altcoin tips."
    );
    lines.push(
      "Examples of the kind of story we care about: **US equity risk** (S&P 500, Nasdaq, major indices), risk-on/off rotation between stocks and crypto, mega-cap tech moves, major tech/AI capital-markets events (IPO / public path), corporate treasury moves (Tesla-style), crypto ETF flow shocks, exchange failures, stablecoin stress, regulation/court dates, BTC/ETH upgrades, and macro prints (CPI/FOMC/NFP) that hit risk assets."
    );
    lines.push(
      "Equity ↔ crypto link (use carefully): when S&P 500 / Nasdaq sell off hard, BTC/ETH often risk-off with them; when equities rally on liquidity/risk appetite, crypto *may* follow — but correlation is regime-dependent, not a rule. Note divergences (crypto weak while S&P firm, or vice versa)."
    );
    lines.push(
      "Use BTC + ETH as **direction anchors only**. Do **not** recommend buying, selling, or trading BTC or ETH. Do **not** give individual altcoin buy signals."
    );
    lines.push("");
    lines.push("INPUT — app snapshot (Manila)");
    lines.push(`Timestamp: ${manilaNow}`);
    lines.push(`Analysis date: ${todayManila}`);
    for (const a of anchors) {
      const dir =
        a.dir === "up" ? "up" : a.dir === "down" ? "down" : a.pct != null && a.pct > 0 ? "up" : a.pct != null && a.pct < 0 ? "down" : "flat/unknown";
      const pctStr = a.pct != null && Number.isFinite(a.pct) ? `${a.pct >= 0 ? "+" : ""}${a.pct.toFixed(2)}%` : "n/a";
      const px = a.price != null && Number.isFinite(a.price) ? String(a.price) : "n/a";
      lines.push(
        `* ${a.name} (${a.sym}): price ${px} · direction ${dir} · change% ${pctStr} (app poll / last reading — treat as context, not proof)`
      );
    }
    lines.push("");
    lines.push("RESEARCH TASKS (live search required — no training-memory headlines)");
    lines.push("1. **Now / last ~72h** — What verified items are moving BTC and ETH?");
    lines.push("   Search: Bitcoin, Ethereum, BTC ETF flows, ETH ETF, major exchange, stablecoin, liquidations, SEC, Fed speakers.");
    lines.push("   **Equities (required):** S&P 500 and Nasdaq tone last ~72h — big up/down days, futures shocks, VIX spike; whether BTC/ETH moved with or against the index.");
    lines.push("   Also **cross-asset bridges**: AI/tech IPO or listing path, mega-cap treasury/crypto disclosures, payment rails.");
    lines.push("2. **Negative / security (required bucket)** — Hacks, exploits, bridge drains, exchange insolvency, withdrawal halts, stablecoin depeg, major lawsuit, enforcement actions.");
    lines.push("   Search last ~90d if still affecting risk appetite; last ~72h for active incidents. Prefer official post or two independent outlets.");
    lines.push("   Include these even if price already reacted — they explain risk-off tape and why alts may lag.");
    lines.push("3. **Next ~14–30 days** — Dated catalysts that could shake BTC/ETH (and thus alts):");
    lines.push("   FOMC / CPI / NFP / PCE if confirmed; ETF or court deadlines; known BTC/ETH network upgrades; major conference keynotes only if date is confirmed.");
    lines.push("4. **Narrative quality** — For each item: confirmed vs rumor; already-in-price vs still unfolding; risk-on / risk-off / mixed for crypto beta.");
    lines.push("5. If nothing solid after search → **none verified** for that bucket. Never invent dates, hacks, or IPO timelines.");
    lines.push("");
    lines.push("RULES");
    lines.push("- Neutral. Do not lean bullish. Weak/unclear evidence → MIXED or RISK-OFF posture for *alt exposure*, not a short recommendation.");
    lines.push("- Spot only: never recommend shorting or leverage.");
    lines.push("- Prefer primary sources and dated outlets; include links when available.");
    lines.push("- Do not invent news. Unverified → omit or label Unconfirmed and keep it out of the main table.");
    lines.push("- Do not treat XAUT/gold as required; ignore gold unless it clearly drives the BTC/ETH tape in the same window.");
    lines.push("");
    lines.push("OUTPUT");
    lines.push("1. **Verdict for alt risk backdrop:** RISK-ON / MIXED / RISK-OFF");
    lines.push("   Confidence: Low / Medium / High · Data quality: Good / Partial / Poor");
    lines.push("2. **Why BTC / ETH are moving (max 5 bullets)** — fact + source · date · risk-on/off/mixed");
    lines.push("2a. **Equities check** — 1–2 lines on S&P 500/Nasdaq vs BTC/ETH (aligned, diverging, or unclear) with source");
    lines.push("2b. **Security / negative** — bullet list or **none verified** after search (hacks, exploits, exchange/stablecoin stress, enforcement)");
    lines.push("3. **Forward calendar (max 6 lines)** — only confirmed dates:");
    lines.push("   `- **Watch date:** YYYY-MM-DD · event|integration|listing|unlock|hardfork · BTC or ETH short detail`");
    lines.push("   (Use this exact Watch date line shape so traders can paste into Coin watch dates if useful.)");
    lines.push("4. **Implication for PHP spot alts (one line only):** WAIT / SELECTIVE / RISK-ON (not a buy signal) / DEFENSIVE");
    lines.push("5. **Recheck by:** YYYY-MM-DD (Manila)");
    lines.push("6. Optional fenced markdown journal block with Agent, Verdict, Watch date lines, Notes — no price targets.");
    lines.push("");
    lines.push("STYLE: Concise, evidence-led, no hype, no BTC/ETH buy advice, no altcoin picks.");

    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setDirectionCopied(true);
      setTimeout(() => setDirectionCopied(false), 2000);
    } catch {
      /* ignore */
    }
  };


  // Price % from coin summary (cron polls) — no /api/news fetch
  useEffect(() => {
    const map: Record<string, number> = {};
    for (const c of allCoins || []) {
      const sym = (c.symbol || "").toUpperCase();
      if (!sym) continue;
      const pct = c.priceChangePct;
      if (pct != null && Number.isFinite(Number(pct))) {
        map[sym] = Number(pct);
        map[sym.replace(/PHP$/i, "")] = Number(pct);
      }
    }
    setMovePctBySymbol(map);
  }, [allCoins, lastCronRun]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/transactions", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const rows = buildCoinAnalytics(data.portfolio || [], data.transactions || []);
        const map: Record<string, CoinAnalytics> = {};
        for (const r of rows) {
          // Prefer portfolioKey when multiple venues share a symbol
          const k = portfolioKey(r.symbol, r.venue || "coins_ph");
          map[k] = r;
          // Legacy symbol-only lookup (last venue wins) for older card paths
          map[r.symbol.toUpperCase()] = r;
        }
        setHomeAnalyticsBySym(map);
        setVenueScores(buildVenueScores(rows));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lastCronRun]);

    const openHoldings = useMemo(() => {
    return (portfolio || []).filter(
      (row: { symbol?: string; holdings?: number }) =>
        row.symbol && row.symbol !== "PHP" && (row.holdings ?? 0) > 0
    ) as { symbol: string; holdings?: number; currentPrice?: number | null }[];
  }, [portfolio]);

  return (
    <div>
      <NewRecordModal open={alertModalOpen} records={alertRecords} onClose={closeAlertModal} />

      <PriceUpdateModal
        open={priceUpdateModalOpen}
        coin={priceUpdateCoin}
        value={priceUpdateValue}
        onValueChange={setPriceUpdateValue}
        onSave={submitPriceUpdate}
        saving={priceUpdateSubmitting}
        error={priceUpdateError}
        onClose={closePriceUpdateModal}
        recentRecords={recentManualRecords}
        recentLoading={recentManualLoading}
        recentError={recentManualError}
        editingId={editingRecordId}
        editValue={editRecordValue}
        onEditValueChange={setEditRecordValue}
        editSaving={editRecordSaving}
        editError={editRecordError}
        onStartEdit={startEditRecord}
        onCancelEdit={cancelEditRecord}
        onSaveEdit={saveEditRecord}
      />

      {/* Attention board — not a second chart */}
      {/* <div className="mb-4 flex flex-wrap items-center gap-2 text-[11px]">
        <Link
          href="/chart"
          className="rounded-md border border-purple-200 bg-purple-50 px-2.5 py-1 font-semibold text-purple-800 hover:bg-purple-100"
        >
          📈 Spot
        </Link>
        <Link
          href="/structure"
          className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-800 hover:bg-indigo-100"
        >
          🔎 3h Structure
        </Link>
        <Link
          href="/catalysts"
          className="rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1 font-semibold text-sky-800 hover:bg-sky-100"
        >
          🌐 Catalysts
        </Link>
        <Link
          href="/trade"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-800 hover:bg-emerald-100"
        >
          💼 Portfolio
        </Link>
        <span className="text-gray-400 ml-1">
          Suggested Spot scan: ~08:15 &amp; ~20:15 Manila
        </span>
      </div> */}

      {/* {openHoldings.length > 0 && (
        <div className="mb-4 rounded-lg border border-indigo-100 bg-indigo-50/50 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wide text-indigo-900">
              Open positions ({openHoldings.length})
            </span>
            <Link href="/trade" className="text-[11px] font-semibold text-indigo-700 hover:underline">
              Portfolio →
            </Link>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {openHoldings.slice(0, 16).map((row) => (
              <span
                key={row.symbol}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-white px-2 py-1 text-[11px]"
              >
                <span className="font-bold text-indigo-950">{row.symbol}</span>
                <Link
                  href={`/chart?symbol=${encodeURIComponent(row.symbol)}`}
                  className="font-semibold text-purple-700 hover:underline"
                >
                  Spot
                </Link>
                <span className="text-gray-300">|</span>
                <Link
                  href={`/structure?symbol=${encodeURIComponent(row.symbol)}`}
                  className="font-semibold text-indigo-700 hover:underline"
                >
                  3h
                </Link>
              </span>
            ))}
          </div>
        </div>
      )} */}

      {/* Header section with Title and Run Cron Button */}
      <div className="mb-6 flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold text-gray-900">Coin Prices</h1>
        </div>
      </div>

      {error ? (
        <AlertBanner variant="error" message={`Failed to load data: ${error}`} />
      ) : (
        <div className="mb-3 space-y-2">
          <AlertBanner
            variant={bannerVariant(lastCronStatus)}
            message={`Last cron run: ${formatDateTime(lastCronRun)} · Next: ${nextCronLabel}`}
          />
          {bookLeanSnippet && (
            <AlertBanner variant="info" message={bookLeanSnippet} />
          )}
          {macroTriviaSnippet && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/90 px-3 py-2 text-[12px] text-amber-950">
              <p className="leading-snug">
                <span className="font-bold text-amber-900">Macro trivia · </span>
                {macroTriviaSnippet}
              </p>
              <p className="mt-1 text-[10px] text-amber-800/80">
                From Timing · last CPI/NFP/FOMC impact · alts only ·{" "}
                <a href="/timing" className="font-bold underline">
                  Timing →
                </a>
              </p>
            </div>
          )}
          {didYouKnow && (
            <div className="rounded-lg border border-violet-200 bg-violet-50 px-3 py-2.5 text-sm text-violet-950">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <span className="font-bold text-violet-800">Did you know · </span>
                  <span className="text-violet-900/90">{didYouKnow}</span>
                </div>
                <Link
                  href="/timing"
                  className="shrink-0 rounded-md border border-violet-300 bg-white px-2.5 py-1 text-[11px] font-bold text-violet-900 hover:bg-violet-100"
                >
                  Timing →
                </Link>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Lifetime realized per venue (Coins.ph · Maya · GCash · GoTyme) */}
      {!loading && <HomeVenueScorecard scores={venueScores} />}

      {/* Direction anchors — BTC / ETH / XAUT from monitor scan + live 3h price */}
      {!loading && (
        <div className="mb-6 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Market direction anchors</h3>
              <p className="text-[11px] text-slate-500 max-w-xl">
                <span className="font-semibold">BTC · ETH · XAUT</span> — updated when you run{" "}
                <span className="font-semibold">Monitor scan</span>. Tags / bias / entry plan from that
                scan; <span className="font-semibold">Now</span> price follows the latest 3h poll.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void copyDirectionAgent()}
              className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-900 hover:bg-indigo-100"
            >
              {directionCopied ? "✅ Copied" : "📋 Direction agent"}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(directionAnchors.length
              ? directionAnchors
              : DIRECTION_ANCHORS.map((sym) => {
                  const coin =
                    allCoins.find((c) => c.symbol.toUpperCase() === sym) ||
                    coins.find((c) => c.symbol.toUpperCase() === sym);
                  return {
                    symbol: sym,
                    name: coin?.name || sym.replace(/PHP$/i, ""),
                    priceAtScan: coin?.currentPrice ?? 0,
                    detail: "Run monitor scan to refresh bias / plan",
                    score: 0,
                    tags: ["direction"] as MonitorTag[],
                    stayCount: 1,
                  } as DirectionAnchorHit;
                })
            ).map((hit) => {
              const sym = hit.symbol.toUpperCase();
              const coin =
                allCoins.find((c) => c.symbol.toUpperCase() === sym) ||
                coins.find((c) => c.symbol.toUpperCase() === sym);
              const now =
                coin?.currentPrice != null && coin.currentPrice > 0
                  ? coin.currentPrice
                  : null;
              const scan = hit.priceAtScan > 0 ? hit.priceAtScan : now ?? 0;
              const ch =
                now != null && scan > 0 ? ((now - scan) / scan) * 100 : null;
              const stay = Math.max(1, hit.stayCount ?? 1);
              const plan = hit.tradePlan;
              const tagMeta: Record<string, { label: string; className: string }> = {
                support: { label: "30d support", className: "border-sky-200 bg-sky-50 text-sky-900" },
                rsi: { label: "RSI oversold", className: "border-violet-200 bg-violet-50 text-violet-900" },
                sma20: { label: "Near 20 SMA", className: "border-amber-200 bg-amber-50 text-amber-900" },
                long: { label: "LONG", className: "border-emerald-200 bg-emerald-50 text-emerald-900" },
                bullish: { label: "Bullish", className: "border-teal-200 bg-teal-50 text-teal-900" },
                bearish: { label: "Bearish", className: "border-rose-200 bg-rose-50 text-rose-900" },
                direction: { label: "Direction", className: "border-slate-200 bg-slate-50 text-slate-700" },
              };
              return (
                <div
                  key={sym}
                  className="rounded-xl border border-slate-200 bg-slate-50/40 p-3 shadow-sm"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900 truncate">
                        {hit.name}{" "}
                        <span className="font-mono text-[10px] font-semibold text-slate-500">
                          {sym}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {(hit.tags || ["direction"])
                          .filter((tg) => tg !== "direction")
                          .map((tg) => {
                            const meta = tagMeta[tg] || {
                              label: tg,
                              className: "border-slate-200 bg-white text-slate-700",
                            };
                            const label = stay >= 2 ? `${meta.label} · ${stay}×` : meta.label;
                            return (
                              <span
                                key={tg}
                                className={`rounded border px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide ${meta.className}`}
                              >
                                {label}
                              </span>
                            );
                          })}
                        {!(hit.tags || []).filter((tg) => tg !== "direction").length && (
                          <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[9px] font-bold text-slate-500">
                            Run scan
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-slate-600 leading-snug">{hit.detail}</p>
                    </div>
                    <Link
                      href={`/chart?symbol=${encodeURIComponent(sym)}`}
                      className="shrink-0 rounded-md bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-indigo-700"
                    >
                      Spot →
                    </Link>
                  </div>

                  <div className="mt-2 flex flex-wrap items-end justify-between gap-2 border-t border-slate-100 pt-2">
                    <div className="font-mono text-[11px] text-slate-600">
                      <span className="font-semibold text-slate-500">
                        {stay > 1 ? "First scan" : "Scan"}
                      </span>{" "}
                      {scan > 0 ? formatPhp(scan) : "—"}
                      <span className="text-slate-400">→</span>
                      <span className="font-semibold text-slate-800">Now </span>
                      {now != null ? formatPhp(now) : "—"}
                    </div>
                    {ch != null && Number.isFinite(ch) && (
                      <span
                        className={`text-xs font-extrabold tabular-nums ${
                          ch > 0 ? "text-emerald-700" : ch < 0 ? "text-rose-700" : "text-slate-500"
                        }`}
                      >
                        {ch > 0 ? "▲" : ch < 0 ? "▼" : ""} {ch >= 0 ? "+" : ""}
                        {ch.toFixed(2)}%
                      </span>
                    )}
                  </div>

                  {plan && (
                    <div
                      className={`mt-2 rounded-md border px-2 py-1.5 text-[10px] ${
                        plan.side === "short"
                          ? "border-rose-200 bg-rose-50/80 text-rose-950"
                          : "border-emerald-200 bg-emerald-50/80 text-emerald-950"
                      }`}
                    >
                      <span className="font-extrabold uppercase">
                        {plan.side === "short" ? "SHORT plan" : "LONG plan"}
                      </span>
                      <span className="mx-1 text-slate-400">·</span>
                      Entry ~{formatPhp(plan.entry)}
                      <span className="mx-1 text-slate-400">·</span>
                      Stop ~{formatPhp(plan.stop)}
                      {plan.target != null && (
                        <>
                          <span className="mx-1 text-slate-400">·</span>
                          Target ~{formatPhp(plan.target)}
                        </>
                      )}
                      {plan.note && (
                        <div className="mt-0.5 text-[10px] opacity-90">{plan.note}</div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Line charts: always show 1–3 shells (empty state if no coins) */}
      {!loading && (
        <div className="mb-6 space-y-4">
          <section className="scroll-mt-20 rounded-xl border-2 border-indigo-200 bg-indigo-50/40 p-4 shadow-sm">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-base font-extrabold text-indigo-950">1 · On hold · with cost</h2>
                <p className="mt-0.5 text-[11px] text-indigo-900/80">
                  Open bags with remaining cost basis — unrealized vs average, days held, and either upside
                  tiers (if in profit) or downside levels (if underwater) — never both. Confirm on Spot.
                </p>
              </div>
              <button
                type="button"
                disabled={heldCostCards.length === 0}
                onClick={async () => {
                  const text = buildOnHoldNewsPrompt(heldCostCards);
                  try {
                    await navigator.clipboard.writeText(text);
                    setOnHoldPromptCopied(true);
                    window.setTimeout(() => setOnHoldPromptCopied(false), 2000);
                  } catch {
                    /* ignore */
                  }
                }}
                className="shrink-0 rounded-md border border-indigo-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-indigo-900 hover:bg-indigo-100 disabled:opacity-50"
                title="Copy agent prompt: current + next 30d news only (no add advice)"
              >
                {onHoldPromptCopied ? "✅ Copied" : "📋 On-hold news prompt"}
              </button>
            </div>
            {heldCostCards.length === 0 ? (
              <p className="text-[11px] text-indigo-800/70">
                No open bags with remaining cost (or trades still loading).
              </p>
            ) : (
              <div className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-2 -mx-1 px-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:snap-none sm:pb-0 sm:px-0">
                {heldCostCards
                  .filter((card) => !isForceClosedSym(card.symbol))
                  .map((card) => {
                  const sym = card.symbol.toUpperCase();
                  const venue = normalizeVenue((card as { venue?: string }).venue);
                  const bagKey = portfolioKey(sym, venue);
                  const coin =
                    allCoins.find((c) => c.symbol.toUpperCase() === sym) ||
                    coins.find((c) => c.symbol.toUpperCase() === sym);
                  const pos = (portfolio || []).find(
                    (p: { symbol?: string; venue?: string }) =>
                      (p.symbol || "").toUpperCase() === sym &&
                      normalizeVenue(p.venue) === venue
                  ) as
                    | {
                        holdings?: number;
                        spent?: number;
                        currentPrice?: number | null;
                        venue?: string;
                      }
                    | undefined;
                  const holdings =
                    Number(
                      pos?.holdings ??
                        (card as { holdings?: number }).holdings ??
                        openHoldingsBySymbol?.[bagKey] ??
                        0
                    ) || 0;
                  const spent =
                    Number(pos?.spent ?? (card as { spent?: number }).spent ?? 0) || 0;
                  // Poll mark (same as Spot) — not portfolio live quote
                  const price =
                    Number(coin?.currentPrice ?? card.currentPrice ?? 0) || 0;
                  const avg = holdings > 0 && spent > 0 ? spent / holdings : null;
                  const mtm = holdings > 0 && price > 0 ? holdings * price : null;
                  const pnlPhp = mtm != null && spent > 0 ? mtm - spent : null;
                  const pnlPct =
                    avg != null && avg > 0 && price > 0 ? ((price - avg) / avg) * 100 : null;
                  const daysHeld = daysHeldBySymbol?.[bagKey] ?? daysHeldBySymbol?.[sym] ?? null;
                  const cycleStart =
                    cycleStartBySymbol?.[bagKey] ?? cycleStartBySymbol?.[sym] ?? null;
                  const sinceLabel = cycleStart
                    ? new Date(cycleStart).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      })
                    : null;
                  const ladder =
                    avg != null && avg > 0
                      ? buildProfitTargets(avg, price)
                      : { upside: [], downside: [], tier: 1 as const, tierLabel: "", mode: "upside" as const };
                  const targets = ladder.upside;
                  const downTargets = ladder.downside;
                  const mae: HoldMae | null =
                    typeof window !== "undefined" && avg != null && avg > 0 && price > 0
                      ? updateHoldMae(`${sym}::${venue}`, avg, price)
                      : null;
                  const maeBadge = formatMaeBadge(mae);
                  return (
                    <div
                      key={bagKey}
                      className="snap-center shrink-0 w-[min(92vw,22rem)] sm:w-auto sm:shrink rounded-xl border border-indigo-200 bg-white p-3 shadow-sm"
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-extrabold text-slate-900">
                            {card.name}{" "}
                            <span className="font-mono text-[11px] font-semibold text-indigo-700">
                              {sym}
                            </span>{" "}
                            <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                              {venueLabel(venue)}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-600">
                            Now{" "}
                            <span className="font-semibold tabular-nums text-slate-900">
                              {price > 0 ? formatPhp(price) : "—"}
                            </span>
                            {avg != null && (
                              <>
                                {" "}
                                · Avg{" "}
                                <span className="font-semibold tabular-nums">{formatPhp(avg)}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <Link
                          href={`/chart?symbol=${encodeURIComponent(sym)}`}
                          className="shrink-0 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-700"
                        >
                          Spot →
                        </Link>
                      </div>

                      <div className="mb-2 rounded-lg border border-slate-100 bg-slate-50/80 px-2.5 py-2">
                        <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                          Unrealized vs average
                        </div>
                        <div
                          className={`text-sm font-extrabold tabular-nums ${
                            (pnlPct ?? 0) >= 0 ? "text-emerald-700" : "text-rose-700"
                          }`}
                        >
                          {pnlPct != null
                            ? `${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%`
                            : "—"}
                          {pnlPhp != null && (
                            <span className="ml-1 text-xs font-bold">
                              ({pnlPhp >= 0 ? "+" : ""}
                              {formatPhp(pnlPhp)})
                            </span>
                          )}
                        </div>
                        {maeBadge && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <span className="rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                              {maeBadge}
                            </span>
                            {pnlPct != null &&
                              mae &&
                              pnlPct / 100 > mae.worstPct + 0.01 && (
                                <span className="rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                                  {pnlPct >= 0
                                    ? "Recovered · wait paid off"
                                    : "Recovering toward avg"}
                                </span>
                              )}
                          </div>
                        )}
                        {(daysHeld != null || sinceLabel) && (
                          <div className="mt-1 text-[11px] text-slate-600">
                            Days held:{" "}
                            <span className="font-semibold text-slate-900">
                              {daysHeld != null ? `${daysHeld}d` : "—"}
                            </span>
                            {sinceLabel ? ` since ${sinceLabel}` : ""}
                          </div>
                        )}
                      </div>

                      {(targets.length > 0 || downTargets.length > 0) && (
                        <div>
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
                            <div
                              className={`text-[10px] font-bold uppercase tracking-wide ${
                                ladder.mode === "downside" ? "text-rose-700" : "text-slate-500"
                              }`}
                            >
                              {ladder.mode === "downside"
                                ? `Downside vs avg · ${ladder.tierLabel}`
                                : `Upside vs avg · ${ladder.tierLabel}`}
                            </div>
                            {ladder.mode === "upside" && ladder.tier === 3 && (
                              <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                Near +60% · consider trim
                              </span>
                            )}
                          </div>
                          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                            {(ladder.mode === "downside" ? downTargets : targets).map((tg) => {
                              const bagValue = holdings * tg.price;
                              const profitPhp = bagValue - spent;
                              const isDown = ladder.mode === "downside";
                              const levels = isDown ? downTargets : targets;
                              const already = isDown
                                ? price > 0 && price <= tg.price
                                : price >= tg.price;
                              // Current stage = last reached level (deepest for down, highest for up)
                              const reached = levels.filter((l) =>
                                isDown
                                  ? price > 0 && price <= l.price
                                  : price >= l.price
                              );
                              const currentStagePct =
                                reached.length > 0 ? reached[reached.length - 1].pct : null;
                              const isCurrentStage =
                                currentStagePct != null && tg.pct === currentStagePct;
                              const touchedBefore =
                                isDown && levelWasTouched(mae, tg.pct);
                              const recoveredPast =
                                isDown &&
                                touchedBefore &&
                                price > 0 &&
                                price > tg.price;
                              const need =
                                price > 0 ? ((tg.price - price) / price) * 100 : null;
                              return (
                                <div
                                  key={`${isDown ? "dn" : "up"}-${tg.label}`}
                                  className={`rounded-lg border border-slate-200 px-2 py-2 text-center transition ${
                                    isCurrentStage
                                      ? isDown
                                        ? "bg-rose-100"
                                        : "bg-emerald-100"
                                      : recoveredPast
                                        ? "bg-sky-50"
                                        : already
                                          ? isDown
                                            ? "bg-rose-50"
                                            : "bg-emerald-50"
                                          : "bg-white"
                                  }`}
                                >
                                  <div
                                    className={`text-[10px] font-bold ${
                                      already
                                        ? isDown
                                          ? "text-rose-900"
                                          : "text-emerald-800"
                                        : isDown
                                          ? "text-rose-600"
                                          : "text-slate-500"
                                    }`}
                                  >
                                    {isCurrentStage
                                      ? "● "
                                      : recoveredPast
                                        ? "↑ "
                                        : already
                                          ? isDown
                                            ? "▼ "
                                            : "✓ "
                                          : touchedBefore && isDown
                                            ? "◇ "
                                            : ""}
                                    {tg.label}
                                  </div>
                                  <div
                                    className={`font-mono text-xs font-bold ${
                                      already
                                        ? isDown
                                          ? "text-rose-950"
                                          : "text-emerald-950"
                                        : "text-slate-900"
                                    }`}
                                  >
                                    {formatPhp(tg.price)}
                                  </div>
                                  <div
                                    className={`mt-0.5 text-[10px] font-semibold ${
                                      already
                                        ? isDown
                                          ? "text-rose-800"
                                          : "text-emerald-800"
                                        : isDown
                                          ? "text-rose-800"
                                          : "text-indigo-800"
                                    }`}
                                  >
                                    Bag {formatPhp(bagValue)}
                                  </div>
                                  <div
                                    className={`text-[10px] font-semibold ${
                                      profitPhp >= 0 ? "text-emerald-700" : "text-rose-700"
                                    }`}
                                  >
                                    {profitPhp >= 0 ? "+" : ""}
                                    {formatPhp(profitPhp)} P&L
                                  </div>
                                  <div
                                    className={`mt-0.5 text-[10px] font-extrabold ${
                                      isCurrentStage
                                        ? isDown
                                          ? "rounded bg-rose-600 px-1 py-0.5 text-white"
                                          : "rounded bg-emerald-600 px-1 py-0.5 text-white"
                                        : recoveredPast
                                          ? "rounded bg-sky-600 px-1.5 py-0.5 text-white shadow-sm"
                                          : already
                                            ? isDown
                                              ? "rounded bg-rose-500/90 px-1 py-0.5 text-white"
                                              : "rounded bg-emerald-600 px-1 py-0.5 text-white"
                                            : touchedBefore && isDown
                                              ? "rounded bg-violet-600 px-1 py-0.5 text-white"
                                              : isDown
                                                ? "text-rose-600"
                                                : "text-amber-700"
                                    }`}
                                  >
                                    {isCurrentStage
                                      ? "You are here"
                                      : recoveredPast
                                        ? "↑ Held · recovered"
                                        : already
                                          ? isDown
                                            ? touchedBefore
                                              ? "Passed · floor"
                                              : "Passed"
                                            : "Reached"
                                          : touchedBefore && isDown
                                            ? "Touched before"
                                            : need != null
                                              ? `${need >= 0 ? "+" : ""}${need.toFixed(1)}% from now`
                                              : "—"}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}


                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="scroll-mt-20 rounded-xl border-2 border-emerald-200 bg-emerald-50/40 p-4 shadow-sm">
            <div className="mb-3">
              <h2 className="text-base font-extrabold text-emerald-950">2 · Free / recovered</h2>
              <p className="mt-0.5 text-[11px] text-emerald-900/80">
                Open leftovers after cost recovered (house money) — still track mark, avg reference, and
                open P&L. Confirm on Spot.
              </p>
            </div>
            {heldFreeCards.length === 0 ? (
              <p className="text-[11px] text-emerald-800/70">No free / recovered leftovers right now.</p>
            ) : (
              <div className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-2 -mx-1 px-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:snap-none sm:pb-0 sm:px-0">
                {heldFreeCards
                  .filter((card) => !isForceClosedSym(card.symbol))
                  .map((card) => {
                  const sym = card.symbol.toUpperCase();
                  const venue = normalizeVenue((card as { venue?: string }).venue);
                  const bagKey = portfolioKey(sym, venue);
                  const coin =
                    allCoins.find((c) => c.symbol.toUpperCase() === sym) ||
                    coins.find((c) => c.symbol.toUpperCase() === sym);
                  const an = homeAnalyticsBySym[bagKey] || homeAnalyticsBySym[sym];
                  const holdings =
                    an?.holdings ??
                    Number(openHoldingsBySymbol?.[bagKey] ?? openHoldingsBySymbol?.[sym] ?? 0) ??
                    0;
                  // Same source as Spot: last poll on Coin summary — NOT portfolio live fetch
                  // (portfolio can differ from Coins.ph poll and made Home look "wrong").
                  const price =
                    Number(coin?.currentPrice ?? card.currentPrice ?? 0) || 0;
                  const avg = an?.avgCost ?? null;
                  const daysHeld = an?.daysSinceFirstBuy ?? daysHeldBySymbol?.[sym] ?? null;
                  const nowPx = price > 0 ? price : null;
                  // Recompute open P&L with poll mark so % matches Spot
                  const openPnl =
                    holdings > 0 && avg != null && avg > 0 && price > 0
                      ? holdings * (price - avg)
                      : an?.unrealizedPnl ?? null;
                  const openPct =
                    holdings > 0 && avg != null && avg > 0 && price > 0
                      ? ((price - avg) / avg) * 100
                      : an?.unrealizedPct ?? null;
                  return (
                    <div
                      key={sym}
                      className="snap-center shrink-0 w-[min(92vw,22rem)] sm:w-auto sm:shrink rounded-xl border border-emerald-200 bg-white p-3 shadow-sm"
                    >
                      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-extrabold text-slate-900">
                            {card.name}
                            <span className="ml-1 font-mono text-[11px] font-semibold text-emerald-700">
                              {sym}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] font-semibold text-emerald-900">
                            {holdings > 0
                              ? `${holdings.toLocaleString(undefined, { maximumFractionDigits: 8 })} coins · Free`
                              : "Free"}
                          </div>
                        </div>
                        <Link
                          href={`/chart?symbol=${encodeURIComponent(sym)}`}
                          className="shrink-0 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                        >
                          Spot →
                        </Link>
                      </div>

                      <div
                        className={`mb-2 text-sm font-extrabold tabular-nums ${
                          (openPct ?? openPnl ?? 0) >= 0 ? "text-emerald-700" : "text-rose-700"
                        }`}
                      >
                        {openPct != null
                          ? `${openPct >= 0 ? "+" : ""}${openPct.toFixed(2)}%`
                          : "—"}
                        {openPnl != null && (
                          <span className="ml-1 text-xs font-bold">
                            ({openPnl >= 0 ? "+" : ""}
                            {formatPhp(openPnl)})
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] text-slate-700 sm:grid-cols-3">
                        <div>
                          <span className="text-slate-500">Held</span>{" "}
                          <span className="font-semibold text-slate-900">
                            {daysHeld != null ? `${daysHeld}d` : "—"}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Avg</span>{" "}
                          <span className="font-semibold tabular-nums text-slate-900">
                            {avg != null ? formatPhp(avg) : "—"}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Open</span>{" "}
                          <span
                            className={`font-semibold tabular-nums ${
                              (openPnl ?? 0) >= 0 ? "text-emerald-700" : "text-rose-700"
                            }`}
                          >
                            {openPnl != null
                              ? `${openPnl >= 0 ? "+" : ""}${formatPhp(openPnl)}`
                              : "—"}
                          </span>
                        </div>
                        <div className="col-span-2 sm:col-span-3">
                          <span className="text-slate-500">now</span>{" "}
                          <span className="font-semibold tabular-nums text-slate-900">
                            {nowPx != null ? formatPhp(nowPx) : "—"}
                          </span>
                        </div>
                      </div>

                      <MiniBarometer
                        symbol={sym}
                        price={nowPx}
                        avg={avg != null && avg > 0 ? avg : null}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </section>

</div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading coins">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm animate-pulse">
              <div className="flex items-start justify-between gap-2 mb-3">
                <div>
                  <div className="h-4 w-28 rounded bg-gray-200 mb-1.5" />
                  <div className="h-3 w-16 rounded bg-gray-100" />
                </div>
                <div className="h-6 w-16 rounded bg-gray-200" />
              </div>
              <div className="h-7 w-32 rounded bg-gray-200 mb-3" />
              <div className="space-y-2 mb-3">
                <div className="h-3 w-full rounded bg-gray-100" />
                <div className="h-3 w-4/5 rounded bg-gray-100" />
              </div>
              <div className="flex flex-wrap gap-2 pt-2 border-t border-gray-100">
                <div className="h-7 w-16 rounded bg-gray-100" />
                <div className="h-7 w-16 rounded bg-gray-100" />
                <div className="h-7 w-20 rounded bg-gray-100" />
              </div>
            </div>
          ))}
        </div>
      ) : coins.length === 0 && !error ? (
        <>
          {selectedCoins.length > 0 && (
            <p className="rounded-lg border border-gray-200 bg-white px-4 py-6 text-center text-sm text-gray-500 shadow-sm">
              No coins match your filter.
            </p>
          )}
        </>
      ) : (
        <>
          <p className="mb-3 text-xs text-gray-500">
            Open Spot on a card for chart and technicals. Direction anchors above are not buy targets.
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {coins.map((coin) => (
              <CoinCard key={coin.id} coin={coin} canUpdatePrice={canUpdatePrice} onUpdatePriceClick={openPriceUpdateModal} />
            ))}
          </div>
        </>
      )}

      {/* 2a) Coin watch dates from journals */}
      <HomeMonitorBoard
        universe={(allCoins || []).filter(
          (c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false
        )}
        watchPlanCoins={watchPlanForPrompt}
        onSnapshot={onMonitorSnapshot}
      />

          <HomeCoinWatchDates journalEntries={journalEntries} allCoins={allCoins} />

      {/* 2b) Macro watch */}
      <HomeMacroWatch />

      {/* 3) General journal + Grok lead-dev catalyst prompt */}
      <div className="mt-8 rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-gray-900">
              🌍 General Market Journal &amp; Notes
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Track macro updates, news, and notes not tied to a specific coin.
            </p>
          </div>
        </div>

        <div className="mb-4 rounded-lg border border-violet-200 bg-violet-50/80 px-3 py-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-violet-950">
                Grok · nearest catalysts (lead developer)
              </p>
              <p className="mt-0.5 text-[11px] leading-snug text-violet-900/80">
                Paste into <strong>this Grok chat</strong> only — not Google / other models.
                Asks for dated unlocks, hardforks, votes next ~30d across tracked coins, with
                journal-ready <code className="text-[10px]">Watch date</code> lines.
              </p>
            </div>
            <button
              type="button"
              className="shrink-0 rounded-md border border-violet-300 bg-white px-3 py-1.5 text-[11px] font-bold text-violet-900 shadow-sm hover:bg-violet-100 disabled:opacity-50"
              disabled={grokCatalystCopied}
              onClick={async () => {
                const tracked = (allCoins || []).filter(
                  (c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false
                );
                const text = buildGrokNearestCatalystPrompt(
                  tracked.map((c) => ({ symbol: c.symbol, name: c.name }))
                );
                try {
                  await navigator.clipboard.writeText(text);
                  setGrokCatalystCopied(true);
                  window.setTimeout(() => setGrokCatalystCopied(false), 2500);
                } catch {
                  /* ignore */
                }
              }}
            >
              {grokCatalystCopied ? "✅ Copied" : "📋 Copy Grok catalyst prompt"}
            </button>
          </div>
        </div>

        <JournalSidebar
          entries={(journalEntries || []).filter(
            (e) =>
              !e.symbol &&
              !/^LONG-SCAN\b/i.test((e.title || "").trim()) &&
              !(e.title || "").trim().startsWith("[LONG-SCAN]")
          )}
          loading={journalLoading}
          error={journalError}
          defaultSymbol=""
          authenticated={authenticated}
          onAdd={addJournalEntry}
          onDelete={deleteJournalEntry}
          onUpdate={updateJournalEntry}
        />
      </div>
    </div>
  );
}
