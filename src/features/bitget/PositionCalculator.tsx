import { useState } from "react";
import type { SignalResult } from "./bitgetCardSignal";

type Props = { name: string; price: number | null; signal?: SignalResult; label: string; onClose: () => void };
const fmt = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 6 });
const MMR = 0.005; // assumed maintenance margin rate, for the liquidation estimate

export default function PositionCalculator({ name, price, signal, label, onClose }: Props) {
  const atr = signal?.timeframes?.["1H"]?.atr;
  const [usdt, setUsdt] = useState("");
  const [lev, setLev] = useState("10");
  const [side, setSide] = useState<"LONG" | "SHORT">(label.includes("SHORT") ? "SHORT" : "LONG");
  const [entry, setEntry] = useState(price ? String(price) : "");
  const [res, setRes] = useState<{ qty: number; size: number; margin: number; sl: number; tp: number; liq: number; loss: number; gain: number } | null>(null);
  const [msg, setMsg] = useState("");

  const compute = () => {
    const m = Number(usdt), l = Number(lev), e = Number(entry);
    setRes(null);
    if (!(m > 0 && l >= 1 && e > 0)) return setMsg("Enter your USDT, leverage (1 or more) and entry price.");
    if (!atr) return setMsg("No 1H range for this coin yet. Fetch signals first.");
    const d = side === "LONG" ? 1 : -1;
    const qty = (m * l) / e;
    const sl = e - d * 1.5 * atr, tp = e + d * 3 * atr;
    setMsg("");
    setRes({ qty, size: m * l, margin: m, sl, tp, liq: e * (1 - d * (1 / l - MMR)), loss: qty * Math.abs(e - sl), gain: qty * Math.abs(tp - e) });
  };

  const field = (text: string, value: string, set: (v: string) => void) => (
    <label className="flex items-center justify-between gap-2">
      {text}
      <input type="number" min="0" inputMode="decimal" value={value} onChange={(ev) => { set(ev.target.value); setRes(null); }} className="w-32 rounded-md border border-slate-300 px-2 py-1" />
    </label>
  );
  const slPastLiq = res && (side === "LONG" ? res.sl <= res.liq : res.sl >= res.liq);

  return (
    <aside aria-label="Position size calculator" className="fixed bottom-3 right-3 z-50 flex max-h-[80vh] w-72 flex-col gap-2 overflow-y-auto rounded-xl border-2 border-indigo-400 bg-white p-3 text-xs text-slate-800 shadow-xl">
      <div className="flex justify-between">
        <b className="text-sm">{name} size</b>
        <button type="button" onClick={onClose} className="font-bold text-slate-500">Close</button>
      </div>
      {label !== "LONG" && label !== "SHORT" && <p className="rounded bg-amber-50 p-1 text-amber-900">This coin is {label || "not scanned"}, not a confirmed entry.</p>}
      {field("My USDT (margin)", usdt, setUsdt)}
      {field("Isolated leverage (x)", lev, setLev)}
      {field("Entry price", entry, setEntry)}
      <label className="flex items-center justify-between">
        Side
        <select value={side} onChange={(ev) => { setSide(ev.target.value as "LONG" | "SHORT"); setRes(null); }} className="w-32 rounded-md border border-slate-300 px-2 py-1">
          <option value="LONG">LONG</option>
          <option value="SHORT">SHORT</option>
        </select>
      </label>
      <button type="button" onClick={compute} className="rounded-md bg-indigo-600 py-2 font-bold text-white">Compute</button>
      {msg && <p role="alert" className="text-rose-700">{msg}</p>}
      {res && (
        <div className="flex flex-col gap-1 tabular-nums">
          <p><b>Coins: {fmt(res.qty)}</b> (position {fmt(res.size)} USDT)</p>
          <p><b>SL {fmt(res.sl)}</b>: lose about {res.loss.toFixed(2)} USDT ({((res.loss / res.margin) * 100).toFixed(0)}% of margin)</p>
          <p><b>TP {fmt(res.tp)}</b>: gain about {res.gain.toFixed(2)} USDT</p>
          <p>Estimated liquidation: {Number(lev) > 1 ? fmt(res.liq) : "none shown at 1x"}</p>
          {slPastLiq && Number(lev) > 1 && <p role="alert" className="font-bold text-rose-700">Liquidation comes before your SL. Lower the leverage.</p>}
          <p className="text-slate-500">Excludes fees, funding and slippage. Check the exchange’s own figures before ordering.</p>
        </div>
      )}
    </aside>
  );
}
