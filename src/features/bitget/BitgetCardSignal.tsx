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
  m15?: Pick<SignalResult, "signal" | "watch" | "bias">;
  h4?: Pick<SignalResult, "signal" | "watch" | "bias">;
  prev?: SignalResult; // last good result, kept through a failed scan
  watch?: { side: string; price: number; pullback: boolean } | null;
};

export function sideOf(s?: SignalResult): "LONG" | "SHORT" | "MONITOR" | "WAIT" | null {
  if (!s || s.error) return null;
  if (s.signal === "LONG" || s.signal === "SHORT") return s.signal;
  return s.watch ? "MONITOR" : "WAIT";
}

export function labelOf(s?: SignalResult): string {
  const side = sideOf(s);
  return side === "MONITOR" ? `MONITOR ${s!.watch!.side}` : side ?? "";
}

/** Counts 1H candles in a row with the same label, so repeat scans don't inflate it. */
export function withStreak(now: SignalResult, before?: SignalResult): SignalResult {
  const key = (s?: SignalResult) => `${sideOf(s)}:${s?.watch?.side ?? ""}`;
  const ts = now.timeframes?.["1H"]?.candleTs;
  if (!sideOf(now) || !ts) return now;
  const last = before?.streakTs;
  const same = key(before) === key(now) && last != null && ts - last <= 36e5;
  const streak = same ? (before?.streak ?? 1) + (ts > last! ? 1 : 0) : 1;
  return { ...now, streak, streakTs: ts };
}

const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });

export default function CardSignal({ s, loading }: { s?: SignalResult; loading?: boolean }) {
  if (loading)
    return (
      <p role="status" className="mt-2 flex items-center gap-2 text-[11px] text-indigo-700">
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
        Fetching signal…
      </p>
    );
  if (!s) return <p className="mt-2 text-[11px] text-slate-500">No suggestion yet. Fetch to scan.</p>;
  if (s.error) return <p className="mt-2 text-[11px] text-rose-700">Signal unavailable: {s.error}</p>;
  const chipTone = (text: string) =>
    text === "LONG" ? "bg-emerald-600 text-white" : text === "SHORT" ? "bg-rose-600 text-white" : text === "MONITOR LONG" ? "bg-emerald-100 text-emerald-900" : text === "MONITOR SHORT" ? "bg-rose-100 text-rose-900" : "bg-slate-100";
  const frames3 = [["15m", s.m15], ["1H", s], ["4H", s.h4]] as const;

  // Suggestions: entry at the candle close, stop beyond the wick (10% of range as buffer), target 2x the risk
  const ideas = frames3.flatMap(([t, x]) => {
    const a: Analysis | null | undefined = s.timeframes?.[t];
    const label = labelOf(x);
    const dir = label.includes("SHORT") ? -1 : label.includes("LONG") ? 1 : 0;
    if (!a || a.open == null || dir === 0) return [];
    const range = a.high - a.low;
    const sl = dir > 0 ? a.low - 0.1 * range : a.high + 0.1 * range;
    return [{ t, label, dir, entry: a.close, sl, tp: a.close + dir * 2 * Math.abs(a.close - sl) }];
  });

  return (
    <div className="mt-2 rounded-md border border-slate-200 bg-white p-2 text-[11px] text-slate-700">
      <div className="grid grid-cols-3 gap-1 text-center">
        {frames3.map(([t, x]) => {
          const text = labelOf(x) || "rescan";
          return (
            <span key={t} className={`rounded px-1 py-1 ${chipTone(text)}`}>
              <b className="block">{t}</b>
              {text}
              {t === "1H" && text !== "WAIT" && s.streak ? ` ${s.streak}x` : ""}
            </span>
          );
        })}
      </div>
      <p className="mt-1 text-[10px] text-slate-500">Last completed candle: open → close</p>
      {frames3.map(([t]) => {
        const a: Analysis | null | undefined = s.timeframes?.[t];
        if (!a || a.open == null) return <p key={t} className="mt-1"><b>{t}</b> rescan to load candle</p>;
        const range = a.high - a.low;
        const wick = (n: number) => (range > 0 ? Math.round((n / range) * 100) : 0);
        const up = a.close >= a.open;
        return (
          <p key={t} className="mt-1 tabular-nums">
            <b>{t}</b>{" "}
            <span className={up ? "font-bold text-emerald-700" : "font-bold text-rose-700"}>
              {px(a.open)} → {px(a.close)} ({((a.close / a.open - 1) * 100).toFixed(2)}%)
            </span>
            {" · "}H {px(a.high)} L {px(a.low)} · wick ↑{wick(a.high - Math.max(a.open, a.close))}% ↓{wick(Math.min(a.open, a.close) - a.low)}%
          </p>
        );
      })}
      {ideas.length > 0 && (
        <details className="mt-2 rounded border border-dashed border-slate-400 bg-slate-50 p-2">
          <summary className="cursor-pointer text-[10px] font-bold uppercase text-slate-500">Suggestion · not part of the analysis</summary>
          {ideas.map((i) => (
            <div key={i.t} className="mt-1 tabular-nums">
              <p className={i.dir > 0 ? "font-bold text-emerald-800" : "font-bold text-rose-800"}>
                {i.t} {i.label}{i.label.startsWith("MONITOR") ? " (only if it triggers)" : ""}
              </p>
              <p>Entry {px(i.entry)} · SL {px(i.sl)} · TP {px(i.tp)} (2:1)</p>
            </div>
          ))}
          <p className="mt-1 text-[10px] text-slate-500">Entry = candle close. SL just beyond the wick. TP = 2x the risk.</p>
        </details>
      )}
    </div>
  );
}
