import { useEffect, useRef, useState } from "react";
import { buildSummary, type ActiveIdea, type CoinSnap, type Source, type Tracked } from "@/lib/runSummary";
import { BREAK_EVEN_FEE } from "@/lib/positionSize";
import { checkLevels, simulateIdea, type Sim } from "@/lib/trackIdea";
import { buildTrendSection, trendLine, type TrendShort } from "@/lib/trendAge";
import { labelOf, type SignalResult } from "./BitgetCardSignal";
import { computeFlags } from "./BitgetCatalystPanel";

const KEY = "bitget-summary-v1";
const MAX_NOTES = 10;
const MAX_AGE = 10 * 864e5; // the candle route covers at most 10 days, so older ideas can no longer be checked
const FRESH_MS = 15 * 60_000; // without a Run all in progress, data older than this is not trusted
type RowLike = { name: string; symbol: string; bitgetSymbol: string; lastPrice: number | null; price24hPcnt: number | null; available: boolean };
type Result = Sim & { checkedAt: number; partial: boolean; interval: string };
type Orig = { entry: number; sl: number; tp1: number; tp: number; be: number; at: number };
// edited: you replaced the suggested levels with your own. orig: the suggested levels, kept so you can go back.
// reversed: you flipped the suggested side and kept monitoring the opposite direction with rebuilt levels.
type TrackedIdea = Tracked & { result?: Result; edited?: boolean; orig?: Orig; reversed?: boolean; origSide?: "LONG" | "SHORT" };
type Note = { id: number; at: number; lean: string; text: string; ideas?: TrackedIdea[] };
type Frame = { tf: string; bull: number; bear: number; mixed: number };
const shortOf = (t: ReturnType<typeof trendLine>): TrendShort | null => (t ? { short: t.short, side: t.side, stage: t.stage } : null);
const STEP_MS: Record<string, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const isFinal = (r?: Result) => !!r && r.status !== "OPEN" && !r.running;
const groupOf = (t: TrackedIdea) => (t.kind === "hammer" ? `${t.group} (${t.confirmed ? "confirmed" : "watch"})` : t.group);

const toInput = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16); // value for a datetime-local box, in the browser's time zone
};

/** Flip side and rebuild SL / TP1 / TP at the same distances from entry (opposite direction). */
function reverseLevels(t: TrackedIdea): Partial<TrackedIdea> {
  const risk = Math.abs(t.entry - t.sl) || 1;
  const tp1d = Math.abs(t.tp1 - t.entry) || risk;
  const tpd = Math.abs(t.tp - t.entry) || 1.25 * risk;
  const side: "LONG" | "SHORT" = t.side === "LONG" ? "SHORT" : "LONG";
  const ng = side === "LONG" ? 1 : -1;
  const entry = t.entry;
  const sl = entry - ng * risk;
  const tp1 = entry + ng * tp1d;
  const tp = entry + ng * tpd;
  const be = entry * (1 + ng * BREAK_EVEN_FEE);
  const was = t.origSide ?? t.side;
  const baseGroup = t.group.replace(/^(reversed · was (LONG|SHORT) · )+/, "");
  return {
    side,
    entry,
    sl,
    tp1,
    tp,
    be,
    reversed: true,
    origSide: was,
    group: `reversed · was ${was} · ${baseGroup}`,
    result: undefined,
    edited: true,
    orig: t.orig ?? { entry: t.entry, sl: t.sl, tp1: t.tp1, tp: t.tp, be: t.be, at: t.at },
  };
}

