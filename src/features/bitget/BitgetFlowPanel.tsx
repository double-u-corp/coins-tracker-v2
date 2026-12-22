import { useEffect, useMemo, useState } from "react";

const FLOW_KEY = "bitget-flow-v4"; // v4: built from 15m candles
const BLOCKS = 6; // 4-hour blocks, matching the 4H candles
type Cell = { buy: number; sell: number };
type Grid = Cell[][]; // [Date.getDay()][block]
type Days = Record<number, Cell[]>; // local day start (ms) -> 6 four-hour blocks
type Flow = { at: number; failed: number; hours: number; coins: Record<string, Days> };
type Sel = { d: number | null; b: number | null }; // null = all

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const JS_DAY = [1, 2, 3, 4, 5, 6, 0]; // Date.getDay() value for each name above
const hourText = (h: number) => `${h % 12 || 12}${h < 12 ? "AM" : "PM"}`;
const blockText = (b: number) => `${hourText(b * 4)}–${hourText((b * 4 + 4) % 24)}`;
const share = (c: Cell) => (c.buy + c.sell > 0 ? (c.buy / (c.buy + c.sell)) * 100 : null);
const tone = (p: number | null) =>
  p == null ? "bg-slate-50" : p >= 55 ? "bg-emerald-300" : p >= 52 ? "bg-emerald-100" : p > 48 ? "bg-slate-100" : p > 45 ? "bg-rose-100" : "bg-rose-300";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const emptyDay = (): Cell[] => Array.from({ length: BLOCKS }, () => ({ buy: 0, sell: 0 }));
const emptyGrid = (): Grid => Array.from({ length: 7 }, emptyDay);
const dateText = (ts: number) => new Date(ts).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

function gridOf(list: Days[]): Grid {
  const g = emptyGrid();
  for (const days of list)
    for (const [ts, day] of Object.entries(days)) {
      const wd = new Date(Number(ts)).getDay();
      day.forEach((c, b) => {
        g[wd][b].buy += c.buy;
        g[wd][b].sell += c.sell;
      });
    }
  return g;
}

function sumGrid(g: Grid, sel: Sel): Cell {
  const t = { buy: 0, sell: 0 };
  g.forEach((row, d) => row.forEach((c, b) => {
    if ((sel.d == null || sel.d === d) && (sel.b == null || sel.b === b)) {
      t.buy += c.buy;
      t.sell += c.sell;
    }
  }));
  return t;
}

