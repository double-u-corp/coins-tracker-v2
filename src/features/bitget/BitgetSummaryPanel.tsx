import { useEffect, useState } from "react";
import { buildGrokPrompt, buildSummary, GROK_FILES, type CoinSnap } from "@/lib/runSummary";
import { labelOf, type SignalResult } from "./BitgetCardSignal";
import { computeFlags } from "./BitgetCatalystPanel";

const KEY = "bitget-summary-v1";
const MAX_NOTES = 10;
type RowLike = { name: string; symbol: string; bitgetSymbol: string; lastPrice: number | null; price24hPcnt: number | null; available: boolean };
type Note = { id: number; at: number; lean: string; text: string };
type Frame = { tf: string; bull: number; bear: number; mixed: number };

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

export default function BitgetSummaryPanel({ rows, signals, mood, whale, autoRun, onAutoDone }: {
  rows: RowLike[]; signals: Record<string, SignalResult>;
  mood: { label: string; frames: Frame[] };
  whale: { m15: number | null; h1: number | null } | null;
  autoRun?: boolean; onAutoDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const saved = read<Note[]>(KEY);
    if (Array.isArray(saved)) setNotes(saved);
  }, []);

  const make = () => {
    setError("");
    const book = new Map((read<{ rows?: { name: string; buyPct: number; fills: { buyPct: number } | null }[] }>("bitget-book-v1")?.rows ?? []).map((b) => [b.name, b]));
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
      whale, coins, leverage, mode: size?.mode === "cross" ? "cross" : "isolated",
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

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(`${what} copied.`);
    } catch {
      setCopied("Could not copy. Select the text and copy it.");
    }
  };
  const latest = notes[0];
  const dateText = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });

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
              <p className="whitespace-pre-wrap text-[13px] leading-snug">{latest.text}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void copy(latest.text, "Note")} className="rounded-md border border-slate-400 px-3 py-1 font-bold">Copy note</button>
                <button type="button" onClick={() => void copy(buildGrokPrompt(latest.text, dateText), "Prompt")} className="rounded-md border border-indigo-500 px-3 py-1 font-bold text-indigo-700">Copy prompt for Grok</button>
                {copied && <span className="font-bold text-indigo-700">{copied}</span>}
              </div>
              <details className="mt-1">
                <summary className="cursor-pointer text-slate-500">Files to attach when you paste the Grok prompt</summary>
                <ul className="mt-1 list-disc pl-5 text-[11px]">{GROK_FILES.map((f) => <li key={f}>{f}</li>)}</ul>
              </details>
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
                  <p className="mt-1 whitespace-pre-wrap">{n.text}</p>
                  <button type="button" onClick={() => save(notes.filter((x) => x.id !== n.id))} className="mt-1 font-bold text-rose-700 underline">Delete</button>
                </details>
              ))}
            </div>
          )}
          <p className="text-[11px] text-slate-500">The note is written by fixed rules from your own data (market label, BTC moves, 15m breadth, BTC whale flow, coin labels, order book and calculator levels). It is not a prediction, and the thresholds are my own picks. The last {MAX_NOTES} notes are kept in this browser.</p>
        </div>
      )}
    </section>
  );
}
