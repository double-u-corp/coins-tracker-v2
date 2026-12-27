import { useEffect, useMemo, useState } from "react";

const FLOW_KEY = "bitget-flow-v5"; // v5: 15-minute slots
const SLOTS = 96; // 24 hours x 4
type Cell = { buy: number; sell: number };
type Grid = Cell[][]; // [Date.getDay()][slot]
type Days = Record<number, number[]>; // local day start (ms) -> buy,sell pairs for each of the 96 slots
type Flow = { at: number; failed: number; hours: number; coins: Record<string, Days> };
type Sel = { d: number | null; b: number | null; n?: number }; // null = all; n = how many 15m slots from b (4 = a whole hour)

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const JS_DAY = [1, 2, 3, 4, 5, 6, 0]; // Date.getDay() value for each name above
const hourText = (h: number) => `${h % 12 || 12}${h < 12 ? "AM" : "PM"}`;
const slotText = (b: number) => `${Math.floor(b / 4) % 12 || 12}:${String((b % 4) * 15).padStart(2, "0")}${Math.floor(b / 4) < 12 ? "AM" : "PM"}`;
const share = (c: Cell) => (c.buy + c.sell > 0 ? (c.buy / (c.buy + c.sell)) * 100 : null);
const tone = (p: number | null) =>
  p == null ? "bg-slate-50" : p >= 55 ? "bg-emerald-300" : p >= 52 ? "bg-emerald-100" : p > 48 ? "bg-slate-100" : p > 45 ? "bg-rose-100" : "bg-rose-300";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const emptyDay = (): number[] => new Array(SLOTS * 2).fill(0);
const emptyGrid = (): Grid => Array.from({ length: 7 }, () => Array.from({ length: SLOTS }, () => ({ buy: 0, sell: 0 })));
const dateText = (ts: number) => new Date(ts).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const cellsOf = (day: number[]): Cell[] => Array.from({ length: SLOTS }, (_, b) => ({ buy: day[2 * b], sell: day[2 * b + 1] }));

function gridOf(list: Days[]): Grid {
  const g = emptyGrid();
  for (const days of list)
    for (const [ts, day] of Object.entries(days)) {
      const wd = new Date(Number(ts)).getDay();
      for (let b = 0; b < SLOTS; b++) {
        g[wd][b].buy += day[2 * b];
        g[wd][b].sell += day[2 * b + 1];
      }
    }
  return g;
}

function sumGrid(g: Grid, sel: Sel): Cell {
  const t = { buy: 0, sell: 0 };
  g.forEach((row, d) => row.forEach((c, b) => {
    if ((sel.d == null || sel.d === d) && (sel.b == null || (b >= sel.b && b < sel.b + (sel.n ?? 1)))) {
      t.buy += c.buy;
      t.sell += c.sell;
    }
  }));
  return t;
}

const FILL = (p: number | null) =>
  p == null ? "fill-slate-100" : p >= 55 ? "fill-emerald-400" : p >= 52 ? "fill-emerald-200" : p > 48 ? "fill-slate-200" : p > 45 ? "fill-rose-200" : "fill-rose-400";
const sumCells = (cs: Cell[]) => cs.reduce((t, c) => ({ buy: t.buy + c.buy, sell: t.sell + c.sell }), { buy: 0, sell: 0 });
const ARMS = [[0, -21], [21, 0], [0, 21], [-21, 0]] as const; // :00 top, :15 right, :30 bottom, :45 left, like a clock face

