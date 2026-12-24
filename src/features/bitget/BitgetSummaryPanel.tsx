import { useEffect, useState } from "react";
import { buildSummary, type CoinSnap, type Source } from "@/lib/runSummary";
import { labelOf, type SignalResult } from "./BitgetCardSignal";
import { computeFlags } from "./BitgetCatalystPanel";

const KEY = "bitget-summary-v1";
const MAX_NOTES = 10;
const FRESH_MS = 15 * 60_000; // without a Run all in progress, data older than this is not trusted
type RowLike = { name: string; symbol: string; bitgetSymbol: string; lastPrice: number | null; price24hPcnt: number | null; available: boolean };
type Note = { id: number; at: number; lean: string; text: string };
type Frame = { tf: string; bull: number; bear: number; mixed: number };

/** Bold text inside a line: **like this**. */
function inline(text: string, key: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") && p.endsWith("**") ? <b key={`${key}${i}`}>{p.slice(2, -2)}</b> : p));
}

/** Tiny markdown viewer for the note: ## and ### headings, - bullets, **bold** and paragraphs. */
export function Markdown({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = (k: number) => {
    if (!list.length) return;
    out.push(<ul key={`ul${k}`} className="my-1 list-disc space-y-0.5 pl-5">{list.map((l, i) => <li key={i}>{inline(l, `${k}-${i}`)}</li>)}</ul>);
    list = [];
  };
  text.split("\n").forEach((line, n) => {
    if (line.startsWith("- ")) { list.push(line.slice(2)); return; }
    flush(n);
    if (line.startsWith("### ")) out.push(<h4 key={n} className="mt-3 rounded bg-slate-100 px-2 py-1 font-bold">{inline(line.slice(4), `h${n}`)}</h4>);
    else if (line.startsWith("## ")) out.push(<h3 key={n} className="mt-4 border-b border-slate-300 pb-0.5 text-sm font-bold text-indigo-800">{inline(line.slice(3), `h${n}`)}</h3>);
    else if (line.trim()) out.push(<p key={n} className="my-1">{inline(line, `p${n}`)}</p>);
  });
  flush(-1);
  return <div className="text-[13px] leading-snug">{out}</div>;
}

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

export default function BitgetSummaryPanel({ rows, signals, mood, whale, pricesAt, since, autoRun, onAutoDone }: {
  rows: RowLike[]; signals: Record<string, SignalResult>;
  mood: { label: string; frames: Frame[] };
  whale: { m15: number | null; h1: number | null; at: number } | null;
  pricesAt: number | null; // when prices were last fetched
  since?: number; // set while Run all is working: only data loaded after this moment counts as fresh
  autoRun?: boolean; onAutoDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    const saved = read<Note[]>(KEY);
    if (Array.isArray(saved)) setNotes(saved);
  }, []);

  const make = () => {
    setError("");
    const cutoff = since ?? Date.now() - FRESH_MS; // data loaded before this is treated as old
    const savedBook = read<{ at?: number; rows?: { name: string; buyPct: number; at?: number; fills: { buyPct: number } | null }[] }>("bitget-book-v1");
    const bookAt = savedBook?.at ?? null;
    const bookFresh = bookAt != null && bookAt >= cutoff;
    // Each coin can also have been updated on its own, so check its own time too
    const book = new Map((savedBook?.rows ?? []).filter((b) => (b.at ?? bookAt ?? 0) >= cutoff).map((b) => [b.name, b]));
    const signalsAt = Math.max(0, ...Object.values(signals).map((x) => (x.updatedAt ? Date.parse(x.updatedAt) : 0))) || null;
    const whaleFresh = whale != null && whale.at >= cutoff - 150_000; // the server caches the whale reading for up to 2 minutes
    const sources: Source[] = [
      { name: "Prices", at: pricesAt, fresh: pricesAt != null && pricesAt >= cutoff, used: true },
      { name: "Signals", at: signalsAt, fresh: signalsAt != null && signalsAt >= cutoff, used: true },
      { name: "Order books and recent trades", at: bookAt, fresh: bookFresh, used: bookFresh || book.size > 0 },
      { name: "BTC whale flow", at: whale?.at ?? null, fresh: whaleFresh, used: whaleFresh },
    ];
    const size = read<{ lev?: string; custom?: string; mode?: string }>("bitget-size-v1");
    const leverage = size?.lev === "custom" ? Number(size.custom) || 20 : Number(size?.lev) || 20;
    const flags = computeFlags(rows, signals);
    const coins: CoinSnap[] = rows.filter((r) => r.available).map((r) => {
      const sg = signals[r.symbol];
      const b = book.get(r.name);
      return {
        name: r.name, price: r.lastPrice,
        labels: { m15: labelOf(sg?.m15), h1: labelOf(sg), h4: labelOf(sg?.h4) },
        rsi1h: sg?.timeframes?.["1H"]?.rsi ?? null, atr1h: sg?.timeframes?.["1H"]?.atr ?? null,
        candle: sg?.timeframes?.["1H"]?.high != null ? { open: sg.timeframes["1H"]!.open, high: sg.timeframes["1H"]!.high, low: sg.timeframes["1H"]!.low, close: sg.timeframes["1H"]!.close, ts: sg.timeframes["1H"]!.candleTs } : null,
        rise4h: sg?.timeframes?.["1H"]?.chg4 ?? null,
        dir15: sg?.timeframes?.["15m"]?.direction ?? null, dir1h: sg?.timeframes?.["1H"]?.direction ?? null, hourPct: sg?.timeframes?.["15m"]?.chg4 ?? null,
        book: b ? { bidsPct: b.buyPct, fillsBuyPct: b.fills?.buyPct ?? null } : null,
        flaggedConfirmed: flags.some((f) => f.pair === r.symbol && f.confirmed),
      };
    });
    const btcRow = rows.find((r) => r.bitgetSymbol === "BTCUSDT");
    const t = btcRow ? signals[btcRow.symbol]?.timeframes : undefined;
    const a15 = t?.["15m"];
    const f15 = mood.frames.find((f) => f.tf === "15m");
    const s = buildSummary({
      moodLabel: mood.label,
      btc: a15 ? { m15Pct: a15.open ? (a15.close / a15.open - 1) * 100 : null, hourPct: a15.chg4 ?? null, dir15: a15.direction, dir1h: t?.["1H"]?.direction ?? null } : null,
      breadth15: f15 ? { bull: f15.bull, bear: f15.bear, n: f15.bull + f15.bear + f15.mixed } : null,
      whale: whaleFresh && whale ? { m15: whale.m15, h1: whale.h1 } : null, sources, staleLimit: since ? "this run" : "15 minutes", coins, leverage, mode: size?.mode === "cross" ? "cross" : "isolated",
    });
    const next = [{ id: Date.now(), at: Date.now(), lean: s.lean, text: s.text }, ...notes].slice(0, MAX_NOTES);
    save(next);
  };

  const save = (next: Note[]) => {
    setNotes(next);
    try {
      localStorage.removeItem(KEY);
      if (next.length) localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      setError("Could not save in this browser (storage full or blocked).");
    }
  };

  // Lets the "Run all" button write the note once every other step has finished
  useEffect(() => {
    if (!autoRun) return;
    make();
    onAutoDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  const latest = notes[0];

  return (
    <section className="rounded-xl border border-slate-300 bg-white p-3 text-xs text-slate-800">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-full rounded-md border border-indigo-500 bg-indigo-600 px-3 py-2 font-bold text-white sm:w-auto">
        {open ? "Hide" : "Show"} run summary note{latest ? ` (${latest.lean})` : ""}
      </button>
      {open && (
        <div className="mt-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={make} className="rounded-md border border-slate-400 px-3 py-1 font-bold">Make note from the latest data</button>
            <span className="text-slate-500">Made automatically at the end of Run all.</span>
          </div>
          {error && <p role="alert" className="text-rose-700">{error}</p>}
          {!latest && <p className="text-slate-500">No note yet. Press Run all, or make one from whatever is loaded now.</p>}
          {latest && (
            <div className="rounded-lg border border-slate-200 p-2">
              <p className="mb-1 font-bold">{new Date(latest.at).toLocaleString()}</p>
              <Markdown text={latest.text} />
            </div>
          )}
          {notes.length > 1 && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <p className="font-bold">Earlier notes ({notes.length - 1})</p>
                <button type="button" onClick={() => save([])} className="font-bold text-rose-700 underline">Delete all</button>
              </div>
              {notes.slice(1).map((n) => (
                <details key={n.id} className="rounded border border-slate-200 p-2">
                  <summary className="cursor-pointer">{new Date(n.at).toLocaleString()} · leaning {n.lean}</summary>
                  <div className="mt-1"><Markdown text={n.text} /></div>
                  <button type="button" onClick={() => save(notes.filter((x) => x.id !== n.id))} className="mt-1 font-bold text-rose-700 underline">Delete</button>
                </details>
              ))}
            </div>
          )}
          <div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] leading-snug text-amber-900">
            <p><b>How to read this page.</b> Signals are based on completed candles, not the live price. The 15m, 1H and 4H labels can change only when their own or a related candle closes. Filters and 2x counts follow the 1H label.</p>
            <p className="mt-1">Prices are live Bitget SPOT USDT last prices for your tracked coins. They are stored only in this browser (localStorage), not the database. Compare to the previous check for since-last-scan %, or use Bitget 24h %.</p>
          </div>
          <p className="text-[11px] text-slate-500">The note is written by fixed rules from your own data (market label, BTC moves, 15m breadth, BTC whale flow, coin labels, order book and calculator levels). It is not a prediction, and the thresholds are my own picks. The last {MAX_NOTES} notes are kept in this browser.</p>
        </div>
      )}
    </section>
  );
}
