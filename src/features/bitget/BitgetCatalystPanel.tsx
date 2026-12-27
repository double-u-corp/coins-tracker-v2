import { useEffect, useMemo, useState } from "react";
import { buildCatalystPrompt, type PromptCoin } from "@/lib/catalystPrompt";
import type { SignalResult } from "./BitgetCardSignal";

const KEY = "bitget-catalyst-v1";
const MAX_SAVED = 20;
const MAX_REPLY = 50_000; // characters
// Thresholds for "abnormal" (my own choices, adjust here)
const MOVE_15M = 3; // % over the last hour (four 15m candles), up or down
const MOVE_1H = 5; // % over the last 4 hours (four 1H candles), up or down
const ATR_MULT = 2; // latest candle body vs the average range of that timeframe
const VOLUME_MULT = 3; // latest candle volume vs its 20-candle average

type RowLike = { name: string; symbol: string; bitgetSymbol: string; lastPrice: number | null; price24hPcnt: number | null; available: boolean };
type Flag = { name: string; pair: string; base: string; price: number | null; dir: "up" | "down" | "volume"; reasons: string[]; tfs: ("15m" | "1H")[]; confirmed: boolean };
type News = { id: string; title: string; url: string; type: string; ts: number };
type Watch = { date: string; label: string; text: string };
type Entry = { id: number; savedAt: number; coins: string[]; watch: Watch[]; text: string };

const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });
const sign = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
const baseOf = (bitgetSymbol: string) => bitgetSymbol.replace(/USDT$/, "");

type Frame = { open: number; close: number; atr: number; volumeRatio: number | null; chg4: number };
/** One timeframe: abnormal if the recent move, the latest candle, or the volume is unusual. */
function check(tf: string, a: Frame | null | undefined, moveLimit: number, span: string) {
  const reasons: string[] = [];
  let dir: "up" | "down" | null = null;
  if (a?.open == null || !(a.atr > 0)) return { reasons, dir };
  if (Math.abs(a.chg4) >= moveLimit) {
    reasons.push(`${tf}: last ${span} ${sign(a.chg4)}`);
    dir = a.chg4 > 0 ? "up" : "down";
  }
  const move = a.close - a.open;
  if (Math.abs(move) >= ATR_MULT * a.atr) {
    reasons.push(`${tf}: candle ${sign((move / a.open) * 100)} (${(Math.abs(move) / a.atr).toFixed(1)}x normal range)`);
    dir ??= move > 0 ? "up" : "down";
  }
  if (a.volumeRatio != null && a.volumeRatio >= VOLUME_MULT) reasons.push(`${tf}: volume ${a.volumeRatio.toFixed(1)}x average`);
  return { reasons, dir };
}

export function computeFlags(rows: RowLike[], signals: Record<string, SignalResult>): Flag[] {
  const out: Flag[] = [];
  for (const r of rows) {
    if (!r.available) continue;
    const t = signals[r.symbol]?.timeframes;
    const m15 = check("15m", t?.["15m"], MOVE_15M, "hour");
    const h1 = check("1H", t?.["1H"], MOVE_1H, "4 hours");
    if (!m15.reasons.length && !h1.reasons.length) continue;
    const tfs: Flag["tfs"] = [...(m15.reasons.length ? (["15m"] as const) : []), ...(h1.reasons.length ? (["1H"] as const) : [])];
    // Confirmed = both timeframes are abnormal and do not point in opposite directions
    const confirmed = tfs.length === 2 && (m15.dir == null || h1.dir == null || m15.dir === h1.dir);
    out.push({ name: r.name, pair: r.symbol, base: baseOf(r.bitgetSymbol), price: r.lastPrice, dir: m15.dir ?? h1.dir ?? "volume", reasons: [...m15.reasons, ...h1.reasons], tfs, confirmed });
  }
  return out.sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.reasons.length - a.reasons.length);
}