/** One "molecule" per hour: a big circle for the hour and four small circles for its 15-minute slots. */
function Molecules({ cells, isOn, onPick }: { cells: Cell[]; isOn?: (b: number, n: number) => boolean; onPick?: (b: number, n: number) => void }) {
  const circle = (key: string, cx: number, cy: number, r: number, cs: Cell[], b: number, n: number, name: string) => {
    const on = !!isOn?.(b, n);
    return (
      <circle
        key={key} cx={cx} cy={cy} r={r} role={onPick ? "button" : undefined} aria-label={onPick ? name : undefined} aria-pressed={onPick ? on : undefined}
        tabIndex={onPick ? 0 : undefined} onClick={onPick ? () => onPick(b, n) : undefined}
        onKeyDown={onPick ? (e) => { if (e.key === "Enter" || e.key === " ") onPick(b, n); } : undefined}
        className={`${FILL(share(sumCells(cs)))} ${on ? "stroke-indigo-600" : "stroke-slate-400"} ${onPick ? "cursor-pointer" : ""}`} strokeWidth={on ? 2 : 0.6}
      />
    );
  };
  return (
    <div>
      <p className="mb-1 text-[10px] text-slate-500">Big circle = the hour (number is % buyers). Small circles = its 15-minute slots: :00 top, :15 right, :30 bottom, :45 left. Green = more buyers, red = more sellers.</p>
      <div className="grid grid-cols-4 gap-1 sm:grid-cols-6">
        {Array.from({ length: 24 }, (_, h) => {
          const four = cells.slice(h * 4, h * 4 + 4);
          const hp = share(sumCells(four));
          return (
            <div key={h} className="flex flex-col items-center">
              <svg viewBox="-30 -30 60 60" className="w-full max-w-[76px]">
                {ARMS.map(([x, y], q) => <line key={q} x1={0} y1={0} x2={x} y2={y} className="stroke-slate-300" strokeWidth={0.8} />)}
                {circle("hour", 0, 0, 13, four, h * 4, 4, `${hourText(h)} hour`)}
                <text textAnchor="middle" dominantBaseline="central" fontSize="9" fontWeight="bold" className="pointer-events-none fill-slate-900">{hp == null ? "—" : Math.round(hp)}</text>
                {four.map((c, q) => circle(`q${q}`, ARMS[q][0], ARMS[q][1], 6, [c], h * 4 + q, 1, slotText(h * 4 + q)))}
              </svg>
              <span className="text-[10px] text-slate-500">{hourText(h)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function BitgetFlowPanel({ coins, autoRun, onAutoDone }: { coins: { name: string; symbol: string }[]; autoRun?: boolean; onAutoDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [sel, setSel] = useState<Sel | null>(null);
  const [coin, setCoin] = useState("");
  const [openDay, setOpenDay] = useState<number | "all" | null>(null);
  const [openDate, setOpenDate] = useState<number | null>(null);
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
      for (const old of ["v1", "v2", "v3", "v4"]) localStorage.removeItem(`bitget-flow-${old}`); // older formats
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
          const day = (days[key] ??= emptyDay());
          const b = d.getHours() * 4 + Math.floor(d.getMinutes() / 15);
          day[2 * b] += Math.round(buy);
          day[2 * b + 1] += Math.round(sell);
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
      setError("Could not save in this browser (storage full or blocked).");
    }
    setFlow(next);
    if (coin && !saved[coin]) setCoin("");
  };

  // Lets the "Run all" button start this panel and learn when it is done
  useEffect(() => {
    if (!autoRun) return;
    void run().finally(() => onAutoDone?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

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
  const isOn = (d: number | null) => (b: number, n: number) => !!active && active.d === d && active.b === b && (active.n ?? 1) === n;
  const pick = (d: number | null, b: number | null, n = 1) => { setSel({ d, b, n }); setShowAll(false); };
  const jump = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "center" }));
  const label = (x: { d: number; b: number; p: number | null }) => `${DAYS[JS_DAY.indexOf(x.d)]} ${slotText(x.b)} (${x.p!.toFixed(1)}% buyers)`;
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
        <p className="font-bold">{active.d == null ? "All days" : DAYS[JS_DAY.indexOf(active.d)]}, {active.b == null ? "all day" : (active.n ?? 1) === 4 ? `${hourText(Math.floor(active.b / 4))} hour` : slotText(active.b)}: coins by % buyers</p>
        {part("Mostly buying", "text-emerald-700", buyers)}
        {part("Mostly selling", "text-rose-700", sellers)}
        {(buyers.length > 5 || sellers.length > 5) && (
          <button type="button" onClick={() => setShowAll(!showAll)} className="self-start font-bold text-indigo-700 underline">{showAll ? "Show top 5" : "Show all coins"}</button>
        )}
        <p className="text-[10px] text-slate-500">A single 15-minute slot is only a few candles per coin, so treat these as rough. Tap a coin to see its date and time history.</p>
      </div>
    );
  };

  // History for one coin, newest date first
  const coinDays = flow && coin ? flow.coins[coin] : undefined;
  const history = coinDays ? Object.entries(coinDays).map(([ts, day]) => ({ ts: Number(ts), cells: cellsOf(day) })).sort((a, b) => b.ts - a.ts) : [];
  const slots = history.flatMap((h) => h.cells.map((c, b) => ({ ts: h.ts, b, p: share(c) }))).filter((x) => x.p != null);
  const cBest = slots.length ? slots.reduce((a, c) => (c.p! > a.p! ? c : a)) : null;
  const cWorst = slots.length ? slots.reduce((a, c) => (c.p! < a.p! ? c : a)) : null;
  const coinTotal = sumCells(history.flatMap((h) => h.cells));

  return (
    <section className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900">Buyers vs sellers</h2>
            {flow ? (
              <span className="truncate text-[11px] text-slate-500">
                {Object.keys(flow.coins).length} coins · {Math.round((flow.hours / 24) * 10) / 10}d · {new Date(flow.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
              </span>
            ) : (
              <span className="text-[11px] text-slate-400">7 days · 15m bars</span>
            )}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse buyers vs sellers" : "Expand buyers vs sellers"}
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
              {cBest && <p><b className="text-emerald-700">Most buying:</b> {dateText(cBest.ts)} {slotText(cBest.b)} ({cBest.p!.toFixed(1)}% buyers)</p>}
              {cWorst && <p><b className="text-rose-700">Most selling:</b> {dateText(cWorst.ts)} {slotText(cWorst.b)} ({cWorst.p!.toFixed(1)}% buyers)</p>}
              {history.map((h) => {
                const t = sumCells(h.cells);
                const on = openDate === h.ts;
                return (
                  <div key={h.ts} className="rounded-lg border border-slate-200 p-2">
                    <button type="button" aria-expanded={on} onClick={() => setOpenDate(on ? null : h.ts)} className={`flex w-full items-center justify-between rounded px-2 py-1 ${tone(share(t))}`}>
                      <b>{dateText(h.ts)}</b>
                      <b className="tabular-nums">{share(t)?.toFixed(1) ?? "—"}% buyers · {on ? "hide" : "show chart"}</b>
                    </button>
                    {on && <div className="mt-1"><Molecules cells={h.cells} /></div>}
                  </div>
                );
              })}
              <p className="text-[11px] text-slate-500">Each big circle is an hour and the small ones are its 15-minute slots. — means no completed candle (the first and today's dates are partial).</p>
            </>
          )}
          {flow && !coin && best && worst && (
            <>
              <button type="button" onClick={() => { pick(best.d, best.b); setOpenDay(best.d); jump(`flow-day-${best.d}`); }} className="text-left"><b className="text-emerald-700">Most buying:</b> {label(best)}</button>
              <button type="button" onClick={() => { pick(worst.d, worst.b); setOpenDay(worst.d); jump(`flow-day-${worst.d}`); }} className="text-left"><b className="text-rose-700">Most selling:</b> {label(worst)}</button>
              <p className="text-[11px] text-slate-500">Open a day to see its chart: one big circle per hour with four small circles for the 15-minute slots. Tap any circle to see which coins were buying or selling then.</p>
              <p className="font-bold text-indigo-700">
                {now >= nextAt
                  ? "A new 15m candle is ready. Press Update to refresh."
                  : `Next update: after ${new Date(nextAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, when a new 15m candle closes. Once a day is plenty for a weekly pattern.`}
              </p>
              <p className="text-[11px] text-slate-500">The first and last day cover only part of their 24 hours, because the window is the last 168 hours.</p>
              {DAYS.map((name, i) => {
                const d = JS_DAY[i];
                const dayTotal = sumGrid(total, { d, b: null });
                const on = openDay === d;
                return (
                  <div key={name} id={`flow-day-${d}`} className="rounded-lg border border-slate-200 p-2">
                    <button type="button" aria-expanded={on} onClick={() => { setOpenDay(on ? null : d); pick(d, null); }} className={`flex w-full items-center justify-between rounded px-2 py-1 ${tone(share(dayTotal))}`}>
                      <b>{name} <span className="font-normal">{dayText(d)}</span></b>
                      <b className="tabular-nums">{share(dayTotal)?.toFixed(1) ?? "—"}% buyers · {on ? "hide" : "show chart"}</b>
                    </button>
                    {on && <div className="mt-1"><Molecules cells={total[d]} isOn={isOn(d)} onPick={(b, n) => pick(d, b, n)} /></div>}
                    {lists(d)}
                  </div>
                );
              })}
              <div id="flow-day-all" className="rounded-lg border border-slate-200 p-2">
                <button type="button" aria-expanded={openDay === "all"} onClick={() => { setOpenDay(openDay === "all" ? null : "all"); pick(null, null); }} className="flex w-full items-center justify-between rounded bg-slate-100 px-2 py-1">
                  <b>All days</b>
                  <b>{openDay === "all" ? "hide" : "show chart"}</b>
                </button>
                {openDay === "all" && (
                  <div className="mt-1">
                    <Molecules cells={Array.from({ length: SLOTS }, (_, b) => sumGrid(total, { d: null, b }))} isOn={isOn(null)} onPick={(b, n) => pick(null, b, n)} />
                  </div>
                )}
                {lists(null)}
              </div>
            </>
          )}
          {flow && (
            <p className="text-[11px] text-slate-500">
              Each circle is the estimated % of traded value that was buying in that hour or 15-minute slot (50 is balanced), added up across all your coins. Times are in your browser's time zone. This is an estimate from where each 15m candle closed in its range, not real order-by-order data, and a week is a small sample. Not a prediction.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