export default function BitgetFlowPanel({ coins }: { coins: { name: string; symbol: string }[] }) {
  const [open, setOpen] = useState(false);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [sel, setSel] = useState<Sel | null>(null);
  const [coin, setCoin] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    try {
      localStorage.removeItem("bitget-flow-v1");
      localStorage.removeItem("bitget-flow-v2"); // older formats
      localStorage.removeItem("bitget-flow-v3");
      const saved: Flow | null = JSON.parse(localStorage.getItem(FLOW_KEY) || "null");
      if (saved?.coins) setFlow(saved);
    } catch {
      /* ignore bad storage */
    }
  }, []);

  const run = async () => {
    if (status || !coins.length) return;
    setError("");
    const saved: Record<string, Days> = {};
    let failed = 0, hours = 0;
    for (const [i, c] of coins.entries()) {
      setStatus(`Loading ${i + 1} of ${coins.length}`);
      try {
        const r = await fetch(`/api/bitget-flow?symbol=${c.symbol}`);
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        const days: Days = {};
        for (const [ts, buy, sell] of j.rows as number[][]) {
          const d = new Date(ts); // browser local time
          const key = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
          const cell = (days[key] ??= emptyDay())[Math.floor(d.getHours() / 4)];
          cell.buy += buy;
          cell.sell += sell;
        }
        saved[c.name] = days;
        hours = Math.max(hours, j.rows.length / 4); // 4 candles of 15m per hour
      } catch {
        failed++;
      }
      await sleep(250);
    }
    setStatus("");
    if (!Object.keys(saved).length) return setError("Could not load any coin. Try again in a minute.");
    const next: Flow = { at: Date.now(), failed, hours, coins: saved };
    try {
      localStorage.removeItem(FLOW_KEY);
      localStorage.setItem(FLOW_KEY, JSON.stringify(next));
    } catch {
      /* quota / private mode */
    }
    setFlow(next);
    if (coin && !saved[coin]) setCoin("");
  };

  const nextAt = flow ? (Math.floor(flow.at / 9e5) + 1) * 9e5 : 0; // next 15m candle close
  const total = useMemo(() => gridOf(Object.values(flow?.coins ?? {})), [flow]);
  const starts = useMemo(() => {
    const out: Record<number, number[]> = {};
    for (const days of Object.values(flow?.coins ?? {}))
      for (const ts of Object.keys(days).map(Number)) {
        const wd = new Date(ts).getDay();
        if (!(out[wd] ??= []).includes(ts)) out[wd].push(ts);
      }
    for (const k of Object.keys(out)) out[Number(k)].sort();
    return out;
  }, [flow]);
  const dayText = (d: number) => {
    const x = (starts[d] ?? []).map((t) => new Date(t));
    return x.length ? `${x[0].toLocaleDateString(undefined, { month: "short", day: "numeric" })}${x.length > 1 ? ` + ${x.slice(1).map((v) => v.getDate()).join(" + ")}` : ""}` : "";
  };

  const all = total.flatMap((row, d) => row.map((c, b) => ({ d, b, p: share(c) }))).filter((x) => x.p != null);
  const best = all.length ? all.reduce((a, c) => (c.p! > a.p! ? c : a)) : null;
  const worst = all.length ? all.reduce((a, c) => (c.p! < a.p! ? c : a)) : null;
  const active: Sel | null = sel ?? (best ? { d: best.d, b: best.b } : null);
  const isOn = (d: number | null, b: number | null) => !!active && active.d === d && active.b === b;
  const pick = (d: number | null, b: number | null) => { setSel({ d, b }); setShowAll(false); };
  const jump = (d: number) => requestAnimationFrame(() => document.getElementById(`flow-day-${d}`)?.scrollIntoView({ block: "center" }));
  const label = (x: { d: number; b: number; p: number | null }) => `${DAYS[JS_DAY.indexOf(x.d)]} ${blockText(x.b)} (${x.p!.toFixed(1)}% buyers)`;
  const reset = () => { setCoin(""); setSel(null); setShowAll(false); };

  const lists = (d: number | null) => {
    if (!flow || !active || active.d !== d) return null;
    const entries = Object.entries(flow.coins)
      .map(([name, days]) => ({ name, p: share(sumGrid(gridOf([days]), active)) }))
      .filter((e): e is { name: string; p: number } => e.p != null && e.p !== 50);
    const buyers = entries.filter((e) => e.p > 50).sort((a, b) => b.p - a.p);
    const sellers = entries.filter((e) => e.p < 50).sort((a, b) => a.p - b.p);
    const part = (title: string, color: string, list: typeof entries) => (
      <div>
        <p className={`font-bold ${color}`}>{title} ({list.length})</p>
        {list.length === 0 && <p className="text-slate-500">None</p>}
        {(showAll ? list : list.slice(0, 5)).map((e) => (
          <button key={e.name} type="button" onClick={() => setCoin(e.name)} className="flex w-full justify-between tabular-nums">
            <span>{e.name}</span><span>{e.p.toFixed(1)}%</span>
          </button>
        ))}
      </div>
    );
    return (
      <div className="mt-2 grid gap-2 rounded border border-slate-300 bg-white p-2">
        <p className="font-bold">{active.d == null ? "All days" : DAYS[JS_DAY.indexOf(active.d)]}, {active.b == null ? "all day" : blockText(active.b)}: coins by % buyers</p>
        {part("Mostly buying", "text-emerald-700", buyers)}
        {part("Mostly selling", "text-rose-700", sellers)}
        {(buyers.length > 5 || sellers.length > 5) && (
          <button type="button" onClick={() => setShowAll(!showAll)} className="self-start font-bold text-indigo-700 underline">{showAll ? "Show top 5" : "Show all coins"}</button>
        )}
        <p className="text-[10px] text-slate-500">Tap a coin to see its date and time history.</p>
      </div>
    );
  };

  const chips = (cells: Cell[], d: number | null) =>
    cells.map((c, b) => (
      <button key={b} type="button" aria-pressed={isOn(d, b)} onClick={() => pick(d, b)} className={`rounded px-1 py-1 text-center ${tone(share(c))} ${isOn(d, b) ? "ring-2 ring-indigo-600" : ""}`}>
        <span className="block text-[10px] text-slate-600">{blockText(b)}</span>
        <b className="tabular-nums">{share(c)?.toFixed(1) ?? "—"}</b>
      </button>
    ));

  // History for one coin, newest date first
  const coinDays = flow && coin ? flow.coins[coin] : undefined;
  const history = coinDays ? Object.entries(coinDays).map(([ts, day]) => ({ ts: Number(ts), day })).sort((a, b) => b.ts - a.ts) : [];
  const slots = history.flatMap((h) => h.day.map((c, b) => ({ ts: h.ts, b, p: share(c) }))).filter((x) => x.p != null);
  const cBest = slots.length ? slots.reduce((a, c) => (c.p! > a.p! ? c : a)) : null;
  const cWorst = slots.length ? slots.reduce((a, c) => (c.p! < a.p! ? c : a)) : null;
  const coinTotal = history.reduce((t, h) => h.day.reduce((s, c) => ({ buy: s.buy + c.buy, sell: s.sell + c.sell }), t), { buy: 0, sell: 0 });

  return (
    <section className="rounded-xl border border-slate-300 bg-white p-3 text-xs text-slate-800">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-full rounded-md border border-indigo-500 bg-indigo-600 px-3 py-2 font-bold text-white sm:w-auto">
        {open ? "Hide" : "Show"} buyers vs sellers, last 7 days
      </button>
      {open && (
        <div className="mt-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!!status} onClick={() => void run()} className="rounded-md border border-slate-400 px-3 py-1 font-bold disabled:opacity-50">
              {status || (flow ? "↻ Update" : "Load data")}
            </button>
            {flow && <span>{Object.keys(flow.coins).length} coins, {Math.round((flow.hours / 24) * 10) / 10} days, updated {new Date(flow.at).toLocaleString()}{flow.failed ? `, ${flow.failed} failed` : ""}</span>}
          </div>
          {error && <p role="alert" className="text-rose-700">{error}</p>}
          {flow && (
            <div className="flex items-center gap-2">
              <select aria-label="Coin" value={coin} onChange={(e) => setCoin(e.target.value)} className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1">
                <option value="">All coins</option>
                {Object.keys(flow.coins).sort().map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <button type="button" onClick={reset} className="rounded-md border border-slate-400 px-3 py-1 font-bold">Reset filter</button>
            </div>
          )}
          {flow && coin && coinDays && (
            <>
              <p className="font-bold">{coin}: {share(coinTotal)?.toFixed(1) ?? "—"}% buyers over {history.length} dates</p>
              {cBest && <p><b className="text-emerald-700">Most buying:</b> {dateText(cBest.ts)} {blockText(cBest.b)} ({cBest.p!.toFixed(1)}% buyers)</p>}
              {cWorst && <p><b className="text-rose-700">Most selling:</b> {dateText(cWorst.ts)} {blockText(cWorst.b)} ({cWorst.p!.toFixed(1)}% buyers)</p>}
              {history.map((h) => {
                const t = h.day.reduce((s, c) => ({ buy: s.buy + c.buy, sell: s.sell + c.sell }), { buy: 0, sell: 0 });
                return (
                  <div key={h.ts} className="rounded-lg border border-slate-200 p-2">
                    <div className={`mb-1 flex items-center justify-between rounded px-2 py-1 ${tone(share(t))}`}>
                      <b>{dateText(h.ts)}</b>
                      <b className="tabular-nums">{share(t)?.toFixed(1) ?? "—"}% buyers</b>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {h.day.map((c, b) => (
                        <div key={b} className={`rounded px-1 py-1 text-center ${tone(share(c))}`}>
                          <span className="block text-[10px] text-slate-600">{blockText(b)}</span>
                          <b className="tabular-nums">{share(c)?.toFixed(1) ?? "—"}</b>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
              <p className="text-[11px] text-slate-500">— means no completed candles in that block (the first and today's dates are partial).</p>
            </>
          )}
          {flow && !coin && best && worst && (
            <>
              <button type="button" onClick={() => { pick(best.d, best.b); jump(best.d); }} className="text-left"><b className="text-emerald-700">Most buying:</b> {label(best)}</button>
              <button type="button" onClick={() => { pick(worst.d, worst.b); jump(worst.d); }} className="text-left"><b className="text-rose-700">Most selling:</b> {label(worst)}</button>
              <p className="text-[11px] text-slate-500">Tap a time to see which coins were buying or selling then.</p>
              <p className="font-bold text-indigo-700">
                {now >= nextAt
                  ? "A new 15m candle is ready. Press Update to refresh."
                  : `Next update: after ${new Date(nextAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, when a new 15m candle closes. Once a day is plenty for a weekly pattern.`}
              </p>
              <p className="text-[11px] text-slate-500">The first and last day cover only part of their 24 hours, because the window is the last 168 hours.</p>
              {DAYS.map((name, i) => {
                const d = JS_DAY[i];
                return (
                  <div key={name} id={`flow-day-${d}`} className="rounded-lg border border-slate-200 p-2">
                    <button type="button" aria-pressed={isOn(d, null)} onClick={() => pick(d, null)} className={`mb-1 flex w-full items-center justify-between rounded px-2 py-1 ${tone(share(sumGrid(total, { d, b: null })))} ${isOn(d, null) ? "ring-2 ring-indigo-600" : ""}`}>
                      <b>{name} <span className="font-normal">{dayText(d)}</span></b>
                      <b className="tabular-nums">{share(sumGrid(total, { d, b: null }))?.toFixed(1) ?? "—"}% buyers</b>
                    </button>
                    <div className="grid grid-cols-3 gap-1">{chips(total[d], d)}</div>
                    {lists(d)}
                  </div>
                );
              })}
              <div className="rounded-lg border border-slate-200 p-2">
                <p className="mb-1 font-bold">All days</p>
                <div className="grid grid-cols-3 gap-1">
                  {Array.from({ length: BLOCKS }, (_, b) => {
                    const c = sumGrid(total, { d: null, b });
                    return (
                      <button key={b} type="button" aria-pressed={isOn(null, b)} onClick={() => pick(null, b)} className={`rounded px-1 py-1 text-center ${tone(share(c))} ${isOn(null, b) ? "ring-2 ring-indigo-600" : ""}`}>
                        <span className="block text-[10px] text-slate-600">{blockText(b)}</span>
                        <b className="tabular-nums">{share(c)?.toFixed(1) ?? "—"}</b>
                      </button>
                    );
                  })}
                </div>
                {lists(null)}
              </div>
            </>
          )}
          {flow && (
            <p className="text-[11px] text-slate-500">
              Numbers are the % of traded value estimated as buying (50 is balanced). Times are in your browser's time zone. This is an estimate from where each 15m candle closed in its range, not real order-by-order data, and a week is a small sample. Not a prediction.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
