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

export type Archived = { id: string; label: string; streak: number; score?: number | null; price?: number };

export function labelOf(s?: SignalResult): string {
  const side = sideOf(s);
  return side === "MONITOR" ? `MONITOR ${s!.watch!.side}` : side ?? "";
}

/** The old MONITOR, LONG or SHORT label (any timeframe) once it changes. 4H, then 1H, then 15m. */
export function toArchive(before: SignalResult | undefined, now: SignalResult): Archived | null {
  if (!before) return null;
  const frames = [["4H", before.h4, now.h4], ["1H", before, now], ["15m", before.m15, now.m15]] as const;
  for (const [tf, b, n] of frames) {
    const label = labelOf(b);
    if (!n || !label || label === "WAIT" || label === labelOf(n)) continue;
    const one = tf === "1H";
    return {
      id: before.updatedAt ?? String(before.streakTs),
      label: one ? label : `${tf} ${label}`,
      streak: one ? before.streak ?? 1 : 0,
      score: one ? before.score : undefined,
      price: b?.watch?.price ?? before.timeframes?.[tf]?.close,
    };
  }
  return null;
}

export function ArchiveList({ items, onDelete }: { items?: Archived[]; onDelete: (id: string) => void }) {
  if (!items?.length) return null;
  return (
    <div className="mt-2 rounded-md border border-slate-300 bg-slate-50 p-2 text-[11px] text-slate-700">
      <p className="font-bold">Archive</p>
      {items.slice(0, 1).map((a) => (
        <div key={a.id} className="mt-1 flex items-start justify-between gap-2">
          <span>
            {a.label}{a.streak > 0 ? ` ${a.streak}x` : ""}{a.score != null && `, score ${a.score}`}
            {a.price != null && `, ${a.label.includes("MONITOR") ? "check" : "close"} ${a.price.toLocaleString(undefined, { maximumSignificantDigits: 5 })}`}
            , {new Date(a.id).toLocaleString()}
          </span>
          <button type="button" onClick={() => onDelete(a.id)} className="font-bold text-rose-700">Delete</button>
        </div>
      ))}
    </div>
  );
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

export default function CardSignal({ s, price, loading }: { s?: SignalResult; price?: number | null; loading?: boolean }) {
  if (loading)
    return (
      <p role="status" className="mt-2 flex items-center gap-2 text-[11px] text-indigo-700">
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
        Fetching signal…
      </p>
    );
  if (!s) return <p className="mt-2 text-[11px] text-slate-500">No suggestion yet. Fetch to scan.</p>;
  if (s.error) return <p className="mt-2 text-[11px] text-rose-700">Signal unavailable: {s.error}</p>;
  const h = s.timeframes?.["1H"];
  const side = sideOf(s);
  const p = h && (side === "LONG" || side === "SHORT") ? plan(h, side === "LONG" ? 1 : -1) : null;
  const frames = Object.values(s.timeframes ?? {});
  const bulls = frames.filter((a) => a?.direction === "Bullish").length;
  const bears = frames.filter((a) => a?.direction === "Bearish").length;
  const label = side === "MONITOR" ? `MONITOR ${s.watch!.side}` : side ?? "WAIT";
  const cls = label === "LONG" ? "bg-emerald-600 text-white" : label === "SHORT" ? "bg-rose-600 text-white" : side === "MONITOR" ? (s.watch!.side === "LONG" ? "bg-emerald-100 text-emerald-900" : "bg-rose-100 text-rose-900") : "bg-slate-200 text-slate-800";
  return (
    <div className="mt-2 rounded-md border border-slate-200 bg-white p-2 text-[11px] text-slate-700">
      <div className="flex items-center justify-between gap-2">
        <span className={`rounded px-2 py-0.5 font-extrabold ${cls}`}>{label}{side !== "WAIT" && s.streak ? ` ${s.streak}x` : ""}</span>
        <span>score {s.score ?? "—"}, confidence {s.confidence}%</span>
      </div>
      <div className="mt-1 grid grid-cols-3 gap-1 text-center">
        {([["15m", s.m15], ["1H", s], ["4H", s.h4]] as const).map(([t, x]) => {
          const text = labelOf(x) || "rescan";
          const tone = text === "LONG" ? "bg-emerald-600 text-white" : text === "SHORT" ? "bg-rose-600 text-white" : text === "MONITOR LONG" ? "bg-emerald-100 text-emerald-900" : text === "MONITOR SHORT" ? "bg-rose-100 text-rose-900" : "bg-slate-100";
          return (
            <span key={t} title={x?.bias} className={`rounded px-1 py-1 ${tone}`}>
              <b className="block">{t}</b>
              {text}
            </span>
          );
        })}
      </div>
      <p className="mt-1">1H: {s.bias}{s.conflict ? " (timeframes conflict)" : ""}</p>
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