export function parseWatch(text: string): Watch[] {
  const seen = new Set<string>();
  const out: Watch[] = [];
  for (const m of text.matchAll(/^\s*[-*]\s*\*\*Watch date:\*\*\s*(\d{4}-\d{2}-\d{2})\s*·\s*([A-Za-z]+)\s*·\s*(.+?)\s*$/gm)) {
    const key = `${m[1]}|${m[2].toLowerCase()}|${m[3]}`;
    if (seen.has(key)) continue; // the reply repeats every line inside the final block
    seen.add(key);
    out.push({ date: m[1], label: m[2].toLowerCase(), text: m[3] });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export default function BitgetCatalystPanel({ rows, signals, autoRun, onAutoDone }: { rows: RowLike[]; signals: Record<string, SignalResult>; autoRun?: boolean; onAutoDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [news, setNews] = useState<{ items: News[]; failed: string[]; at: number } | null>(null);
  const [newsStatus, setNewsStatus] = useState("");
  const [copied, setCopied] = useState("");
  const [reply, setReply] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Entry[]>([]);

  useEffect(() => {
    try {
      const s: Entry[] | null = JSON.parse(localStorage.getItem(KEY) || "null");
      if (Array.isArray(s)) setSaved(s);
    } catch {
      /* ignore bad storage */
    }
  }, []);

  const flags = useMemo(() => computeFlags(rows, signals), [rows, signals]);
  const sel = picked ?? flags.filter((f) => f.confirmed).map((f) => f.pair); // only confirmed coins are ticked by default
  const chosen = rows.filter((r) => r.available && sel.includes(r.symbol));
  const toggle = (pair: string) => setPicked(sel.includes(pair) ? sel.filter((x) => x !== pair) : [...sel, pair]);
  const matchNews = (base: string) => {
    const b = base.replace(/[^A-Za-z0-9]/g, "");
    const re = new RegExp(`(^|[^A-Za-z0-9])${b}([^A-Za-z0-9]|$)`); // case-sensitive ticker in the title
    return (news?.items ?? []).filter((i) => re.test(i.title));
  };

  const prompt = useMemo(() => {
    const coins: PromptCoin[] = chosen.map((r) => {
      const f = flags.find((x) => x.pair === r.symbol);
      const base = baseOf(r.bitgetSymbol);
      const why = f ? `${f.dir === "up" ? "abnormal up" : f.dir === "down" ? "abnormal down" : "abnormal volume"} (${f.confirmed ? "15m + 1H confirmed" : `${f.tfs.join(" + ")} only`}) · ${f.reasons.join(" · ")}` : "added manually";
      const hits = matchNews(base).slice(0, 3).map((i) => `${i.title} (${new Date(i.ts).toISOString().slice(0, 10)})`);
      return { name: r.name, pair: r.symbol, line: `${base} (${r.symbol}) — ${why}${r.lastPrice != null ? ` · Bitget last price ~${px(r.lastPrice)} USDT` : ""}${hits.length ? ` · Bitget announcements (30d): ${hits.join(" | ")}` : ""}` };
    });
    return buildCatalystPrompt(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" }), coins);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen.map((r) => r.symbol).join(","), flags, news]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied("Copied. Paste it into your agent.");
    } catch {
      setCopied("Could not copy. Open Preview and copy the text.");
    }
  };

  const checkNews = async () => {
    setNewsStatus("Loading");
    try {
      const r = await fetch("/api/bitget-news");
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      setNews({ items: j.items, failed: j.failed, at: Date.now() });
    } catch (e) {
      setError(`Could not load Bitget announcements: ${(e as Error).message}`);
    }
    setNewsStatus("");
  };

  // Lets the "Run all" button start this panel and learn when it is done
  useEffect(() => {
    if (!autoRun) return;
    void checkNews().finally(() => onAutoDone?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  const persist = (next: Entry[]) => {
    setSaved(next);
    try {
      localStorage.removeItem(KEY);
      if (next.length) localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      setError("Could not save in this browser (storage full or blocked).");
    }
  };
  const saveReply = () => {
    setError("");
    const text = reply.trim();
    if (text.length < 20) return setError("Paste the agent's reply first.");
    if (text.length > MAX_REPLY) return setError(`The reply is too long (over ${MAX_REPLY.toLocaleString()} characters).`);
    const covered = text.match(/\*\*Coins covered:\*\*\s*(.+)/i)?.[1]?.split(",").map((x) => x.trim()).filter(Boolean);
    persist([{ id: Date.now(), savedAt: Date.now(), coins: covered?.length ? covered : chosen.map((r) => r.name), watch: parseWatch(text), text }, ...saved].slice(0, MAX_SAVED));
    setReply("");
  };

  const today = new Date().toLocaleDateString("en-CA");
  const soon = new Date(Date.now() + 7 * 864e5).toLocaleDateString("en-CA");
  const upcoming = [...new Map(saved.flatMap((e) => e.watch).filter((w) => w.date >= today).map((w) => [`${w.date}|${w.text}`, w])).values()].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8);
  const watchClass = (d: string) => (d < today ? "text-slate-400" : d <= soon ? "font-bold text-orange-700" : "");
  const addable = rows.filter((r) => r.available && !sel.includes(r.symbol));

  const confirmedN = flags.filter((f) => f.confirmed).length;
  return (
    <section className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900">Catalysts</h2>
            {flags.length > 0 ? (
              <span className="truncate text-[11px] text-slate-500">
                {confirmedN} confirmed · {flags.length} flagged
              </span>
            ) : (
              <span className="text-[11px] text-slate-400">abnormal moves & research prompt</span>
            )}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse catalysts" : "Expand catalysts"}
          onClick={() => setOpen(!open)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
        >
          <span className="text-sm leading-none" aria-hidden>{open ? "▲" : "▼"}</span>
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-3 border-t border-slate-100 px-3 pb-3 pt-2">
          <p className="text-[11px] text-slate-500">
            A timeframe is abnormal when the coin moved {MOVE_15M}% over the last hour (15m) or {MOVE_1H}% over the last 4 hours (1H), its latest candle is {ATR_MULT}x its normal range, or its volume is {VOLUME_MULT}x average. A coin is confirmed when both 15m and 1H are abnormal in the same direction; only confirmed coins are ticked by default, and the rest are listed below to tick yourself. Bitget only publishes its own exchange announcements, so lawsuits, leadership changes and project news need the prompt below, run in an agent that can browse the web.
          </p>

          <div className="flex flex-col gap-1">
            <p className="font-bold">Coins to research</p>
            {flags.length === 0 && <p className="text-slate-500">No coin is flagged right now. Fetch prices and signals first, or add a coin below.</p>}
            {chosen.map((r) => {
              const f = flags.find((x) => x.pair === r.symbol);
              const hits = news ? matchNews(baseOf(r.bitgetSymbol)) : null;
              return (
                <div key={r.symbol} className="rounded border border-slate-200 p-2">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked onChange={() => toggle(r.symbol)} className="mt-0.5" />
                    <span>
                      <b>{r.name}</b>{" "}
                      {f ? <span className={f.dir === "up" ? "font-bold text-emerald-700" : f.dir === "down" ? "font-bold text-rose-700" : "font-bold text-indigo-700"}>{f.dir === "up" ? "▲" : f.dir === "down" ? "▼" : "volume"} {f.reasons.join(" · ")}</span> : <span className="text-slate-500">added manually</span>}
                      {f && <span className={`ml-1 rounded px-1 font-bold ${f.confirmed ? "bg-emerald-100 text-emerald-900" : "bg-slate-100 text-slate-700"}`}>{f.confirmed ? "✓ 15m + 1H" : `${f.tfs.join(" + ")} only`}</span>}
                    </span>
                  </label>
                  {hits && (
                    <div className="ml-6 mt-1">
                      {hits.length === 0 ? <p className="text-slate-500">No Bitget announcement in the last 30 days.</p> : hits.slice(0, 4).map((i) => (
                        <p key={i.id}><a href={i.url} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">{i.title}</a> <span className="text-slate-500">{new Date(i.ts).toLocaleDateString()}</span></p>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {flags.filter((f) => !sel.includes(f.pair)).map((f) => (
              <label key={f.pair} className="flex items-center gap-2 text-slate-500"><input type="checkbox" checked={false} onChange={() => toggle(f.pair)} />{f.name} · {f.tfs.join(" + ")} only · {f.reasons.join(" · ")}</label>
            ))}
            <div className="flex items-center gap-2">
              <select aria-label="Add coin" value="" onChange={(e) => e.target.value && toggle(e.target.value)} className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1">
                <option value="">Add another coin…</option>
                {addable.map((r) => <option key={r.symbol} value={r.symbol}>{r.name}</option>)}
              </select>
              <button type="button" onClick={() => setPicked(null)} className="rounded-md border border-slate-400 px-3 py-1 font-bold">Reset</button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!!newsStatus} onClick={() => void checkNews()} className="rounded-md border border-slate-400 px-3 py-1 font-bold disabled:opacity-50">
              {newsStatus ? "Loading…" : news ? "↻ Check Bitget announcements" : "Check Bitget announcements"}
            </button>
            {news && <span>{news.items.length} announcements, 30 days{news.failed.length ? `, could not load: ${news.failed.join(", ")}` : ""}</span>}
          </div>

          <div className="flex flex-col gap-2">
            <p className="font-bold">1. Copy the prompt and paste it into your agent</p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={!chosen.length} onClick={() => void copy()} className="rounded-md border border-indigo-500 bg-indigo-600 px-3 py-1 font-bold text-white disabled:opacity-50">Copy prompt ({chosen.length} coins)</button>
              {copied && <span className="font-bold text-indigo-700">{copied}</span>}
            </div>
            <details>
              <summary className="cursor-pointer text-slate-500">Preview prompt</summary>
              <textarea readOnly value={prompt} rows={8} onFocus={(e) => e.currentTarget.select()} className="mt-1 w-full rounded border border-slate-300 p-1 font-mono text-[10px]" />
            </details>
          </div>

          <div className="flex flex-col gap-2">
            <p className="font-bold">2. Paste the agent's reply and save it</p>
            <textarea value={reply} onChange={(e) => setReply(e.target.value)} rows={5} placeholder="Paste the full reply here" className="w-full rounded border border-slate-300 p-1" />
            <div className="flex items-center gap-2">
              <button type="button" onClick={saveReply} className="rounded-md border border-slate-400 px-3 py-1 font-bold">Save reply</button>
              {error && <span role="alert" className="text-rose-700">{error}</span>}
            </div>
          </div>

          {saved.length > 0 && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <p className="font-bold">Saved replies ({saved.length}, newest first)</p>
                <button type="button" onClick={() => persist([])} className="font-bold text-rose-700 underline">Delete all</button>
              </div>
              {upcoming.length > 0 && (
                <div className="rounded border border-orange-200 bg-orange-50 p-2">
                  <p className="font-bold">Upcoming watch dates</p>
                  {upcoming.map((w) => <p key={`${w.date}${w.text}`} className={watchClass(w.date)}>{w.date} · {w.label} · {w.text}</p>)}
                </div>
              )}
              {saved.map((e) => (
                <div key={e.id} className="rounded-lg border border-slate-200 p-2">
                  <div className="flex items-start justify-between gap-2">
                    <p><b>{new Date(e.savedAt).toLocaleString()}</b> · {e.coins.join(", ")}</p>
                    <button type="button" onClick={() => persist(saved.filter((x) => x.id !== e.id))} className="shrink-0 font-bold text-rose-700 underline">Delete</button>
                  </div>
                  {e.watch.length === 0 ? <p className="text-slate-500">No watch dates found in this reply.</p> : e.watch.map((w) => <p key={`${w.date}${w.text}`} className={watchClass(w.date)}>{w.date} · {w.label} · {w.text}</p>)}
                  <details className="mt-1">
                    <summary className="cursor-pointer text-slate-500">Read full reply</summary>
                    <pre className="mt-1 whitespace-pre-wrap break-words text-[11px]">{e.text}</pre>
                  </details>
                </div>
              ))}
              <p className="text-[11px] text-slate-500">Replies are saved as written. I don't check them, so confirm the sources before relying on a date. Grey dates have passed and orange ones are within 7 days. Only the latest {MAX_SAVED} replies are kept.</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
