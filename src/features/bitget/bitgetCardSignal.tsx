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
};

export default function CardSignal({ s }: { s?: SignalResult }) {
  if (!s) return <p className="mt-2 text-[11px] text-slate-500">No suggestion yet. Fetch to scan.</p>;
  if (s.error) return <p className="mt-2 text-[11px] text-rose-700">Signal unavailable: {s.error}</p>;
  const h = s.timeframes?.["1H"];
  const lean = s.bias?.startsWith("Weak long") ? "Lean LONG" : s.bias?.startsWith("Weak short") ? "Lean SHORT" : null;
  const label = s.signal !== "WAIT" ? s.signal : lean ?? "WAIT";
  const cls = label?.includes("LONG") ? "bg-emerald-600 text-white" : label?.includes("SHORT") ? "bg-rose-600 text-white" : "bg-slate-200 text-slate-800";
  return (
    <div className="mt-2 rounded-md border border-slate-200 bg-white p-2 text-[11px] text-slate-700">
      <div className="flex items-center justify-between gap-2">
        <span className={`rounded px-2 py-0.5 font-extrabold ${cls}`}>{label}</span>
        <span>score {s.score ?? "—"}, confidence {s.confidence}%</span>
      </div>
      <p className="mt-1">{s.bias}{s.conflict ? " (timeframes conflict)" : ""}</p>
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
