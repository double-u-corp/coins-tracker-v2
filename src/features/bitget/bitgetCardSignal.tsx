import { TF_MS, type Analysis, type Timeframe } from "@/lib/bitgetSignals";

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
  const chipTone = (text: string) =>
    text === "LONG" ? "bg-emerald-600 text-white" : text === "SHORT" ? "bg-rose-600 text-white" : text === "MONITOR LONG" ? "bg-emerald-100 text-emerald-900" : text === "MONITOR SHORT" ? "bg-rose-100 text-rose-900" : "bg-slate-100";
  const frames3 = [["15m", s.m15], ["1H", s], ["4H", s.h4]] as const;

  // One line per active frame: what to check, how old the signal is, and whether the move already happened
  const active = frames3.flatMap(([t, x]) => {
    const label = labelOf(x);
    const a = s.timeframes?.[t];
    if (!label || label === "WAIT" || !a) return [];
    const dir = label.includes("SHORT") ? -1 : 1;
    const ready = label === "LONG" || label === "SHORT";
    const at = x?.watch?.price;
    const minutes = Math.max(0, Math.round((Date.now() - (a.candleTs + TF_MS[t])) / 60_000));
    const moved = price ? ((price - a.close) * dir) : 0;
    const late = moved > 0.5 * a.atr;
    return [{ t, label, ready, at, minutes, late, since: price ? (price / a.close - 1) * 100 : null }];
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
      {active.map((f) => (
        <p key={f.t} className="mt-1 tabular-nums">
          <b>{f.t}</b> {f.ready ? "ready" : f.at ? `check ${px(f.at)}${price ? ` (${(Math.abs(f.at / price - 1) * 100).toFixed(2)}% away)` : ""}` : ""}
          {" · "}signal {f.minutes < 60 ? `${f.minutes} min` : `${Math.round(f.minutes / 60)} h`} old
          {f.since != null && `, price ${f.since >= 0 ? "+" : ""}${f.since.toFixed(2)}% since`}
          {f.late && <b className="ml-1 rounded bg-orange-500 px-1 text-white">MOVED ALREADY</b>}
        </p>
      ))}
      {p && (
        <div className="mt-1 rounded bg-slate-50 p-1 tabular-nums">
          <p><b>Entry</b> {px(p.entry)}, <b>TP</b> {px(p.tp)}, <b>SL</b> {px(p.sl)} (USDT)</p>
        </div>
      )}
      <details className="mt-1">
        <summary className="cursor-pointer text-slate-500">Details</summary>
        <p>Score {s.score ?? "—"}, confidence {s.confidence}%</p>
        <p>1H: {s.bias}{s.conflict ? " (timeframes conflict)" : ""}</p>
        <p>{bulls}/{frames.filter(Boolean).length} bullish, {bears}/{frames.filter(Boolean).length} bearish: {Object.entries(s.timeframes ?? {}).map(([t, a]) => `${t} ${a?.direction ?? "no data"}`).join(", ")}</p>
        {h && <p className="tabular-nums">RSI {h.rsi.toFixed(1)}, MACD {h.hist > 0 ? "bullish" : h.hist < 0 ? "bearish" : "flat"}, volume {h.volumeRatio?.toFixed(2) ?? "—"}x</p>}
        <p>{h?.reasons.join("; ") || "No 1H conditions met"}</p>
        {p && <p>{p.pullback ? "Entry waits for a pullback to the 20 SMA. " : ""}{p.blocked ? `TP is beyond ${side === "LONG" ? "resistance" : "support"} at ${px(p.wall)}. ` : ""}{side === "SHORT" ? "On spot, use this to exit or stay out." : ""}</p>}
        {s.updatedAt && <p>Scanned {new Date(s.updatedAt).toLocaleTimeString()}</p>}
      </details>
    </div>
  );
}
