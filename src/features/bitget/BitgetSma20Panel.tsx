import { useEffect, useState } from "react";
import type { SignalResult } from "./BitgetCardSignal";

const KEY = "bitget-sma20-v1";

/** Price above 1H SMA20 and close enough that a dip would touch the average (bullish pullback setup). */
export type Sma20Row = {
  name: string;
  symbol: string;
  price: number;
  sma20: number;
  distPct: number; // (price - sma20) / sma20 * 100, always >= 0 when listed
  touching: boolean; // very close (≤ 0.4%)
  near: boolean; // about to touch (≤ 1.2%)
  smaUp: boolean; // SMA rising and price already above it
  tf: "1H";
};

type Saved = { at: number; rows: Sma20Row[] };

const NEAR_PCT = 1.2;
const TOUCH_PCT = 0.4;
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });

function scan(
  coins: { name: string; symbol: string; lastPrice: number | null }[],
  signals: Record<string, SignalResult>,
): Sma20Row[] {
  const out: Sma20Row[] = [];
  for (const c of coins) {
    const h1 = signals[c.symbol]?.timeframes?.["1H"];
    if (!h1 || h1.sma20 == null || !(h1.sma20 > 0)) continue;
    const price = c.lastPrice ?? h1.close;
    if (!(price > 0)) continue;
    // Require SMA under the price (price above the average) — not the bearish case of price under SMA
    if (price < h1.sma20) continue;
    const distPct = ((price - h1.sma20) / h1.sma20) * 100;
    if (distPct > NEAR_PCT) continue;
    out.push({
      name: c.name,
      symbol: c.symbol,
      price,
      sma20: h1.sma20,
      distPct,
      touching: distPct <= TOUCH_PCT,
      near: distPct <= NEAR_PCT,
      smaUp: !!h1.smaUp,
      tf: "1H",
    });
  }
  return out.sort((a, b) => a.distPct - b.distPct);
}

export default function BitgetSma20Panel({
  coins,
  signals,
  autoRun,
  onAutoDone,
}: {
  coins: { name: string; symbol: string; lastPrice: number | null }[];
  signals: Record<string, SignalResult>;
  autoRun?: boolean;
  onAutoDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      const s: Saved | null = JSON.parse(localStorage.getItem(KEY) || "null");
      if (s?.rows) setSaved(s);
    } catch {
      /* ignore */
    }
  }, []);

  const run = () => {
    setError("");
    setStatus("Scanning 1H SMA20…");
    const rows = scan(coins, signals);
    setStatus("");
    if (!Object.keys(signals).length) {
      setError("No signals yet. Run Prices & signals first.");
      return;
    }
    const next: Saved = { at: Date.now(), rows };
    try {
      localStorage.removeItem(KEY);
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* quota */
    }
    setSaved(next);
  };

  useEffect(() => {
    if (!autoRun) return;
    let cancelled = false;
    (async () => {
      run();
      // brief pause so UI can paint before advancing Run all
      await new Promise((r) => setTimeout(r, 200));
      if (!cancelled) onAutoDone?.();
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  const touching = (saved?.rows ?? []).filter((r) => r.touching);
  const near = (saved?.rows ?? []).filter((r) => r.near && !r.touching);
  const rising = (saved?.rows ?? []).filter((r) => r.smaUp);

  return (
    <section className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900">SMA20 touch</h2>
            {saved && (
              <span className="text-[11px] text-slate-500">
                {touching.length} touching · {near.length} near · {rising.length} rising SMA · updated{" "}
                {new Date(saved.at).toLocaleTimeString()}
              </span>
            )}
            {status && <span className="text-[11px] font-bold text-indigo-700">{status}</span>}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse SMA20 touch" : "Expand SMA20 touch"}
          onClick={() => setOpen(!open)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
        >
          <span className="text-sm leading-none" aria-hidden>
            {open ? "▲" : "▼"}
          </span>
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-2 border-t border-slate-100 px-3 pb-3 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!!status} onClick={() => run()} className="rounded-md border border-slate-400 px-3 py-1 font-bold disabled:opacity-50">
              {status || (saved ? "↻ Rescan SMA20" : "Scan SMA20")}
            </button>
          </div>
          {error && (
            <p role="alert" className="text-rose-700">
              {error}
            </p>
          )}
          {saved && (
            <>
              <p className="text-[11px] text-slate-600">
                Uses the last completed <b>1H</b> candles. Only coins where <b>price is above SMA20</b> (average sits under price).
                <b> Touching</b> ≤ {TOUCH_PCT}% above the average; <b>near</b> ≤ {NEAR_PCT}%. A rising SMA20 under price is treated as the more constructive (bullish) pullback case — not a guarantee of a cross.
              </p>
              <div>
                <p className="font-bold text-emerald-800">Touching SMA20 from above ({touching.length})</p>
                {touching.length === 0 ? (
                  <p className="text-slate-500">None right now.</p>
                ) : (
                  <ul className="mt-1 list-disc pl-4">
                    {touching.map((r) => (
                      <li key={r.symbol}>
                        <b>{r.name}</b> · price {px(r.price)} · SMA20 {px(r.sma20)} · +{r.distPct.toFixed(2)}%
                        {r.smaUp ? " · SMA rising" : " · SMA not rising"}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <p className="font-bold text-amber-800">Near SMA20 from above ({near.length})</p>
                {near.length === 0 ? (
                  <p className="text-slate-500">None right now.</p>
                ) : (
                  <ul className="mt-1 list-disc pl-4">
                    {near.map((r) => (
                      <li key={r.symbol}>
                        <b>{r.name}</b> · price {px(r.price)} · SMA20 {px(r.sma20)} · +{r.distPct.toFixed(2)}%
                        {r.smaUp ? " · SMA rising" : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
