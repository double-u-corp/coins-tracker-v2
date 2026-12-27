import { useEffect, useState } from "react";
import { BUDGET_USDT, planTrade, type Range } from "@/lib/positionSize";

const KEY = "bitget-size-v1";
type Saved = { mode: "isolated" | "cross"; lev: string; custom: string; dir: "LONG" | "SHORT" };
const DEFAULT: Saved = { mode: "isolated", lev: "20", custom: "", dir: "LONG" };
const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 6 });
const priceR = (r: Range) => (r.lo === r.hi ? px(r.lo) : `${px(r.lo)} to ${px(r.hi)}`);
const usdtR = (r: Range) => (r.lo === r.hi ? `${r.lo.toFixed(2)} USDT` : `${r.lo.toFixed(1)} to ${r.hi.toFixed(1)} USDT`);
const pctR = (r: Range) => (Math.round(r.lo) === Math.round(r.hi) ? `${Math.round(r.lo)}%` : `${Math.round(r.lo)} to ${Math.round(r.hi)}%`);

export default function BitgetSizePanel({ coins }: { coins: { name: string; price: number | null; atr: number | null; candle: { high: number; low: number } | null }[] }) {
  const [open, setOpen] = useState(false);
  const [s, setS] = useState<Saved>(DEFAULT);
  const [loaded, setLoaded] = useState(false);
  const [coin, setCoin] = useState("");
  const [entry, setEntry] = useState("");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [shown, setShown] = useState(false);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || "null");
      if (saved) setS({ mode: saved.mode === "cross" ? "cross" : "isolated", lev: saved.lev ?? DEFAULT.lev, custom: saved.custom ?? "", dir: saved.dir === "SHORT" ? "SHORT" : "LONG" });
    } catch {
      /* ignore bad storage */
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.removeItem(KEY);
      localStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* quota / private mode */
    }
  }, [s, loaded]);

  const set = (patch: Partial<Saved>) => { setS({ ...s, ...patch }); setShown(false); };
  const leverage = s.lev === "custom" ? Number(s.custom) : Number(s.lev);
  const picked = coins.find((c) => c.name === coin);
  const r = planTrade({ budgetUsdt: BUDGET_USDT, leverage, entry: Number(entry), dir: s.dir, atr: picked?.atr, candle: picked?.candle, sl: num(sl), tp: num(tp), mode: s.mode });

  const field = (label: string, el: React.ReactNode) => (
    <label className="grid grid-cols-2 items-center gap-3"><span className="text-right font-bold">{label}</span><span>{el}</span></label>
  );
  const input = "w-full rounded-md border border-slate-300 px-2 py-1";

  return (
    <section className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900">Position size</h2>
            <span className="text-[11px] text-slate-400">{BUDGET_USDT} USDT margin · {s.lev === "custom" ? s.custom || "?" : s.lev}x {s.mode}</span>
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse position size" : "Expand position size"}
          onClick={() => setOpen(!open)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
        >
          <span className="text-sm leading-none" aria-hidden>{open ? "▲" : "▼"}</span>
        </button>
      </div>
      {open && (
        <div className="mx-auto flex w-full max-w-md flex-col gap-2 border-t border-slate-100 px-3 pb-3 pt-2">
          <p className="text-center text-[11px] font-bold text-slate-600">Budget per trade: {BUDGET_USDT} USDT</p>
          {field("Coin", (
            <select value={coin} onChange={(e) => { const c = coins.find((x) => x.name === e.target.value); setCoin(e.target.value); if (c?.price) setEntry(String(c.price)); setShown(false); }} className={input}>
              <option value="">Pick a coin…</option>
              {coins.filter((c) => c.price).map((c) => <option key={c.name} value={c.name}>{c.name} {px(c.price!)}</option>)}
            </select>
          ))}
          {field("Direction", <select value={s.dir} onChange={(e) => set({ dir: e.target.value as Saved["dir"] })} className={input}><option value="LONG">Long</option><option value="SHORT">Short</option></select>)}
          {field("Margin mode", <select value={s.mode} onChange={(e) => set({ mode: e.target.value as Saved["mode"] })} className={input}><option value="isolated">Isolated</option><option value="cross">Cross</option></select>)}
          {field("Leverage", <select value={s.lev} onChange={(e) => set({ lev: e.target.value })} className={input}>{["5", "10", "20", "25", "50"].map((x) => <option key={x} value={x}>{x}x</option>)}<option value="custom">Custom…</option></select>)}
          {s.lev === "custom" && field("Custom leverage (x)", <input type="number" min="1" max="125" inputMode="decimal" value={s.custom} onChange={(e) => set({ custom: e.target.value })} className={input} />)}
          {field("Plan entry (USDT)", <input type="number" min="0" inputMode="decimal" value={entry} onChange={(e) => { setEntry(e.target.value); setShown(false); }} className={input} />)}
          {field("My own SL (optional)", <input type="number" min="0" inputMode="decimal" placeholder="empty = suggest" value={sl} onChange={(e) => { setSl(e.target.value); setShown(false); }} className={input} />)}
          {field("My own TP (optional)", <input type="number" min="0" inputMode="decimal" placeholder="empty = suggest" value={tp} onChange={(e) => { setTp(e.target.value); setShown(false); }} className={input} />)}
          <button type="button" onClick={() => setShown(true)} className="rounded-md bg-indigo-600 py-2 font-bold text-white">Compute</button>
          {shown && !r.ok && <p role="alert" className="text-center text-rose-700">{r.error}</p>}
          {shown && r.ok && (
            <div className="flex flex-col gap-2 tabular-nums">
              <p className="text-center text-sm"><b>Trade about {px(r.coins)} coins</b> <span className={r.side === "LONG" ? "font-bold text-emerald-700" : "font-bold text-rose-700"}>({r.side})</span></p>
              <p className="text-center">Margin {r.marginUsdt} USDT at {leverage}x {r.mode}, position about {Math.round(r.notionalUsdt)} USDT</p>
              <div className="rounded-lg border border-slate-200 p-2">
                <p><b>1. Entry</b> {px(Number(entry))}</p>
                <p className="mt-1"><b className="text-indigo-700">2. First target to watch (TP1):</b> about {priceR(r.tp1)}</p>
                <p className="pl-3">When price touches it, move your SL to break-even (about {px(r.breakEven)}, covers fees) or lock a small profit (about {priceR(r.smallProfit)}). At TP1 you would be up about {usdtR(r.tp1Gain)}.</p>
                <p className="mt-1"><b className="text-rose-700">3. Plan SL:</b> about {priceR(r.sl)}</p>
                <p className="pl-3">If it hits, you lose about <b className="text-rose-700">{usdtR(r.loss)}</b> ({pctR(r.lossPct)} of your margin).</p>
                <p className="mt-1"><b className="text-emerald-700">4. Plan TP:</b> about {priceR(r.tp)}</p>
                <p className="pl-3">If it hits, you gain about <b className="text-emerald-700">{usdtR(r.gain)}</b>.</p>
              </div>
              <p className="text-slate-600">{r.basis === "atr" ? `Levels come from this coin's average hourly range (about ${r.atrPct?.toFixed(2)}% of price) and the wick of its last 1H candle. ${r.slBasis === "wick" ? "The SL sits just beyond that wick." : r.slBasis === "wick-capped" ? "The wick is very long, so the SL is capped at 2.5 times the average range and sits inside it." : "The SL is 1.5 times the average range."} ${r.tp1Basis === "wick" ? "TP1 is the wick tip of that candle." : "TP1 is the same distance as the SL."} TP is twice the SL distance. They are rough ranges, not exact prices.` : "Levels use your own SL (and TP if you entered one)."}</p>
              {r.liq != null && <p>Estimated liquidation: {px(r.liq)} USDT{r.mode === "cross" ? " (if only this margin backed the trade)" : ""}</p>}
              {r.liqFirst && <p role="alert" className="font-bold text-rose-700">{r.mode === "isolated" ? "Liquidation can come before this SL. Lower the leverage or use a closer SL." : "This SL is beyond the trade's own liquidation level. In cross, your other balance would be used to keep it open."}</p>}
              {r.mode === "cross" && <p className="text-slate-600">Cross uses your whole account balance as margin, so a losing trade can cost more than the {r.marginUsdt} USDT you planned.</p>}
              <p className="text-slate-500">Moving the SL to break-even helps, but a normal shake can still stop you out near zero before the real move, and it does not guarantee a profit. This page cannot move the SL for you: set a price alert at TP1, or a conditional order on Bitget. Stop orders can slip in fast markets. Round the coin amount down to the exchange's step. Fees and funding are not included, and liquidation assumes a 0.5% maintenance rate.</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
