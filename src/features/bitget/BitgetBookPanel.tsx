import { useEffect, useState } from "react";
import { GROUP_LABEL, groupOf, type CoinGroup, type GroupBreadth } from "@/lib/coinGroups";

const KEY = "bitget-book-v1";
type Bucket = { from: number; to: number; value: number };
type Book = {
  name: string; mid: number; cover: number; bidValue: number; askValue: number; buyPct: number;
  bidWall: { price: number; value: number }; askWall: { price: number; value: number };
  ladder: { asks: Bucket[]; bids: Bucket[] };
  fills: { buyPct: number; n: number; minutes: number } | null;
  levels?: { bids: [number, number][]; asks: [number, number][] };
  bigBids?: Big[]; bigAsks?: Big[];
  at?: number;
};
type Big = { price: number; size: number; value: number; dist: number };
type Saved = { at: number; failed: number; rows: Book[] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });
const money = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0));
const pctText = (c: number) => `±${(c * 100).toFixed(c < 0.001 ? 3 : 2)}%`;

export default function BitgetBookPanel({ coins, autoRun, onAutoDone }: { coins: { name: string; symbol: string }[]; autoRun?: boolean; onAutoDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [coin, setCoin] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [count, setCount] = useState(10);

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

  // Lets the "Run all" button start this panel and learn when it is done
  useEffect(() => {
    if (!autoRun) return;
    void run().finally(() => onAutoDone?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  // Update one coin only and keep the rest of the saved order books
  const runOne = async (name: string) => {
    const c = coins.find((x) => x.name === name);
    if (status || !c || !saved) return;
    setError("");
    setStatus(`Updating ${name}`);
    try {
      const r = await fetch(`/api/bitget-book?symbol=${c.symbol}&fresh=1`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      const next: Saved = { ...saved, rows: saved.rows.map((x) => (x.name === name ? { ...j, name } : x)) };
      try {
        localStorage.removeItem(KEY);
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* quota / private mode */
      }
      setSaved(next);
    } catch (e) {
      setError(`Could not update ${name}: ${(e as Error).message}`);
    }
    setStatus("");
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

  // Peer-flow group sides (bullish / bearish) for the snapshot header
  let peerGroups: GroupBreadth[] = [];
  try {
    const s = JSON.parse(localStorage.getItem("bitget-peerflow-v1") || "null") as { groups?: GroupBreadth[] } | null;
    peerGroups = s?.groups ?? [];
  } catch { /* ignore */ }
  const sideOf = (g: CoinGroup) => peerGroups.find((x) => x.group === g)?.side ?? "mixed";
  const groupLeanLine = (["btc", "alts", "ai", "quantum", "independent", "gold"] as CoinGroup[])
    .map((g) => {
      const s = sideOf(g);
      if (s === "mixed") return null;
      return `${GROUP_LABEL[g]}: ${s}`;
    })
    .filter(Boolean) as string[];

  return (
    <section className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900">Order book</h2>
            {saved ? (
              <span className="truncate text-[11px] text-slate-500">
                {rows.length} coins · {new Date(saved.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                {saved.failed ? ` · ${saved.failed} failed` : ""}
              </span>
            ) : (
              <span className="text-[11px] text-slate-400">bids, asks & recent trades</span>
            )}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse order book" : "Expand order book"}
          onClick={() => setOpen(!open)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
        >
          <span className="text-sm leading-none" aria-hidden>{open ? "▲" : "▼"}</span>
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-2 border-t border-slate-100 px-3 pb-3 pt-2">
          {groupLeanLine.length > 0 && (
            <div className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px]">
              <span className="font-bold text-slate-800">Group lean (from Peer flow): </span>
              {groupLeanLine.map((line, i) => (
                <span key={line} className={line.includes("bullish") ? "text-emerald-800" : "text-rose-800"}>
                  {i > 0 ? " · " : ""}
                  {line}
                </span>
              ))}
            </div>
          )}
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
                <div className="flex flex-col gap-2 tabular-nums">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" disabled={!!status} onClick={() => void runOne(sel.name)} className="rounded-md border border-indigo-500 bg-indigo-600 px-3 py-1 font-bold text-white disabled:opacity-50">
                      {status || `↻ Update ${sel.name} only`}
                    </button>
                    {sel.at && <span>updated {new Date(sel.at).toLocaleTimeString()}</span>}
                  </div>
                  <p className="font-bold">{sel.name}: price {px(sel.mid)} USDT, book covers {pctText(sel.cover)}</p>
                  <p><b className="text-emerald-700">Bids {money(sel.bidValue)}</b> / <b className="text-rose-700">Asks {money(sel.askValue)}</b> USDT ({sel.buyPct.toFixed(1)}% bids)</p>
                  {sel.fills && <p>Last {sel.fills.n} trades (about {Math.max(1, Math.round(sel.fills.minutes))} min): <b className={sel.fills.buyPct >= 50 ? "text-emerald-700" : "text-rose-700"}>{sel.fills.buyPct.toFixed(1)}% buys</b></p>}
                  {sel.levels ? (
                    <>
                      <p className="font-bold">Orders nearest the price, side by side</p>
                      <div className="grid grid-cols-2 gap-2">
                        {([["Buy orders (bids)", "text-emerald-700", "bg-emerald-100", sel.levels.bids], ["Sell orders (asks)", "text-rose-700", "bg-rose-100", sel.levels.asks]] as const).map(([title, color, bar, list]) => {
                          const shown = list.slice(0, count);
                          const max = Math.max(...shown.map(([p, q]) => p * q), 1);
                          return (
                            <div key={title}>
                              <p className={`font-bold ${color}`}>{title}</p>
                              <div className="flex justify-between text-[10px] text-slate-500"><span>Price</span><span>USDT</span></div>
                              {shown.map(([p, q]) => (
                                <div key={p} className="relative flex justify-between px-1 py-0.5">
                                  <div className={`absolute inset-y-0 right-0 rounded-sm ${bar}`} style={{ width: `${((p * q) / max) * 100}%` }} />
                                  <span className="relative">{px(p)}</span>
                                  <span className="relative">{money(p * q)}</span>
                                </div>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                      <button type="button" onClick={() => setCount(count >= 50 ? 10 : count === 10 ? 25 : 50)} className="self-start font-bold text-indigo-700 underline">
                        Showing {count} levels each side, tap for {count >= 50 ? "10" : count === 10 ? "25" : "50"}
                      </button>
                      <p className="font-bold">Biggest single orders</p>
                      <div className="grid grid-cols-2 gap-2">
                        {([["Buy walls", "text-emerald-700", sel.bigBids], ["Sell walls", "text-rose-700", sel.bigAsks]] as const).map(([title, color, list]) => (
                          <div key={title}>
                            <p className={`font-bold ${color}`}>{title}</p>
                            {(list ?? []).map((o) => (
                              <p key={o.price} className="flex justify-between"><span>{px(o.price)} <span className="text-slate-500">({o.dist >= 0 ? "+" : ""}{o.dist.toFixed(2)}%)</span></span><span>{money(o.value)}</span></p>
                            ))}
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="text-slate-500">Press Update {sel.name} only to load the price levels.</p>
                  )}
                  <details>
                    <summary className="cursor-pointer text-slate-500">Depth by price range (grouped)</summary>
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
                  </details>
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
                The book is a live snapshot of waiting orders, not a history, and large orders can be pulled or faked. Bitget returns at most 1000 price levels, so for big coins the book only covers a very thin range around the price, shown as ±%. Recent trades are the real buy or sell side of the last 100 fills. Tap a coin to see its price levels side by side, and use its own Update button to refresh only that coin. Not a prediction.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
