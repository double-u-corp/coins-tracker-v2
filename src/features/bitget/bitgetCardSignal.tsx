import type { Analysis, Timeframe } from "@/lib/bitgetSignals";

export type SignalResult = {
  error?: string;
  signal?: string;
  bias?: string;
  score?: number | null;
  confidence?: number;
  conflict?: boolean;
  timeframes?: Record<Timeframe, Analysis | null>;
  updatedAt?: string;
  streak?: number;
  streakTs?: number;
  watch?: { side: string; price: number; pullback: boolean } | null;
};

export function sideOf(s?: SignalResult): "LONG" | "SHORT" | "MONITOR" | "WAIT" | null {
  if (!s || s.error) return null;
  if (s.signal === "LONG" || s.signal === "SHORT") return s.signal;
  return s.watch ? "MONITOR" : "WAIT";
}

/** Counts consecutive 1H candles with the same side, so repeat clicks don't inflate it. */
export function withStreak(now: SignalResult, before?: SignalResult): SignalResult {
  const side = sideOf(now);
  const ts = now.timeframes?.["1H"]?.candleTs;
  if (!side || !ts) return now;
  const same = sideOf(before) === side && before?.streakTs != null && ts - before.streakTs <= 36e5;
  const streak = same ? (before!.streak ?? 1) + (ts > before!.streakTs! ? 1 : 0) : 1;
  return { ...now, streak, streakTs: ts };
}

/** 1H levels: enter near the 20 SMA, stop 1.5 ATR away, target 2x the risk. */
function plan(h: Analysis, dir: 1 | -1) {
  if (h.atr == null) return null;
  const pullback = (h.close - h.sma20) * dir > 0.5 * h.atr;
  const entry = pullback ? h.sma20 : h.close;
  const sl = entry - dir * 1.5 * h.atr;
  const tp = entry + dir * 3 * h.atr;
  const wall = dir > 0 ? h.resistance : h.support;
  return { entry, sl, tp, wall, pullback, blocked: (tp - wall) * dir > 0 };
}

const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });

export default function CardSignal({ s, price }: { s?: SignalResult; price?: number | null }) {
  if (!s) return <p className="mt-2 text-[11px] text-slate-500">No suggestion yet. Fetch to scan.</p>;
  if (s.error) return <p className="mt-2 text-[11px] text-rose-700">Signal unavailable: {s.error}</p>;
  const h = s.timeframes?.["1H"];
  const side = sideOf(s);
  const p = h && (side === "LONG" || side === "SHORT") ? plan(h, side === "LONG" ? 1 : -1) : null;
  const frames = Object.values(s.timeframes ?? {});
  const bulls = frames.filter((a) => a?.direction === "Bullish").length;
  const bears = frames.filter((a) => a?.direction === "Bearish").length;
  const label = side === "MONITOR" ? `MONITOR ${s.watch!.side}` : side ?? "WAIT";
  const cls = label === "LONG" ? "bg-emerald-600 text-white" : label === "SHORT" ? "bg-rose-600 text-white" : side === "MONITOR" ? "bg-amber-300 text-slate-900" : "bg-slate-200 text-slate-800";
  return (
    <div className="mt-2 rounded-md border border-slate-200 bg-white p-2 text-[11px] text-slate-700">
      <div className="flex items-center justify-between gap-2">
        <span className={`rounded px-2 py-0.5 font-extrabold ${cls}`}>{label}{(side === "LONG" || side === "SHORT") && s.streak ? ` ${s.streak}x` : ""}</span>
        <span>score {s.score ?? "—"}, confidence {s.confidence}%</span>
      </div>
      <p className="mt-1">{s.bias}{s.conflict ? " (timeframes conflict)" : ""}</p>
      <p className="mt-1">Timeframes: {bulls}/4 bullish, {bears}/4 bearish</p>
      {side === "MONITOR" && s.watch && (
        <div className="mt-1 rounded bg-amber-50 p-1 tabular-nums">
          <p><b>Check at {px(s.watch.price)} USDT</b>{price ? ` (${((s.watch.price / price - 1) * 100).toFixed(2)}% from last price)` : ""}</p>
          <p>{s.watch.pullback ? "Pullback to the 1H 20 SMA" : s.watch.side === "LONG" ? "Break above the 20-hour high" : "Break below the 20-hour low"}. Scan again there. Not an entry.</p>
        </div>
      )}
      {!p && side !== "MONITOR" && (
        <p className="mt-1 text-slate-500">
          {side === "WAIT" ? "No entry, TP or SL while waiting." : "No price levels yet: update the API and lib files, then fetch again."}
        </p>
      )}
      {p && (
        <div className="mt-1 rounded bg-slate-50 p-1 tabular-nums">
          <p><b>Entry</b> {px(p.entry)} {p.pullback ? "(wait for pullback)" : "(near last 1H close)"}</p>
          <p><b>TP</b> {px(p.tp)}, <b>SL</b> {px(p.sl)} (USDT)</p>
          {p.blocked && <p className="text-amber-700">TP is beyond {side === "LONG" ? "resistance" : "support"} at {px(p.wall)}</p>}
          {side === "SHORT" && <p>On spot, use this to exit or stay out.</p>}
        </div>
      )}
      {h && (
        <p className="mt-1 tabular-nums">
          1H: RSI {h.rsi.toFixed(1)}, MACD {h.hist > 0 ? "bullish" : h.hist < 0 ? "bearish" : "flat"}, volume {h.volumeRatio?.toFixed(2) ?? "—"}x
        </p>
      )}
      <details className="mt-1">
        <summary className="cursor-pointer">Why</summary>
        <p>{h?.reasons.join("; ") || "No 1H conditions met"}</p>
        <p>{Object.entries(s.timeframes ?? {}).map(([t, a]) => `${t} ${a?.direction ?? "no data"}`).join(", ")}</p>
        {s.updatedAt && <p>Scanned {new Date(s.updatedAt).toLocaleTimeString()}</p>}
      </details>
    </div>
  );
}
