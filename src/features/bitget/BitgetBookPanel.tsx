import { useEffect, useState } from "react";

const KEY = "bitget-book-v1";
type Bucket = { from: number; to: number; value: number };
type Book = {
  name: string; mid: number; cover: number; bidValue: number; askValue: number; buyPct: number;
  bidWall: { price: number; value: number }; askWall: { price: number; value: number };
  ladder: { asks: Bucket[]; bids: Bucket[] };
  fills: { buyPct: number; n: number; minutes: number } | null;
};
type Saved = { at: number; failed: number; rows: Book[] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });
const money = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0));
const pctText = (c: number) => `±${(c * 100).toFixed(c < 0.001 ? 3 : 2)}%`;

export default function BitgetBookPanel({ coins }: { coins: { name: string; symbol: string }[] }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [coin, setCoin] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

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
    const rows: Book[] = [];
    let failed = 0;
    for (const [i, c] of coins.entries()) {
      setStatus(`Loading ${i + 1} of ${coins.length}`);
      try {
        const r = await fetch(`/api/bitget-book?symbol=${c.symbol}`);
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        rows.push({ ...j, name: c.name });
      } catch {
        failed++;
      }
      await sleep(250);
    }
    setStatus("");
    if (!rows.length) return setError("Could not load any coin. Try again in a minute.");
    const next: Saved = { at: Date.now(), failed, rows };
    try {
      localStorage.removeItem(KEY);
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* quota / private mode */
    }
    setSaved(next);
    if (coin && !rows.some((r) => r.name === coin)) setCoin("");
  };

  const rows = saved?.rows ?? [];
  const sel = rows.find((r) => r.name === coin);
  const list = (title: string, color: string, items: Book[], text: (r: Book) => string) => (
    <div className="rounded-lg border border-slate-200 p-2">
      <p className={`mb-1 font-bold ${color}`}>{title}</p>
      {items.length === 0 && <p className="text-slate-500">None</p>}
      {items.map((r) => (
        <button key={r.name} type="button" onClick={() => setCoin(r.name)} className="flex w-full justify-between tabular-nums">
          <span>{r.name}</span><span>{text(r)}</span>
        </button>
      ))}
    </div>
  );
  const byBook = [...rows].sort((a, b) => b.buyPct - a.buyPct);
  const withFills = rows.filter((r) => r.fills).sort((a, b) => b.fills!.buyPct - a.fills!.buyPct);
  const bookText = (r: Book) => `${r.buyPct.toFixed(0)}% bids · ${pctText(r.cover)}`;
  const fillText = (r: Book) => `${r.fills!.buyPct.toFixed(0)}% buys · ${Math.max(1, Math.round(r.fills!.minutes))} min`;

  return (
    <section className="rounded-xl border border-slate-300 bg-white p-3 text-xs text-slate-800">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-full rounded-md border border-indigo-500 bg-indigo-600 px-3 py-2 font-bold text-white sm:w-auto">
        {open ? "Hide" : "Show"} order book and recent trades
      </button>
      {open && (
        <div className="mt-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!!status} onClick={() => void run()} className="rounded-md border border-slate-400 px-3 py-1 font-bold disabled:opacity-50">
              {status || (saved ? "↻ Fetch order books" : "Fetch order books")}
            </button>
            {saved && <span>{rows.length} coins, updated {new Date(saved.at).toLocaleTimeString()}{saved.failed ? `, ${saved.failed} failed` : ""}</span>}
          </div>
          {error && <p role="alert" className="text-rose-700">{error}</p>}
          {saved && (
            <>
              <div className="flex items-center gap-2">
                <select aria-label="Coin" value={coin} onChange={(e) => setCoin(e.target.value)} className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1">
                  <option value="">All coins (summary)</option>
                  {[...rows].sort((a, b) => a.name.localeCompare(b.name)).map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
                </select>
                <button type="button" onClick={() => setCoin("")} className="rounded-md border border-slate-400 px-3 py-1 font-bold">Reset filter</button>
              </div>
              {sel ? (
                <div className="flex flex-col gap-1 tabular-nums">
                  <p className="font-bold">{sel.name}: price {px(sel.mid)} USDT, book covers {pctText(sel.cover)}</p>
                  <p><b className="text-emerald-700">Bids {money(sel.bidValue)}</b> / <b className="text-rose-700">Asks {money(sel.askValue)}</b> USDT ({sel.buyPct.toFixed(1)}% bids)</p>
                  <p>Biggest buy wall: {px(sel.bidWall.price)} ({money(sel.bidWall.value)}) · biggest sell wall: {px(sel.askWall.price)} ({money(sel.askWall.value)})</p>
                  {sel.fills && <p>Last {sel.fills.n} trades (about {Math.max(1, Math.round(sel.fills.minutes))} min): <b className={sel.fills.buyPct >= 50 ? "text-emerald-700" : "text-rose-700"}>{sel.fills.buyPct.toFixed(1)}% buys</b></p>}
                  {(() => {
                    const max = Math.max(...sel.ladder.asks.map((b) => b.value), ...sel.ladder.bids.map((b) => b.value), 1);
                    const row = (b: Bucket, color: string, bar: string) => (
                      <div key={b.from} className="flex items-center gap-2">
                        <span className={`w-28 shrink-0 ${color}`}>{px(b.from)}–{px(b.to)}</span>
                        <div className="h-3 flex-1 rounded bg-slate-100"><div className={`h-3 rounded ${bar}`} style={{ width: `${(b.value / max) * 100}%` }} /></div>
                        <span className="w-14 shrink-0 text-right">{money(b.value)}</span>
                      </div>
                    );
                    return (
                      <div className="mt-1 flex flex-col gap-0.5">
                        <p className="font-bold text-rose-700">Sell orders (asks), farthest first</p>
                        {[...sel.ladder.asks].reverse().map((b) => row(b, "text-rose-700", "bg-rose-400"))}
                        <p className="my-0.5 text-center font-bold">▼ price {px(sel.mid)} ▲</p>
                        {sel.ladder.bids.map((b) => row(b, "text-emerald-700", "bg-emerald-400"))}
                        <p className="font-bold text-emerald-700">Buy orders (bids), nearest first</p>
                      </div>
                    );
                  })()}
                </div>
              ) : (
                <>
                  {list("Most buy orders in the book", "text-emerald-700", byBook.slice(0, 5), bookText)}
                  {list("Most sell orders in the book", "text-rose-700", byBook.slice(-5).reverse(), bookText)}
                  {list("Most buying in recent trades", "text-emerald-700", withFills.slice(0, 5), fillText)}
                  {list("Most selling in recent trades", "text-rose-700", withFills.slice(-5).reverse(), fillText)}
                </>
              )}
              <p className="text-[11px] text-slate-500">
                The book is a live snapshot of waiting orders, not a history, and large orders can be pulled or faked. Bitget returns at most 1000 price levels, so for big coins the book only covers a very thin range around the price, shown as ±%. Recent trades are the real buy or sell side of the last 100 fills. Tap a coin to see its price levels. Not a prediction.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