/** One suggested trade, how it turned out, and a form to put in your real entry, SL, TP1, TP and time. */
function Outcome({ t, onChange, onDelete, runLabel }: { t: TrackedIdea; onChange: (patch: Partial<TrackedIdea>) => void; onDelete?: () => void; runLabel?: string }) {
  const r = t.result;
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState("");
  const [f, setF] = useState({ entry: "", sl: "", tp1: "", tp: "", at: "" });
  const tone = !r || r.status === "OPEN" ? "bg-slate-200 text-slate-800" : r.status === "WIN" ? "bg-emerald-600 text-white" : r.status === "LOSE" ? "bg-rose-600 text-white" : "bg-amber-400 text-slate-900";
  const label = !r ? "NOT CHECKED" : r.status === "BREAK EVEN" && r.running ? "BREAK EVEN · still monitoring" : r.status;
  const detail = !r ? "not checked yet"
    : r.status === "WIN" ? `TP reached at ${r.at ? clock(r.at) : "?"}. Finished.`
    : r.status === "LOSE" ? `SL reached at ${r.at ? clock(r.at) : "?"}. Finished.`
    : r.status === "BREAK EVEN" ? (r.running ? "TP1 reached, so the SL is now at break-even. Still monitoring: it ends as WIN if the TP is reached, or BREAK EVEN if price returns to the break-even stop" : `TP1 reached, then price returned to the break-even stop at ${r.at ? clock(r.at) : "?"}. Finished.`)
    : `no level reached yet, price now ${r.price == null ? "n/a" : px(r.price)}. Still monitoring.`;

  const open = () => {
    setF({ entry: String(t.entry), sl: String(t.sl), tp1: String(t.tp1), tp: String(t.tp), at: toInput(t.at) });
    setErr("");
    setEditing(true);
  };
  const save = () => {
    const lv = { side: t.side, entry: Number(f.entry), sl: Number(f.sl), tp1: Number(f.tp1), tp: Number(f.tp), be: 0 };
    const bad = checkLevels(lv);
    if (bad) return setErr(bad);
    const at = f.at ? new Date(f.at).getTime() : t.at;
    if (!(at > 0) || at > Date.now()) return setErr("The entry time cannot be in the future.");
    const g = t.side === "LONG" ? 1 : -1;
    onChange({ entry: lv.entry, sl: lv.sl, tp1: lv.tp1, tp: lv.tp, be: lv.entry * (1 + g * BREAK_EVEN_FEE), at, edited: true, orig: t.orig ?? { entry: t.entry, sl: t.sl, tp1: t.tp1, tp: t.tp, be: t.be, at: t.at }, result: undefined });
    setEditing(false);
  };
  const box = "w-full rounded border border-slate-300 px-1 py-0.5";
  const field = (name: "entry" | "sl" | "tp1" | "tp", text: string) => (
    <label className="flex flex-col">{text}<input type="number" inputMode="decimal" value={f[name]} onChange={(e) => setF({ ...f, [name]: e.target.value })} className={box} /></label>
  );

  return (
    <div className={`rounded border p-2 ${t.reversed ? "border-violet-400 bg-violet-50" : "border-slate-200"}`}>
      {runLabel && <p className="text-[10px] font-bold uppercase text-slate-500">Run {runLabel}</p>}
      <p>
        <b>{t.name}</b> {t.side}
        {t.reversed && t.origSide ? <span className="ml-1 rounded bg-violet-200 px-1.5 py-0.5 text-[10px] font-bold text-violet-900">reversed from {t.origSide}</span> : null}
        {" · "}{t.group}
        {t.confirmed == null ? "" : t.confirmed ? " · confirmed when noted" : " · not confirmed when noted"}
        <span className={`ml-1 rounded px-1.5 py-0.5 font-bold ${tone}`}>{label}</span>
      </p>
      <p className="tabular-nums text-slate-600">Entry {px(t.entry)} · SL {px(t.sl)} · TP1 {px(t.tp1)} · TP {px(t.tp)}{t.edited ? " · your own levels" : ""} · from {clock(t.at)}</p>
      {r && (
        <p>{detail} · {r.r >= 0 ? "+" : ""}{r.r.toFixed(1)}R
          {r.ambiguous ? " · one candle touched two levels, so the worse outcome was counted" : ""}
          {r.partial ? " · the first minutes after the entry are not covered by the data" : ""}
          <span className="text-slate-500"> (checked {clock(r.checkedAt)} with {r.interval} candles)</span>
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-3">
        {!editing && <button type="button" onClick={open} className="font-bold text-indigo-700 underline">Edit levels</button>}
        {!editing && (
          <button
            type="button"
            onClick={() => onChange(reverseLevels(t))}
            className="font-bold text-violet-700 underline"
            title={`Flip to ${t.side === "LONG" ? "SHORT" : "LONG"} and rebuild SL / TP1 / TP at the same distances`}
          >
            Reverse to {t.side === "LONG" ? "SHORT" : "LONG"}
          </button>
        )}
        {t.orig && !editing && (
          <button
            type="button"
            onClick={() => onChange({ ...t.orig!, side: t.origSide ?? t.side, edited: false, reversed: false, origSide: undefined, group: t.group.replace(/^(reversed · was (LONG|SHORT) · )+/, ""), orig: undefined, result: undefined })}
            className="font-bold text-slate-600 underline"
          >
            Back to suggested levels
          </button>
        )}
        {onDelete && (
          <button type="button" onClick={onDelete} className="font-bold text-rose-700 underline">
            Delete this idea
          </button>
        )}
      </div>
      {editing && (
        <div className="mt-2 grid gap-2 rounded border border-slate-300 bg-white p-2">
          <div className="grid grid-cols-2 gap-2">{field("entry", "Entry price")}{field("sl", "SL")}{field("tp1", "TP1")}{field("tp", "TP")}</div>
          <label className="flex flex-col">Entry time (your time)<input type="datetime-local" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} className={box} /></label>
          <p className="text-[10px] text-slate-500">Checking starts from this time. The break-even stop is set just beyond your entry to cover fees. Saving clears the old result, so press the check button again.</p>
          {err && <p role="alert" className="text-rose-700">{err}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={save} className="rounded-md bg-indigo-600 px-3 py-1 font-bold text-white">Save levels</button>
            <button type="button" onClick={() => setEditing(false)} className="rounded-md border border-slate-400 px-3 py-1 font-bold">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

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
  const [checking, setChecking] = useState("");
  const [copied, setCopied] = useState("");
  const notesRef = useRef<Note[]>([]);
  notesRef.current = notes;

  useEffect(() => {
    const saved = read<Note[]>(KEY);
    if (Array.isArray(saved)) setNotes(saved);
  }, []);

  /** Brings unfinished ideas up to date first, then writes the note. */
  const make = async () => {
    await checkResults();
    build();
  };

  const build = () => {
    setError("");
    // Ideas from earlier runs that are still open or still being monitored are not suggested again
    const activeMap = new Map<string, ActiveIdea>();
    for (const n of notesRef.current)
      for (const t of n.ideas ?? []) {
        if (isFinal(t.result) || Date.now() - t.at > MAX_AGE) continue;
        const key = `${t.name}|${t.side}`;
        if (activeMap.get(key) && activeMap.get(key)!.at >= t.at) continue;
        activeMap.set(key, { name: t.name, side: t.side, kind: t.kind, group: t.group, at: t.at, entry: t.entry, sl: t.sl, status: t.result ? (t.result.running ? "BREAK EVEN, still monitoring" : "OPEN") : "not checked yet" });
      }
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
        name: r.name, symbol: r.bitgetSymbol, price: r.lastPrice,
        labels: { m15: labelOf(sg?.m15), h1: labelOf(sg), h4: labelOf(sg?.h4) },
        rsi1h: sg?.timeframes?.["1H"]?.rsi ?? null, atr1h: sg?.timeframes?.["1H"]?.atr ?? null,
        candle: sg?.timeframes?.["1H"]?.high != null ? { open: sg.timeframes["1H"]!.open, high: sg.timeframes["1H"]!.high, low: sg.timeframes["1H"]!.low, close: sg.timeframes["1H"]!.close, ts: sg.timeframes["1H"]!.candleTs } : null,
        rise4h: sg?.timeframes?.["1H"]?.chg4 ?? null,
        trend1h: shortOf(trendLine("1H", sg?.timeframes?.["1H"])), trend4h: shortOf(trendLine("4H", sg?.timeframes?.["4H"])),
        candle4h: sg?.timeframes?.["4H"]?.high != null ? { open: sg.timeframes["4H"]!.open, high: sg.timeframes["4H"]!.high, low: sg.timeframes["4H"]!.low, close: sg.timeframes["4H"]!.close, ts: sg.timeframes["4H"]!.candleTs } : null,
        atr4h: sg?.timeframes?.["4H"]?.atr ?? null, rise4h4: sg?.timeframes?.["4H"]?.chg4 ?? null,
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
      whale: whaleFresh && whale ? { m15: whale.m15, h1: whale.h1 } : null, sources, priceAt: pricesAt ?? undefined, trendMd: buildTrendSection(rows, signals), active: [...activeMap.values()], staleLimit: since ? "this run" : "15 minutes", coins, leverage, mode: size?.mode === "cross" ? "cross" : "isolated",
    });
    const next = [{ id: Date.now(), at: Date.now(), lean: s.lean, text: s.text, ideas: s.tracked }, ...notesRef.current].slice(0, MAX_NOTES);
    save(next);
  };

  const save = (next: Note[]) => {
    notesRef.current = next; // so a step that runs right after this one already sees the new list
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
    void make().finally(() => onAutoDone?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  /** Fetch candles since each unfinished idea was noted, then see which level was reached first. */
  const checkResults = async () => {
    if (checking) return;
    setError("");
    setCopied("");
    const pending = notesRef.current.flatMap((n) => (n.ideas ?? []).filter((t) => !isFinal(t.result) && Date.now() - t.at <= MAX_AGE));
    if (!pending.length) return setCopied("Nothing to check: every idea already has a final result, or there are no ideas yet.");
    const from = new Map<string, number>();
    for (const t of pending) from.set(t.symbol, Math.min(from.get(t.symbol) ?? Infinity, t.at));
    const done = new Map<string, Result>();
    const failed: string[] = [];
    let n = 0;
    for (const [symbol, since0] of from) {
      setChecking(`Checking ${++n} of ${from.size}`);
      try {
        const r = await fetch(`/api/bitget-track?symbol=${symbol}&since=${since0}`);
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        const bars = (j.bars as number[][]).map(([ts, high, low, close]) => ({ ts, high, low, close }));
        for (const t of pending.filter((x) => x.symbol === symbol)) {
          const own = bars.filter((b) => b.ts >= t.at);
          done.set(t.id, { ...simulateIdea(t, own), checkedAt: Date.now(), partial: own.length === 0 || j.from > t.at + (STEP_MS[j.interval] ?? 0), interval: j.interval });
        }
      } catch (e) {
        failed.push(`${symbol.replace("USDT", "")}: ${(e as Error).message}`);
      }
      await sleep(250);
    }
    save(notesRef.current.map((nt) => ({ ...nt, ideas: nt.ideas?.map((t) => (done.has(t.id) ? { ...t, result: done.get(t.id) } : t)) })));
    setChecking("");
    if (failed.length) setError(`Could not check: ${failed.join("; ")}`);
  };

  // Win, break-even and lose counts for each kind of idea, so you can see which rules work
  const buildStats = (list: TrackedIdea[]) =>
    [...new Set(list.filter((t) => t.result).map(groupOf))].map((g) => {
      const items = list.filter((t) => t.result && groupOf(t) === g);
      const count = (f: (t: TrackedIdea) => boolean) => items.filter(f).length;
      const closed = items.filter((t) => isFinal(t.result) || t.result?.running);
      return {
        g, win: count((t) => t.result!.status === "WIN"), be: count((t) => t.result!.status === "BREAK EVEN"), lose: count((t) => t.result!.status === "LOSE"), open: count((t) => t.result!.status === "OPEN"),
        avgR: closed.length ? closed.reduce((a, t) => a + t.result!.r, 0) / closed.length : null,
      };
    });
  const allIdeas = notes.flatMap((n) => n.ideas ?? []);
  const statsAll = buildStats(allIdeas);
  const statsReversed = buildStats(allIdeas.filter((t) => t.reversed));
  const statLine = (x: ReturnType<typeof buildStats>[number]) => `${x.g}: ${x.win} win, ${x.be} break even, ${x.lose} lose, ${x.open} open${x.avgR == null ? "" : `, average ${x.avgR >= 0 ? "+" : ""}${x.avgR.toFixed(2)}R`}`;

  const updateIdea = (noteId: number, ideaId: string, patch: Partial<TrackedIdea>) =>
    save(notesRef.current.map((n) => (n.id === noteId ? { ...n, ideas: n.ideas?.map((t) => (t.id === ideaId ? { ...t, ...patch } : t)) } : n)));

  const removeIdea = (noteId: number, ideaId: string) =>
    save(notesRef.current.map((n) => (n.id === noteId ? { ...n, ideas: (n.ideas ?? []).filter((t) => t.id !== ideaId) } : n)).filter((n) => (n.ideas?.length ?? 0) > 0 || n.text));

  const copyResults = async () => {
    const rowsMd = allIdeas.map((t) => {
      const r = t.result;
      const out = !r ? "not checked" : r.status === "BREAK EVEN" && r.running ? "BREAK EVEN (still monitoring)" : r.status;
      return `| ${new Date(t.at).toLocaleString()} | ${t.name} | ${t.side} | ${groupOf(t)} | ${t.reversed ? "yes" : "no"} | ${t.edited ? "yes" : "no"} | ${px(t.entry)} | ${px(t.sl)} | ${px(t.tp1)} | ${px(t.tp)} | ${out} | ${r ? r.r.toFixed(1) : ""} | ${r?.ambiguous ? "two levels in one candle" : ""}${r?.partial ? " partial data" : ""} |`;
    });
    const md = [
      "## Bitget trade idea results",
      ...(statsReversed.length ? ["**Reversed ideas**", ...statsReversed.map((x) => `- ${statLine(x)}`)] : []),
      "**All ideas, as if entered at the noted price**",
      ...statsAll.map((x) => `- ${statLine(x)}`),
      "",
      "| Time | Coin | Side | Type | Reversed | My levels | Entry | SL | TP1 | TP | Result | R | Notes |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
      ...rowsMd,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(md);
      setCopied("Results copied. Paste them to improve the rules.");
    } catch {
      setCopied("Could not copy.");
    }
  };

  const latest = notes[0];
  const runTitle = (n: Note) => new Date(n.at).toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const [openRun, setOpenRun] = useState<number | null | undefined>(undefined); // undefined: the newest run is open
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const runOpen = (id: number) => (openRun === undefined ? id === latest?.id : openRun === id);
  const results = (n: Note) => (
    <div className="flex flex-col gap-1">
      <p className="font-bold">Monitoring</p>
      {n.ideas?.length
        ? n.ideas.map((t) => (
            <Outcome
              key={t.id}
              t={t}
              onChange={(patch) => updateIdea(n.id, t.id, patch)}
              onDelete={() => removeIdea(n.id, t.id)}
            />
          ))
        : <p className="text-slate-500">This run has no tracked ideas (it was made before tracking, every idea was already being monitored, or none was suggested).</p>}
    </div>
  );
  const tally = (list: TrackedIdea[]) => {
    const withResult = list.filter((t) => t.result);
    const c = (st: string) => withResult.filter((t) => t.result!.status === st).length;
    const done = withResult.filter((t) => isFinal(t.result) || t.result!.running);
    return { win: c("WIN"), be: c("BREAK EVEN"), lose: c("LOSE"), open: c("OPEN") + list.length - withResult.length, monitoring: withResult.filter((t) => t.result!.running).length, avgR: done.length ? done.reduce((a, t) => a + t.result!.r, 0) / done.length : null };
  };
  const tiles = (title: string, list: TrackedIdea[], tone: string) => {
    const x = tally(list);
    const tile = (n: string | number, text: string, cls: string) => <div className={`rounded-lg p-2 text-center ${cls}`}><div className="text-lg font-extrabold leading-none">{n}</div><div className="mt-1 text-[10px]">{text}</div></div>;
    return (
      <div key={title}>
        <p className={`mb-1 font-bold ${tone}`}>{title}</p>
        <div className="grid grid-cols-5 gap-1">
          {tile(x.win, "Win", "bg-emerald-100 text-emerald-900")}
          {tile(x.be, "Break even", "bg-amber-100 text-amber-900")}
          {tile(x.lose, "Lose", "bg-rose-100 text-rose-900")}
          {tile(x.open, "Open", "bg-slate-100 text-slate-800")}
          {tile(x.avgR == null ? "n/a" : `${x.avgR >= 0 ? "+" : ""}${x.avgR.toFixed(1)}`, "Average R", "bg-indigo-100 text-indigo-900")}
        </div>
        {x.monitoring > 0 && <p className="mt-1 text-[11px] text-amber-800">{x.monitoring} of the break-even ideas hit TP1 and are still being monitored.</p>}
      </div>
    );
  };
  const entries = notes.flatMap((n) => (n.ideas ?? []).map((t) => ({ n, t })));
  const badge = (n: number, text: string, cls: string) => (n > 0 ? <span className={`rounded px-1.5 py-0.5 font-bold ${cls}`}>{n} {text}</span> : null);

  return (
    <section className="rounded-xl border border-slate-300 bg-white p-3 text-xs text-slate-800">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-full rounded-md border border-indigo-500 bg-indigo-600 px-3 py-2 font-bold text-white sm:w-auto">
        {open ? "Hide" : "Show"} run summary note{latest ? ` (${latest.lean})` : ""}
      </button>
      {open && (
        <div className="mt-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!!checking} onClick={() => void make()} className="rounded-md border border-slate-400 px-3 py-1 font-bold disabled:opacity-60">{checking || "Update open ideas and make a note"}</button>
            <span className="text-slate-500">Made automatically at the end of Run all. It first updates the ideas that are still open.</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!!checking} onClick={() => void checkResults()} className="rounded-md border border-indigo-500 bg-indigo-600 px-3 py-1 font-bold text-white disabled:opacity-60">{checking || "↻ Fetch updated prices and check results"}</button>
            {allIdeas.length > 0 && <button type="button" onClick={() => void copyResults()} className="rounded-md border border-slate-400 px-3 py-1 font-bold">Copy results to paste</button>}
            {copied && <span className="font-bold text-indigo-700">{copied}</span>}
          </div>
          {error && <p role="alert" className="text-rose-700">{error}</p>}
          {!latest && <p className="text-slate-500">No note yet. Press Run all, or make one from whatever is loaded now.</p>}

          {allIdeas.length > 0 && (
            <div className="flex flex-col gap-3 rounded-xl border border-slate-300 bg-slate-50 p-2">
              <p className="text-sm font-bold">Trade tracking dashboard</p>
              {allIdeas.some((t) => t.reversed) && tiles("Reversed ideas (you flipped the suggested side)", allIdeas.filter((t) => t.reversed), "text-violet-700")}
              {tiles("All ideas, as if entered at the noted price", allIdeas, "text-slate-800")}
              <div className="flex flex-col gap-1">
                <p className="font-bold">By type (tap one to open its monitoring)</p>
                {statsAll.map((x) => {
                  const on = openGroup === x.g;
                  return (
                    <div key={x.g}>
                      <button type="button" aria-expanded={on} onClick={() => setOpenGroup(on ? null : x.g)} className={`flex w-full flex-wrap items-center justify-between gap-1 rounded border px-2 py-1 text-left ${on ? "border-indigo-500 bg-white" : "border-slate-200 bg-white"}`}>
                        <b>{x.g}</b>
                        <span className="flex flex-wrap items-center gap-1">{badge(x.win, "win", "bg-emerald-100 text-emerald-900")}{badge(x.be, "break even", "bg-amber-100 text-amber-900")}{badge(x.lose, "lose", "bg-rose-100 text-rose-900")}{badge(x.open, "open", "bg-slate-200 text-slate-800")}</span>
                      </button>
                      {on && (
                        <div className="mt-1 flex flex-col gap-1">
                          {entries.filter((e) => groupOf(e.t) === x.g).map(({ n, t }) => (
                            <Outcome
                              key={t.id}
                              t={t}
                              runLabel={runTitle(n)}
                              onChange={(patch) => updateIdea(n.id, t.id, patch)}
                              onDelete={() => removeIdea(n.id, t.id)}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                <p className="text-[11px] text-slate-500">Each press of the check button looks at every idea that is not finished. An idea only finishes when the TP is reached (WIN), the SL is reached (LOSE), or, after TP1, price returns to the break-even stop (BREAK EVEN). Until then it keeps being monitored. Ideas older than 10 days can no longer be checked. Use <b>Reverse</b> to monitor the opposite side with rebuilt entry / SL / TP1 / TP; use <b>Delete this idea</b> to drop one idea without deleting the whole run.</p>
              </div>
            </div>
          )}

          {notes.length > 0 && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <p className="font-bold">Runs ({notes.length}, newest first)</p>
                <button type="button" onClick={() => save([])} className="font-bold text-rose-700 underline">Delete all</button>
              </div>
              {notes.map((n) => {
                const x = tally(n.ideas ?? []);
                const on = runOpen(n.id);
                return (
                  <div key={n.id} className={`rounded-lg border ${on ? "border-indigo-500" : "border-slate-200"}`}>
                    <button type="button" aria-expanded={on} onClick={() => setOpenRun(on ? null : n.id)} className="flex w-full flex-wrap items-center justify-between gap-1 px-2 py-2 text-left">
                      <span><b className="text-[13px]">{runTitle(n)}</b> <span className="text-slate-500">· leaning {n.lean}</span></span>
                      <span className="flex flex-wrap items-center gap-1">
                        {n.ideas?.length ? <>{badge(x.win, "win", "bg-emerald-100 text-emerald-900")}{badge(x.be, "break even", "bg-amber-100 text-amber-900")}{badge(x.lose, "lose", "bg-rose-100 text-rose-900")}{badge(x.open, "open", "bg-slate-200 text-slate-800")}</> : <span className="text-slate-500">no new ideas</span>}
                        <span className="text-slate-500">{on ? "▲" : "▼"}</span>
                      </span>
                    </button>
                    {on && (
                      <div className="border-t border-slate-200 p-2">
                        {results(n)}
                        <details className="mt-2" open={n.id === latest?.id}>
                          <summary className="cursor-pointer font-bold">Read the note</summary>
                          <div className="mt-1"><Markdown text={n.text} /></div>
                        </details>
                        <button type="button" onClick={() => save(notes.filter((z) => z.id !== n.id))} className="mt-2 font-bold text-rose-700 underline">Delete this run</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] leading-snug text-amber-900">
            <p><b>How to read this page.</b> Signals are based on completed candles, not the live price. The 15m, 1H and 4H labels can change only when their own or a related candle closes. Filters and 2x counts follow the 1H label.</p>
            <p className="mt-1">Prices are live Bitget SPOT USDT last prices for your tracked coins. They are stored only in this browser (localStorage), not the database. Compare to the previous check for since-last-scan %, or use Bitget 24h %.</p>
          </div>
          <p className="text-[11px] text-slate-500">The note is written by fixed rules from your own data (market label, BTC moves, 15m breadth, BTC whale flow, coin labels, order book and calculator levels). It is not a prediction, and the thresholds are my own picks. Results assume you enter at the noted price and that the SL moves to break-even once TP1 is reached; they ignore fees and slippage and use the middle of each range. The last {MAX_NOTES} notes are kept in this browser.</p>
        </div>
      )}
    </section>
  );
}
