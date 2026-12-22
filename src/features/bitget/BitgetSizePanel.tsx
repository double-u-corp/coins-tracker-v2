import { useEffect, useState } from "react";
import { sizePosition } from "@/lib/positionSize";

const KEY = "bitget-size-v1";
const BUDGET_USDT = 15; // fixed margin per trade
type Saved = { mode: "isolated" | "cross"; lev: string; custom: string };
const DEFAULT: Saved = { mode: "isolated", lev: "20", custom: "" };
const num = (s: string) => (s.trim() === "" ? NaN : Number(s));
const usdt = (n: number) => `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDT`;
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 6 });

export default function BitgetSizePanel({ coins }: { coins: { name: string; price: number | null }[] }) {
  const [open, setOpen] = useState(false);
  const [s, setS] = useState<Saved>(DEFAULT);
  const [loaded, setLoaded] = useState(false);
  const [entry, setEntry] = useState("");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [shown, setShown] = useState(false);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || "null");
      if (saved) setS({ mode: saved.mode === "cross" ? "cross" : "isolated", lev: saved.lev ?? DEFAULT.lev, custom: saved.custom ?? "" });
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
  const leverage = s.lev === "custom" ? num(s.custom) : Number(s.lev);
  const r = sizePosition({ budgetUsdt: BUDGET_USDT, leverage, entry: num(entry), sl: num(sl), tp: tp.trim() ? num(tp) : undefined, mode: s.mode });

  const field = (label: string, el: React.ReactNode) => (
    <label className="flex flex-col items-center gap-1 text-center font-bold">{label}<span className="w-full font-normal">{el}</span></label>
  );
  const input = "w-full rounded-md border border-slate-300 px-2 py-1 text-center";

  return (
    <section className="rounded-xl border border-slate-300 bg-white p-3 text-xs text-slate-800">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-full rounded-md border border-indigo-500 bg-indigo-600 px-3 py-2 font-bold text-white sm:w-auto">
        {open ? "Hide" : "Show"} position size calculator
      </button>
      {open && (
        <div className="mx-auto mt-3 flex w-full max-w-xs flex-col gap-3">
          <p className="text-center text-sm font-bold">Budget per trade: {BUDGET_USDT} USDT</p>
          {field("Margin mode", <select value={s.mode} onChange={(e) => set({ mode: e.target.value as Saved["mode"] })} className={input}><option value="isolated">Isolated</option><option value="cross">Cross</option></select>)}
          {field("Leverage", <select value={s.lev} onChange={(e) => set({ lev: e.target.value })} className={input}>{["5", "10", "20", "25", "50"].map((x) => <option key={x} value={x}>{x}x</option>)}<option value="custom">Custom…</option></select>)}
          {s.lev === "custom" && field("Custom leverage (x)", <input type="number" min="1" max="125" inputMode="decimal" value={s.custom} onChange={(e) => set({ custom: e.target.value })} className={input} />)}
          {coins.length > 0 && field("Fill entry from a coin", (
            <select value="" onChange={(e) => { const c = coins.find((x) => x.name === e.target.value); if (c?.price) { setEntry(String(c.price)); setShown(false); } }} className={input}>
              <option value="">Coin price…</option>
              {coins.filter((c) => c.price).map((c) => <option key={c.name} value={c.name}>{c.name} {px(c.price!)}</option>)}
            </select>
          ))}
          {field("Plan entry price (USDT)", <input type="number" min="0" inputMode="decimal" value={entry} onChange={(e) => { setEntry(e.target.value); setShown(false); }} className={input} />)}
          {field("Plan SL price (USDT)", <input type="number" min="0" inputMode="decimal" value={sl} onChange={(e) => { setSl(e.target.value); setShown(false); }} className={input} />)}
          {field("Plan TP price (USDT, optional)", <input type="number" min="0" inputMode="decimal" placeholder="leave empty" value={tp} onChange={(e) => { setTp(e.target.value); setShown(false); }} className={input} />)}
          <button type="button" onClick={() => setShown(true)} className="rounded-md bg-indigo-600 py-2 font-bold text-white">Compute</button>
          {shown && !r.ok && <p role="alert" className="text-center text-rose-700">{r.error}</p>}
          {shown && r.ok && (
            <div className="flex flex-col gap-1 text-center tabular-nums">
              <p className="text-sm"><b>Trade {px(r.coins)} coins</b> <span className={r.side === "LONG" ? "font-bold text-emerald-700" : "font-bold text-rose-700"}>({r.side}, from your SL)</span></p>
              <p>Margin {usdt(r.marginUsdt)} at {leverage}x {r.mode}: position worth {usdt(r.notionalUsdt)}</p>
              <p>Loss if the SL hits: <b className="text-rose-700">{usdt(r.lossUsdt)}</b> ({r.lossPct.toFixed(0)}% of your margin)</p>
              {r.tp && (r.tp.wrongSide ? <p className="text-amber-700">TP is on the wrong side of your entry for a {r.side}.</p> : <p>If TP hits: <b className="text-emerald-700">+{usdt(r.tp.profitUsdt)}</b> (reward to risk {r.tp.rr.toFixed(2)} : 1)</p>)}
              {r.liq != null && <p>Estimated liquidation: {px(r.liq)} USDT{r.mode === "cross" ? " (if only this margin backed the trade)" : ""}</p>}
              {r.liqFirst && <p role="alert" className="font-bold text-rose-700">{r.mode === "isolated" ? "Liquidation comes before your SL. Lower the leverage or move the SL closer." : "Your SL is beyond this trade's own liquidation level. In cross, your other balance would be used to keep it open."}</p>}
              {r.mode === "cross" && <p className="text-slate-600">Cross uses your whole account balance as margin, so a losing trade can cost more than the {usdt(r.marginUsdt)} you planned.</p>}
              <p className="text-slate-500">Round the coin amount down to the step the exchange allows. Fees and funding are not included. The side comes from where you put the SL, below the entry for a long and above it for a short. Liquidation uses an assumed 0.5% maintenance rate, so check the exchange's own figure.</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
