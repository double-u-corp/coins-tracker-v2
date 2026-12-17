import { useCallback, useEffect, useRef, useState } from "react";
import { TIMEFRAMES, type Analysis, type Timeframe } from "@/lib/bitgetSignals";

type Result = {
  name: string; price: number; error?: string;
  signal?: string; bias?: string; score?: number | null; confidence?: number; conflict?: boolean;
  timeframes?: Record<Timeframe, Analysis | null>; updatedAt?: string;
};
const num = (n?: number | null) => (n == null ? "—" : Number(n.toPrecision(4)).toLocaleString(undefined, { maximumSignificantDigits: 4 }));


export default function BitgetSignalsView() {
  const [results, setResults] = useState<Result[]>([]);
  const [status, setStatus] = useState("");
  const [auto, setAuto] = useState(false);
  const busy = useRef(false);

  const scan = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const list = await (await fetch("/api/bitget-tickers", { cache: "no-store" })).json();
      if (!list.rows) throw new Error(list.error || "Could not load coins");
      const out: Result[] = [];
      for (const [i, c] of list.rows.entries()) {
        setStatus(`Scanning ${i + 1} of ${list.rows.length}`);
        const base = { name: c.name, price: c.lastPrice };
        if (!c.available) out.push({ ...base, error: "Not on Bitget spot" });
        else {
          try {
            const r = await fetch(`/api/bitget-signals?symbol=${c.bitgetSymbol}`);
            const j = await r.json();
            out.push(r.ok ? { ...base, ...j } : { ...base, error: j.error });
          } catch (e) {
            out.push({ ...base, error: (e as Error).message });
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        setResults([...out].sort((a, b) => (b.score ?? -99) - (a.score ?? -99)));
      }
      setStatus(`Scanned ${out.length} coins at ${new Date().toLocaleTimeString()}`);
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    if (!auto) return;
    void scan();
    const id = setInterval(() => void scan(), 5 * 60_000);
    return () => clearInterval(id);
  }, [auto, scan]);

  return (
    <section className="mb-8 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void scan()} className="rounded-md bg-indigo-600 px-3 py-2 text-xs font-bold text-white">Scan signals</button>
        <label className="text-xs text-slate-600"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Rescan every 5 min</label>
        <span className="text-xs text-slate-500">{status}</span>
      </div>
      <p className="text-xs text-slate-500">Completed candles only. Confidence measures agreement between indicators, not the chance of profit. SHORT on spot means stay out or reduce.</p>
      {results.map((r) => (
        <details key={r.name} className={`rounded-lg border p-2 text-sm ${r.signal === "LONG" ? "border-emerald-300 bg-emerald-50" : r.signal === "SHORT" ? "border-rose-300 bg-rose-50" : r.conflict ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-slate-50"}`}>
          <summary className="cursor-pointer text-slate-900">
            <b>{r.name}</b> {r.error ? r.error : <><b>{r.signal}</b>, {r.bias}, score {r.score ?? "—"}, confidence {r.confidence}%{r.conflict && ", timeframes conflict"}</>}
          </summary>
          {r.timeframes && (
            <div className="mt-2 overflow-x-auto text-xs text-slate-800">
              <p>Bitget ${num(r.price)}, updated {new Date(r.updatedAt!).toLocaleTimeString()}</p>
              <table className="w-full text-left tabular-nums">
                <thead><tr>{["Frame", "Direction", "RSI", "MACD", "Signal", "Histogram", "Volume", "Avg 20", "Ratio"].map((h) => <th key={h} className="pr-3">{h}</th>)}</tr></thead>
                <tbody>
                  {TIMEFRAMES.map((t) => {
                    const a = r.timeframes![t];
                    return <tr key={t}><td>{t}</td><td>{a?.direction ?? "No data"}</td><td>{a?.rsi.toFixed(1)}</td><td>{num(a?.line)}</td><td>{num(a?.signal)}</td><td>{num(a?.hist)}</td><td>{num(a?.volume)}</td><td>{num(a?.avgVolume)}</td><td>{a?.volumeRatio?.toFixed(2)}x</td></tr>;
                  })}
                </tbody>
              </table>
              <p className="mt-1">1H reasons: {r.timeframes["1H"]?.reasons.join("; ") || "none"}</p>
            </div>
          )}
        </details>
      ))}
    </section>
  );
}
