import { useEffect, useState } from "react";
import type { Analysis } from "@/lib/bitgetSignals";

const KEY = "bitget-movers-v1";
type Row = { name: string; one: number; hour: number; buy: number | null };
type Saved = { at: number; candleTs: number; failed: number; rows: Row[] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;

export default function BitgetMoversPanel({ coins, autoRun, onAutoDone }: { coins: { name: string; symbol: string }[]; autoRun?: boolean; onAutoDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    try {
      const s: Saved | null = JSON.parse(localStorage.getItem(KEY) || "null");
      if (s?.rows) setSaved(s);
    } catch {
      /* ignore bad storage */
    }
  }, []);

  const run = async () => {
    if (status || !coins.length) return;
    setError("");
    const rows: Row[] = [];
    let failed = 0, candleTs = 0;
    for (const [i, c] of coins.entries()) {
      setStatus(`Loading ${i + 1} of ${coins.length}`);
      try {
        const r = await fetch(`/api/bitget-signals?symbol=${c.symbol}&tf=15m`);
        const j = await r.json();
        const a: Analysis | null = j.a;
        if (!r.ok || !a) throw new Error(j.error);
        rows.push({ name: c.name, one: (a.close / a.open - 1) * 100, hour: a.chg4, buy: a.buy4 });
        candleTs = Math.max(candleTs, a.candleTs);
      } catch {
        failed++;
      }
      await sleep(250);
    }
    setStatus("");
    if (!rows.length) return setError("Could not load any coin. Try again in a minute.");
    const next: Saved = { at: Date.now(), candleTs, failed, rows };
    try {
      localStorage.removeItem(KEY);
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* quota / private mode */
    }
    setSaved(next);
  };

  // Lets the "Run all" button start this panel and learn when it is done
  useEffect(() => {
    if (!autoRun) return;
    void run().finally(() => onAutoDone?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  const top = (rows: Row[], by: (r: Row) => number, dir: 1 | -1, keep: (r: Row) => boolean) =>
    rows.filter(keep).sort((a, b) => dir * (by(b) - by(a))).slice(0, 5);
  const block = (title: string, color: string, list: Row[], text: (r: Row) => string) => (
    <div className="rounded-lg border border-slate-200 p-2">
      <p className={`mb-1 font-bold ${color}`}>{title}</p>
      {list.length === 0 && <p className="text-slate-500">None</p>}
      {list.map((r) => (
        <p key={r.name} className="flex justify-between tabular-nums"><span>{r.name}</span><span>{text(r)}</span></p>
      ))}
    </div>
  );

  const nextAt = saved ? saved.candleTs + 30 * 60_000 : 0;
  const rows = saved?.rows ?? [];
  const buyText = (r: Row) => `${r.buy?.toFixed(0) ?? "—"}% buyers · ${pct(r.hour)}`;
  const moveText = (r: Row) => `${pct(r.hour)} · ${r.buy?.toFixed(0) ?? "—"}% buyers`;

  return (
    <section className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900">15m movers</h2>
            {saved ? (
              <span className="truncate text-[11px] text-slate-500">
                {rows.length} coins · {new Date(saved.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                {saved.failed ? ` · ${saved.failed} failed` : ""}
              </span>
            ) : (
              <span className="text-[11px] text-slate-400">top buy / sell pressure</span>
            )}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse 15m movers" : "Expand 15m movers"}
          onClick={() => setOpen(!open)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
        >
          <span className="text-sm leading-none" aria-hidden>{open ? "▲" : "▼"}</span>
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-2 border-t border-slate-100 px-3 pb-3 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!!status} onClick={() => void run()} className="rounded-md border border-slate-400 px-3 py-1 font-bold disabled:opacity-50">
              {status || (saved ? "↻ Fetch 15m" : "Fetch 15m")}
            </button>
            {saved && <span>{rows.length} coins, updated {new Date(saved.at).toLocaleTimeString()}{saved.failed ? `, ${saved.failed} failed` : ""}</span>}
          </div>
          {error && <p role="alert" className="text-rose-700">{error}</p>}
          {saved && (
            <>
              <p className="font-bold text-indigo-700">
                {now >= nextAt ? "A new 15m candle is ready. Press Fetch." : `Next: after ${new Date(nextAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, when the next 15m candle closes.`}
              </p>
              {block("Top buying (last hour)", "text-emerald-700", top(rows, (r) => r.buy ?? 50, 1, (r) => r.buy != null), buyText)}
              {block("Top selling (last hour)", "text-rose-700", top(rows, (r) => r.buy ?? 50, -1, (r) => r.buy != null), buyText)}
              {block("Biggest up (last hour)", "text-emerald-700", top(rows, (r) => r.hour, 1, (r) => r.hour > 0), moveText)}
              {block("Biggest down (last hour)", "text-rose-700", top(rows, (r) => r.hour, -1, (r) => r.hour < 0), moveText)}
              <p className="text-[11px] text-slate-500">
                Last hour = the last four completed 15m candles. % buyers is estimated from where each candle closed in its range, weighted by traded value (50 is balanced); it is not real order data. Unlike "since last check", these windows are fixed, so they do not depend on when you last pressed Fetch.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
