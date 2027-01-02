import { useEffect, useRef, useState } from "react";
import { buildSummary, type ActiveIdea, type CoinSnap, type Source, type Tracked } from "@/lib/runSummary";
import { BREAK_EVEN_FEE, BUDGET_USDT, planTrade } from "@/lib/positionSize";
import { checkLevels, simulateIdea, type Sim } from "@/lib/trackIdea";
import { buildTrendSection, trendLine, type TrendShort } from "@/lib/trendAge";
import { labelOf, type SignalResult } from "./BitgetCardSignal";
import { computeFlags } from "./BitgetCatalystPanel";
import { groupOf as peerGroupOf, type GroupBreadth } from "@/lib/coinGroups";

const KEY = "bitget-summary-v1";
const MAX_NOTES = 10;
const MAX_AGE = 10 * 864e5; // the candle route covers at most 10 days, so older ideas can no longer be checked
const FRESH_MS = 15 * 60_000; // without a Run all in progress, data older than this is not trusted
type RowLike = { name: string; symbol: string; bitgetSymbol: string; lastPrice: number | null; price24hPcnt: number | null; available: boolean };
type Result = Sim & { checkedAt: number; partial: boolean; interval: string };
type Orig = { entry: number; sl: number; tp1: number; tp: number; be: number; at: number };
// edited: you replaced the suggested levels with your own. orig: the suggested levels, kept so you can go back.
// reversed: you flipped the suggested side and kept monitoring the opposite direction with rebuilt levels.
// watchNote / confirmedAt: hammer confirm flow updated by Check results.
/** When key levels were hit (ms). Filled from Check results and edits. */
type IdeaEvents = {
  editedAt?: number;
  filledAt?: number;
  tp1At?: number;
  tpAt?: number;
  slAt?: number;
  beAt?: number;
};
type TrackedIdea = Tracked & {
  result?: Result;
  edited?: boolean;
  orig?: Orig;
  reversed?: boolean;
  origSide?: "LONG" | "SHORT";
  watchNote?: string;
  confirmedAt?: number;
  /** Limit entry already filled — no need to wait for fill (esp. after reverse/edit). */
  entryFilled?: boolean;
  events?: IdeaEvents;
};
type Note = { id: number; at: number; lean: string; text: string; ideas?: TrackedIdea[] };
type Frame = { tf: string; bull: number; bear: number; mixed: number };
const shortOf = (t: ReturnType<typeof trendLine>): TrendShort | null => (t ? { short: t.short, side: t.side, stage: t.stage } : null);
const STEP_MS: Record<string, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
/** Date + time for event labels (edit, TP1, TP, SL). */
const dt = (t: number) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const isFinal = (r?: Result) => !!r && r.status !== "OPEN" && !r.running;
const isWatch = (t: TrackedIdea) => t.kind === "hammer" && t.confirmed === false;
const isArmed = (t: TrackedIdea) => t.kind !== "hammer" || t.confirmed === true;
const ideaGroupOf = (t: TrackedIdea) => (t.kind === "hammer" ? `${t.group} (${t.confirmed ? "confirmed" : "watch"})` : t.group);

/** Live 1H structure for a coin — used to offer entry presets and rebuild SL / TP from S/R. */
type EntryCtx = {
  price: number | null;
  support: number | null;
  resistance: number | null;
  sma20: number | null;
  atr: number | null;
  candle: { high: number; low: number } | null;
  leverage: number;
  mode: "isolated" | "cross";
  book?: { bidsPct: number; fillsBuyPct: number | null } | null;
};

/** Clear reverse-or-close guidance when the live book leans against an open idea. */
function bookPressureAdvice(side: "LONG" | "SHORT", book: { bidsPct: number; fillsBuyPct: number | null } | null | undefined): null | {
  against: boolean;
  headline: string;
  detail: string;
  prefer: "close" | "reverse" | "wait";
} {
  if (!book) return null;
  const bookMine = side === "LONG" ? book.bidsPct : 100 - book.bidsPct;
  const fillMine = book.fillsBuyPct == null ? null : side === "LONG" ? book.fillsBuyPct : 100 - book.fillsBuyPct;
  const bookLine = `${book.bidsPct.toFixed(0)}% bids${book.fillsBuyPct != null ? `, recent trades ${book.fillsBuyPct.toFixed(0)}% buys` : ""}`;
  if (bookMine >= 50 && (fillMine == null || fillMine >= 50)) {
    return {
      against: false,
      headline: `Order book still supports this ${side}`,
      detail: `${bookLine}: book ${bookMine.toFixed(0)}% on your side${fillMine != null ? `, fills ${fillMine.toFixed(0)}% on your side` : ""}.`,
      prefer: "wait",
    };
  }
  if (bookMine < 50 && fillMine != null && fillMine < 50) {
    return {
      against: true,
      headline: `Book and trades lean against this ${side}`,
      detail: `${bookLine}. Both resting orders and recent fills go the other way.`,
      prefer: "close",
    };
  }
  if (bookMine < 50) {
    return {
      against: true,
      headline: `Order book leans against this ${side}`,
      detail: `${bookLine}. Resting liquidity is on the other side${fillMine != null && fillMine >= 55 ? ", though recent trades still support you" : ""}.`,
      prefer: fillMine != null && fillMine >= 55 ? "wait" : "reverse",
    };
  }
  // book ok but fills against
  return {
    against: true,
    headline: `Recent trades lean against this ${side}`,
    detail: `${bookLine}. Book is ok, but aggressive flow is the other way.`,
    prefer: "wait",
  };
}

type EntryPreset = { id: string; label: string; price: number };

function mid(lo: number, hi: number) {
  return (lo + hi) / 2;
}

/** Rebuild SL / TP1 / TP for a new entry using ATR plan, then anchor to 1H support / resistance when they sit on the correct side. */
function levelsForEntry(entry: number, side: "LONG" | "SHORT", ctx: EntryCtx | null | undefined): { entry: number; sl: number; tp1: number; tp: number; be: number; note: string } | { error: string } {
  const g = side === "LONG" ? 1 : -1;
  const plan = planTrade({
    budgetUsdt: BUDGET_USDT,
    leverage: ctx?.leverage ?? 20,
    entry,
    dir: side,
    atr: ctx?.atr,
    candle: ctx?.candle,
    mode: ctx?.mode ?? "isolated",
  });
  if (!plan.ok) return { error: plan.error };
  let sl = mid(plan.sl.lo, plan.sl.hi);
  let tp1 = mid(plan.tp1.lo, plan.tp1.hi);
  let tp = mid(plan.tp.lo, plan.tp.hi);
  const bits: string[] = ["ATR plan"];
  if (side === "LONG") {
    if (ctx?.support != null && ctx.support < entry && ctx.support > 0) {
      sl = ctx.support * (1 - 0.001);
      bits.push("SL just under 1H support");
    }
    if (ctx?.resistance != null && ctx.resistance > entry) {
      tp = ctx.resistance;
      tp1 = entry + 0.75 * (tp - entry);
      bits.push("TP at 1H resistance, TP1 75% of the way");
    }
  } else {
    if (ctx?.resistance != null && ctx.resistance > entry) {
      sl = ctx.resistance * (1 + 0.001);
      bits.push("SL just above 1H resistance");
    }
    if (ctx?.support != null && ctx.support < entry && ctx.support > 0) {
      tp = ctx.support;
      tp1 = entry - 0.75 * (entry - tp);
      bits.push("TP at 1H support, TP1 75% of the way");
    }
  }
  // Keep geometry valid
  if ((entry - sl) * g <= 0) return { error: `SL must be ${side === "LONG" ? "below" : "above"} entry.` };
  if ((tp - entry) * g <= 0) return { error: `TP must be ${side === "LONG" ? "above" : "below"} entry.` };
  if ((tp1 - entry) * g <= 0) tp1 = entry + g * Math.abs(entry - sl) * 0.75;
  if (Math.abs(tp1 - entry) >= Math.abs(tp - entry)) tp1 = entry + g * Math.abs(tp - entry) * 0.75;
  const be = entry * (1 + g * BREAK_EVEN_FEE);
  return { entry, sl, tp1, tp, be, note: bits.join(" · ") };
}

/**
 * Entry fill is independent of OPEN / WIN / LOSE.
 * OPEN = no SL / TP1 / TP hit yet (you may still be waiting for the limit entry).
 * Filled = after the idea's start/edit time, price traded through the entry.
 */
function entryFillStatus(
  side: "LONG" | "SHORT",
  entry: number,
  price: number | null | undefined,
  opts?: { since?: number; bars?: { ts: number; high: number; low: number; close: number }[] },
): { filled: boolean; filledAt?: number; text: string } {
  const since = opts?.since;
  const bars = opts?.bars;
  // Prefer path of bars after the edit/entry time — that is the real fill test
  if (bars && bars.length && since != null && since > 0) {
    const after = bars.filter((b) => b.ts >= since);
    for (const b of after) {
      if (side === "LONG" && b.low <= entry) {
        return { filled: true, filledAt: b.ts, text: `Entry filled: low touched ${px(entry)} at ${dt(b.ts)} (after your entry/edit time).` };
      }
      if (side === "SHORT" && b.high >= entry) {
        return { filled: true, filledAt: b.ts, text: `Entry filled: high touched ${px(entry)} at ${dt(b.ts)} (after your entry/edit time).` };
      }
    }
    const last = after[after.length - 1]?.close ?? price;
    if (side === "LONG") {
      return { filled: false, text: `Waiting for fill: since ${dt(since)}, price has not traded at or below entry ${px(entry)}${last != null ? ` (last ${px(last)})` : ""}.` };
    }
    return { filled: false, text: `Waiting for fill: since ${dt(since)}, price has not traded at or above entry ${px(entry)}${last != null ? ` (last ${px(last)})` : ""}.` };
  }
  if (price == null || !Number.isFinite(price)) {
    return { filled: false, text: "Waiting for fill — press Check results to test whether entry was touched after your entry/edit time." };
  }
  if (side === "LONG") {
    if (price <= entry) {
      return { filled: true, text: `Entry likely filled: last price ${px(price)} is at or below entry ${px(entry)} (confirm with Check results for exact time).` };
    }
    return { filled: false, text: `Waiting for fill: last price ${px(price)} is still above entry ${px(entry)}.` };
  }
  if (price >= entry) {
    return { filled: true, text: `Entry likely filled: last price ${px(price)} is at or above entry ${px(entry)} (confirm with Check results for exact time).` };
  }
  return { filled: false, text: `Waiting for fill: last price ${px(price)} is still below entry ${px(entry)}.` };
}

const toInput = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16); // value for a datetime-local box, in the browser's time zone
};

/** Flip side and rebuild SL / TP1 / TP at the same distances from entry (opposite direction). */
function reverseLevels(t: TrackedIdea, livePrice?: number | null): Partial<TrackedIdea> {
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
  const now = Date.now();
  const price = livePrice ?? t.result?.price ?? null;
  const fill = entryFillStatus(side, entry, price);
  // Reversed ideas already through the entry are auto-fulfilled — no further fill wait
  const autoFilled = fill.filled;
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
    entryFilled: autoFilled,
    events: {
      ...(t.events ?? {}),
      editedAt: now,
      filledAt: autoFilled ? now : undefined,
      tp1At: undefined,
      tpAt: undefined,
      slAt: undefined,
      beAt: undefined,
    },
    watchNote: autoFilled
      ? `Reversed to ${side}. Entry treated as already filled${price != null ? ` (price ${px(price)} vs entry ${px(entry)})` : ""}.`
      : `Reversed to ${side}. Waiting for entry fill at ${px(entry)}.`,
    orig: t.orig ?? { entry: t.entry, sl: t.sl, tp1: t.tp1, tp: t.tp, be: t.be, at: t.at },
  };
}

/** Merge level-hit timestamps from a check result into the idea's event log. */
function eventsFromResult(prev: IdeaEvents | undefined, r: Result): IdeaEvents {
  const e: IdeaEvents = { ...(prev ?? {}) };
  const when = r.at && r.at > 0 ? r.at : r.checkedAt;
  if (r.status === "WIN") {
    e.tpAt = when;
    if (!e.tp1At) e.tp1At = when; // TP implies TP1 was earlier or same path
  } else if (r.status === "LOSE") {
    e.slAt = when;
  } else if (r.status === "BREAK EVEN") {
    if (r.running) {
      e.tp1At = e.tp1At ?? when;
    } else {
      e.beAt = when;
      e.tp1At = e.tp1At ?? when;
    }
  }
  return e;
}

/**
 * Manually close a still-monitoring BREAK EVEN idea at the current price.
 * Keeps the idea on the board as a finished BREAK EVEN (does not delete).
 */
function closeBeAtMarket(t: TrackedIdea, livePrice: number | null | undefined): Partial<TrackedIdea> {
  const now = Date.now();
  const risk = Math.abs(t.entry - t.sl) || 1;
  const sideSign = t.side === "LONG" ? 1 : -1;
  const price = livePrice != null && Number.isFinite(livePrice) ? livePrice : t.result?.price ?? t.entry;
  const rMult = (sideSign * (price - t.entry)) / risk;
  // Floor at 0 for a voluntary BE close (TP1 already locked the worst case to ~0R after fees)
  const finalR = Math.max(0, rMult);
  const prev = t.result;
  // Spread previous Sim fields (e.g. tp1Hit) so the Result stays assignable to Sim
  const result: Result = {
    ...(prev as Result | undefined),
    status: "BREAK EVEN",
    running: false,
    r: finalR,
    price,
    at: now,
    ambiguous: false,
    tp1Hit: true,
    checkedAt: now,
    partial: prev?.partial ?? false,
    interval: prev?.interval ?? "manual",
  };
  return {
    result,
    events: {
      ...(t.events ?? {}),
      beAt: now,
      tp1At: t.events?.tp1At ?? prev?.at ?? now,
    },
    watchNote: `Closed while still on BREAK EVEN at ${px(price)} (${finalR >= 0 ? "+" : ""}${finalR.toFixed(1)}R).`,
  };
}

/** Near final TP while on BE: suggest trail only if flow still favors the trade. */
function trailNearTpAdvice(
  t: TrackedIdea,
  price: number | null | undefined,
  book: { bidsPct: number; fillsBuyPct: number | null } | null | undefined,
): null | {
  near: boolean;
  favor: boolean;
  headline: string;
  detail: string;
  nextSl: number;
  nextTp: number;
  nextBe: number;
} {
  if (price == null || !Number.isFinite(price)) return null;
  const g = t.side === "LONG" ? 1 : -1;
  const risk = Math.abs(t.entry - t.sl) || 1;
  const toTp = g * (t.tp - price); // >0 means still room toward TP
  if (toTp < 0) return null; // already through TP — check results should mark WIN
  const span = Math.abs(t.tp - t.entry) || risk;
  // "Near TP2" = within the last ~30% of the entry→TP span, or within 0.35R
  const near = toTp <= Math.max(0.35 * risk, 0.3 * span);
  if (!near) return null;

  const bookMine = book ? (t.side === "LONG" ? book.bidsPct : 100 - book.bidsPct) : null;
  const fillMine = book?.fillsBuyPct == null ? null : t.side === "LONG" ? book.fillsBuyPct : 100 - book.fillsBuyPct;
  // Favor = resting book and/or aggressive fills still on our side (useful when the broader market is bleeding)
  const favor =
    (bookMine != null && bookMine >= 52) ||
    (fillMine != null && fillMine >= 55) ||
    (bookMine != null && bookMine >= 48 && fillMine != null && fillMine >= 52);

  // Trail: lock ~half of open profit beyond BE; extend TP by another ~0.6R
  const openProfit = Math.max(0, g * (price - t.entry));
  const nextSl = t.entry + g * Math.max(Math.abs(t.be - t.entry), openProfit * 0.5);
  const nextTp = t.tp + g * 0.6 * risk;
  const nextBe = nextSl;

  if (favor) {
    return {
      near: true,
      favor: true,
      headline: "Near TP · flow still favors your side",
      detail: `Price ${px(price)} is close to TP ${px(t.tp)}. Book/fills still support this ${t.side} — optional: trail SL to lock more, push TP further to catch continuation (useful while the broader market is weak).`,
      nextSl,
      nextTp,
      nextBe,
    };
  }
  return {
    near: true,
    favor: false,
    headline: "Near TP · flow not clearly on your side",
    detail: `Price ${px(price)} is close to TP ${px(t.tp)}. Book/fills do not clearly favor this ${t.side} — do not trail yet; wait for the current TP (or close at BE if flow turns against you).`,
    nextSl,
    nextTp,
    nextBe,
  };
}

/** One suggested trade, how it turned out, and a form to put in your real entry, SL, TP1, TP and time. */
function Outcome({ t, onChange, onDelete, runLabel, ctx }: { t: TrackedIdea; onChange: (patch: Partial<TrackedIdea>) => void; onDelete?: () => void; runLabel?: string; ctx?: EntryCtx | null }) {
  const r = t.result;
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState("");
  const [planNote, setPlanNote] = useState("");
  const [presetId, setPresetId] = useState("custom");
  const [f, setF] = useState({ entry: "", sl: "", tp1: "", tp: "", at: "" });
  const watching = isWatch(t);
  const beLive = !!r && r.status === "BREAK EVEN" && !!r.running; // TP1 hit, SL moved to BE, still open
  const tone = watching ? "bg-violet-200 text-violet-900"
    : !r || r.status === "OPEN" ? "bg-slate-200 text-slate-800"
    : r.status === "WIN" ? "bg-emerald-600 text-white"
    : r.status === "LOSE" ? "bg-rose-600 text-white"
    : "bg-amber-400 text-slate-900";
  // OPEN = no SL/TP hit yet. Separate from entry fill.
  const label = watching ? "WATCH"
    : !r
      ? (t.entryFilled ? "FILLED · not checked" : t.confirmed ? "WAITING FILL · not checked" : "NOT CHECKED")
    : beLive ? "BREAK EVEN · still monitoring"
    : r.status === "OPEN"
      ? (t.entryFilled ? "OPEN · filled" : "OPEN · waiting fill")
    : r.status;
  // Live R from current price vs original risk (entry → original SL). After TP1, stored r is often 0 while still running.
  const risk = Math.abs(t.entry - t.sl) || 1;
  const sideSign = t.side === "LONG" ? 1 : -1;
  const liveR = r?.price != null && Number.isFinite(r.price)
    ? (sideSign * (r.price - t.entry)) / risk
    : r?.r ?? null;
  const showR = beLive || (r && r.status === "OPEN") ? liveR : r?.r ?? null;
  const displaySl = beLive ? t.be : t.sl;
  const bookAdvice = !watching && !isFinal(r) ? bookPressureAdvice(t.side, ctx?.book) : null;
  const trailAdvice = beLive ? trailNearTpAdvice(t, r?.price ?? ctx?.price, ctx?.book) : null;
  const closeBe = () => onChange(closeBeAtMarket(t, ctx?.price ?? r?.price));
  const applyTrail = () => {
    if (!trailAdvice) return;
    const now = Date.now();
    onChange({
      sl: trailAdvice.nextSl,
      be: trailAdvice.nextBe,
      tp: trailAdvice.nextTp,
      // keep tp1 as historical first target
      edited: true,
      orig: t.orig ?? { entry: t.entry, sl: t.sl, tp1: t.tp1, tp: t.tp, be: t.be, at: t.at },
      events: { ...(t.events ?? {}), editedAt: now },
      watchNote: `Trailed after TP1: SL ${px(trailAdvice.nextSl)}, TP ${px(trailAdvice.nextTp)}.`,
      result: r
        ? {
            ...r,
            // stay on BE monitoring with new levels; next Check results re-simulates from confirmedAt/at
            status: "BREAK EVEN",
            running: true,
          }
        : undefined,
    });
  };
  const ev = t.events;
  const detail = watching
    ? (t.watchNote || (t.trigger != null
      ? `Waiting for a later candle to close ${t.side === "LONG" ? "above" : "below"} ${px(t.trigger)}. Press Check results to update.`
      : "Waiting for confirm. Press Check results to update."))
    : !r ? (t.confirmedAt ? `Confirmed at ${dt(t.confirmedAt)}. Levels are live — press Check results to track SL / TP.` : "not checked yet")
    : r.status === "WIN" ? `TP reached at ${r.at ? dt(r.at) : ev?.tpAt ? dt(ev.tpAt) : "?"}. Finished.`
    : r.status === "LOSE" ? `SL reached at ${r.at ? dt(r.at) : ev?.slAt ? dt(ev.slAt) : "?"}. Finished.`
    : beLive
      ? `TP1 reached${ev?.tp1At ? ` at ${dt(ev.tp1At)}` : r.at ? ` at ${dt(r.at)}` : ""} — SL moved to break-even (${px(t.be)}). Price now ${r.price == null ? "n/a" : px(r.price)}. Ends as WIN if TP is hit, or BREAK EVEN if price returns to the BE stop.`
      : r.status === "BREAK EVEN"
        ? `TP1 reached, then price returned to the break-even stop at ${r.at ? dt(r.at) : ev?.beAt ? dt(ev.beAt) : "?"}. Finished.`
        : `no level reached yet, price now ${r.price == null ? "n/a" : px(r.price)}. Still monitoring.`;
  const eventBits: string[] = [];
  if (ev?.editedAt) eventBits.push(`edited ${dt(ev.editedAt)}`);
  if (t.entryFilled || ev?.filledAt) eventBits.push(`entry filled${ev?.filledAt ? ` ${dt(ev.filledAt)}` : ""}`);
  if (ev?.tp1At) eventBits.push(`TP1 ${dt(ev.tp1At)}`);
  if (ev?.tpAt) eventBits.push(`TP ${dt(ev.tpAt)}`);
  if (ev?.slAt) eventBits.push(`SL ${dt(ev.slAt)}`);
  if (ev?.beAt) eventBits.push(`BE stop ${dt(ev.beAt)}`);
  if (t.confirmedAt) eventBits.push(`pattern confirm ${dt(t.confirmedAt)}`);

  const open = () => {
    setF({ entry: String(t.entry), sl: String(t.sl), tp1: String(t.tp1), tp: String(t.tp), at: toInput(t.at) });
    setErr("");
    setPlanNote("");
    setPresetId("suggested");
    setEditing(true);
  };

  const presets: EntryPreset[] = (() => {
    const list: EntryPreset[] = [{ id: "suggested", label: `Suggested ${px(t.entry)}`, price: t.entry }];
    const add = (id: string, label: string, price: number | null | undefined) => {
      if (price == null || !(price > 0) || list.some((x) => Math.abs(x.price - price) / price < 1e-6)) return;
      list.push({ id, label: `${label} ${px(price)}`, price });
    };
    add("last", "Last price", ctx?.price ?? r?.price ?? null);
    add("support", "1H support", ctx?.support);
    add("resistance", "1H resistance", ctx?.resistance);
    add("sma20", "1H SMA20", ctx?.sma20);
    if (ctx?.support != null && ctx?.resistance != null && ctx.resistance > ctx.support) {
      add("mid", "Mid S/R", mid(ctx.support, ctx.resistance));
    }
    return list;
  })();

  const applyEntry = (price: number, id: string) => {
    setPresetId(id);
    const built = levelsForEntry(price, t.side, ctx);
    if ("error" in built) {
      setErr(built.error);
      setF((prev) => ({ ...prev, entry: String(price) }));
      setPlanNote("");
      return;
    }
    setErr("");
    setPlanNote(built.note);
    setF((prev) => ({
      ...prev,
      entry: String(built.entry),
      sl: String(Number(built.sl.toPrecision(8))),
      tp1: String(Number(built.tp1.toPrecision(8))),
      tp: String(Number(built.tp.toPrecision(8))),
    }));
  };

  const fillCheck = entryFillStatus(t.side, Number(f.entry) || t.entry, r?.price ?? ctx?.price ?? null);

  const save = () => {
    const lv = { side: t.side, entry: Number(f.entry), sl: Number(f.sl), tp1: Number(f.tp1), tp: Number(f.tp), be: 0 };
    const bad = checkLevels(lv);
    if (bad) return setErr(bad);
    const at = f.at ? new Date(f.at).getTime() : t.at;
    if (!(at > 0) || at > Date.now()) return setErr("The entry time cannot be in the future.");
    const g = t.side === "LONG" ? 1 : -1;
    const now = Date.now();
    // If the edited entry is already through (or this is a reverse already marked filled), stamp filled
    const filled = fillCheck.filled || !!t.entryFilled;
    onChange({
      entry: lv.entry,
      sl: lv.sl,
      tp1: lv.tp1,
      tp: lv.tp,
      be: lv.entry * (1 + g * BREAK_EVEN_FEE),
      at,
      edited: true,
      entryFilled: filled,
      events: {
        ...(t.events ?? {}),
        editedAt: now,
        filledAt: filled ? (t.events?.filledAt ?? now) : undefined,
        // Clear level hits after a level edit — re-check from the new entry time
        tp1At: undefined,
        tpAt: undefined,
        slAt: undefined,
        beAt: undefined,
      },
      orig: t.orig ?? { entry: t.entry, sl: t.sl, tp1: t.tp1, tp: t.tp, be: t.be, at: t.at },
      result: undefined,
      watchNote: fillCheck.filled ? `Entry preset saved — ${fillCheck.text}` : t.watchNote,
    });
    setEditing(false);
  };
  const box = "w-full rounded border border-slate-300 px-1 py-0.5";
  const field = (name: "entry" | "sl" | "tp1" | "tp", text: string) => (
    <label className="flex flex-col">
      {text}
      <input
        type="number"
        inputMode="decimal"
        value={f[name]}
        onChange={(e) => {
          setPresetId("custom");
          setF({ ...f, [name]: e.target.value });
        }}
        className={box}
      />
    </label>
  );

  return (
    <div className={`rounded border p-2 ${t.reversed ? "border-violet-400 bg-violet-50" : "border-slate-200"}`}>
      {runLabel && <p className="text-[10px] font-bold uppercase text-slate-500">Run {runLabel}</p>}
      <p>
        <b>{t.name}</b> {t.side}
        {t.reversed && t.origSide ? <span className="ml-1 rounded bg-violet-200 px-1.5 py-0.5 text-[10px] font-bold text-violet-900">reversed from {t.origSide}</span> : null}
        {" · "}{t.group}
        {t.kind === "hammer" && t.confirmed === true && t.confirmedAt ? ` · confirmed ${clock(t.confirmedAt)}` : ""}
        <span className={`ml-1 rounded px-1.5 py-0.5 font-bold ${tone}`}>{label}</span>
      </p>
      <p className="tabular-nums text-slate-600">
        {watching && t.trigger != null ? <>Confirm {px(t.trigger)} · </> : null}
        Entry {px(t.entry)}
        {" · "}SL {px(displaySl)}
        {beLive ? <span className="text-amber-800"> (moved to BE; was {px(t.sl)})</span> : null}
        {" · "}TP1 {px(t.tp1)} · TP {px(t.tp)}
        {t.edited ? " · your own levels" : ""} · from {clock(t.at)}
      </p>
      {(() => {
        const lev = t.leverage ?? 20;
        const margin = t.marginUsdt ?? BUDGET_USDT;
        const mode = t.mode ?? "isolated";
        const coins = t.coins ?? (t.entry > 0 ? (margin * lev) / t.entry : null);
        const notional = t.notionalUsdt ?? (coins != null ? coins * t.entry : margin * lev);
        if (coins == null) return null;
        const coinTxt = coins < 0.01 ? coins.toPrecision(3) : coins.toLocaleString(undefined, { maximumSignificantDigits: 4 });
        return (
          <p className="tabular-nums text-slate-700">
            <span className="font-bold">Size:</span> ~{coinTxt} coins · {margin} USDT margin · {lev}x {mode} · ~{notional.toFixed(0)} USDT notional
          </p>
        );
      })()}
      {r && (
        <p>
          {detail}
          {showR != null ? <> · {showR >= 0 ? "+" : ""}{showR.toFixed(1)}R{beLive || r.status === "OPEN" ? " live" : ""}</> : null}
          {r.ambiguous ? " · one candle touched two levels, so the worse outcome was counted" : ""}
          {r.partial ? " · the first minutes after the entry are not covered by the data" : ""}
          <span className="text-slate-500"> (checked {dt(r.checkedAt)} with {r.interval} candles)</span>
        </p>
      )}
      {eventBits.length > 0 && (
        <p className="text-[11px] text-slate-600">
          <span className="font-bold text-slate-700">Timeline: </span>
          {eventBits.join(" · ")}
        </p>
      )}
      {!watching && (
        <p className={`text-[11px] font-bold ${t.entryFilled ? "text-emerald-800" : "text-amber-800"}`}>
          {t.entryFilled
            ? `Entry filled${ev?.filledAt ? ` at ${dt(ev.filledAt)}` : ""} — order is considered filled; OPEN only means SL/TP not hit yet.`
            : `Entry not filled yet — waiting for price to touch ${px(t.entry)} after ${dt(t.events?.editedAt ?? t.confirmedAt ?? t.at)}. OPEN does not mean filled.`}
        </p>
      )}
      {bookAdvice?.against && (
        <div className="mt-2 rounded-md border-2 border-rose-400 bg-rose-50 p-2 text-[12px] text-rose-950">
          <p className="font-extrabold uppercase tracking-wide text-rose-800">Action needed · {bookAdvice.headline}</p>
          <p className="mt-0.5">{bookAdvice.detail}</p>
          <p className="mt-1 font-bold">
            {beLive && "You are on BREAK EVEN (TP1 already hit). Prefer close at market to lock ~0R rather than reverse unless you want the other side."}
            {!beLive && bookAdvice.prefer === "close" && "Suggestion: CLOSE this idea (book and flow both against you)."}
            {!beLive && bookAdvice.prefer === "reverse" && `Suggestion: REVERSE to ${t.side === "LONG" ? "SHORT" : "LONG"}, or close if you do not want the other side.`}
            {!beLive && bookAdvice.prefer === "wait" && "Suggestion: wait — mixed signals; do not add size."}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {!beLive && bookAdvice.prefer !== "close" && (
              <button
                type="button"
                onClick={() => onChange(reverseLevels(t, ctx?.price ?? r?.price))}
                className="rounded-md bg-violet-700 px-2.5 py-1 text-[11px] font-bold text-white"
              >
                Reverse to {t.side === "LONG" ? "SHORT" : "LONG"}
              </button>
            )}
            {beLive ? (
              <button type="button" onClick={closeBe} className="rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white">
                Close trade at BE (keep on board)
              </button>
            ) : onDelete ? (
              <button
                type="button"
                onClick={() => {
                  if (confirm(`Delete this idea (${t.name} ${t.side})? This cannot be undone.`)) onDelete();
                }}
                className="rounded-md bg-rose-700 px-2.5 py-1 text-[11px] font-bold text-white"
              >
                Close / delete idea
              </button>
            ) : null}
          </div>
        </div>
      )}
      {bookAdvice && !bookAdvice.against && (
        <p className="text-[11px] text-emerald-800">{bookAdvice.headline}: {bookAdvice.detail}</p>
      )}
      {trailAdvice && (
        <div className={`mt-2 rounded-md border-2 p-2 text-[12px] ${trailAdvice.favor ? "border-emerald-500 bg-emerald-50 text-emerald-950" : "border-amber-400 bg-amber-50 text-amber-950"}`}>
          <p className="font-extrabold uppercase tracking-wide">{trailAdvice.headline}</p>
          <p className="mt-0.5">{trailAdvice.detail}</p>
          {trailAdvice.favor ? (
            <>
              <p className="mt-1 font-bold tabular-nums">
                Suggested trail · SL {px(trailAdvice.nextSl)} · TP {px(trailAdvice.nextTp)}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={applyTrail} className="rounded-md bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white">
                  Apply trail (lock more / push TP)
                </button>
                <button type="button" onClick={closeBe} className="rounded-md border border-amber-700 px-2.5 py-1 text-[11px] font-bold text-amber-900">
                  Close at BE instead
                </button>
              </div>
            </>
          ) : (
            <p className="mt-1 font-bold">Hold for the current TP — do not move SL/TP while flow is unclear.</p>
          )}
        </div>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-3">
        {!editing && <button type="button" onClick={open} className="font-bold text-indigo-700 underline">Edit levels</button>}
        {!editing && !beLive && (
          <button
            type="button"
            onClick={() => onChange(reverseLevels(t, ctx?.price ?? r?.price))}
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
        {beLive && (
          <button type="button" onClick={closeBe} className="font-bold text-amber-800 underline">
            Close trade at BE
          </button>
        )}
        {onDelete && !beLive && (
          <button
            type="button"
            onClick={() => {
              if (confirm(`Delete this idea (${t.name} ${t.side})? This cannot be undone.`)) onDelete();
            }}
            className="font-bold text-rose-700 underline"
          >
            Delete this idea
          </button>
        )}
        {onDelete && beLive && (
          <button
            type="button"
            onClick={() => {
              if (confirm("Delete this idea entirely? Prefer “Close trade at BE” to keep the finished result on the board.")) onDelete();
            }}
            className="font-bold text-rose-700 underline"
          >
            Delete entirely
          </button>
        )}
      </div>
      {editing && (
        <div className="mt-2 grid gap-2 rounded border border-slate-300 bg-white p-2">
          <label className="flex flex-col font-bold">
            Entry preset
            <select
              value={presetId}
              onChange={(e) => {
                const id = e.target.value;
                if (id === "custom") { setPresetId("custom"); return; }
                const p = presets.find((x) => x.id === id);
                if (p) applyEntry(p.price, p.id);
              }}
              className={box}
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
              <option value="custom">Custom (type below)</option>
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col">
              Entry price
              <input
                type="number"
                inputMode="decimal"
                value={f.entry}
                onChange={(e) => {
                  setPresetId("custom");
                  const v = e.target.value;
                  setF({ ...f, entry: v });
                  const n = Number(v);
                  if (n > 0) {
                    const built = levelsForEntry(n, t.side, ctx);
                    if (!("error" in built)) {
                      setPlanNote(built.note);
                      setF({
                        entry: v,
                        sl: String(Number(built.sl.toPrecision(8))),
                        tp1: String(Number(built.tp1.toPrecision(8))),
                        tp: String(Number(built.tp.toPrecision(8))),
                        at: f.at,
                      });
                      setErr("");
                    }
                  }
                }}
                className={box}
              />
            </label>
            {field("sl", "SL")}
            {field("tp1", "TP1")}
            {field("tp", "TP")}
          </div>
          {planNote && <p className="text-[10px] text-indigo-800">Levels: {planNote}</p>}
          <p className={`text-[11px] font-bold ${fillCheck.filled ? "text-emerald-800" : "text-amber-800"}`}>{fillCheck.text}</p>
          {ctx && (
            <p className="text-[10px] text-slate-500">
              1H structure
              {ctx.support != null ? ` · support ${px(ctx.support)}` : ""}
              {ctx.resistance != null ? ` · resistance ${px(ctx.resistance)}` : ""}
              {ctx.sma20 != null ? ` · SMA20 ${px(ctx.sma20)}` : ""}
              {ctx.price != null ? ` · last ${px(ctx.price)}` : ""}
            </p>
          )}
          <label className="flex flex-col">Entry time (your time)<input type="datetime-local" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} className={box} /></label>
          <p className="text-[10px] text-slate-500">Picking a preset rebuilds SL / TP1 / TP from ATR and anchors to 1H support / resistance when possible. Checking starts from the entry time. Saving clears the old result — press Check results again.</p>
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
    const now = Date.now();
    for (const n of notesRef.current)
      for (const t of n.ideas ?? []) {
        const age = now - t.at;
        // Keep recent LOSE for 6h so the note does not re-offer the same loser
        if (t.result?.status === "LOSE" && age <= 6 * 36e5) {
          const key = `${t.name}|${t.side}`;
          if (!activeMap.get(key) || activeMap.get(key)!.at < t.at)
            activeMap.set(key, { name: t.name, side: t.side, kind: t.kind, group: t.group, at: t.at, entry: t.entry, sl: t.sl, status: "LOSE" });
          continue;
        }
        if (isFinal(t.result) || age > MAX_AGE) continue;
        const key = `${t.name}|${t.side}`;
        if (activeMap.get(key) && activeMap.get(key)!.at >= t.at) continue;
        const status = isWatch(t)
          ? "WATCH, waiting for confirm"
          : t.result
            ? (t.result.running ? "BREAK EVEN, still monitoring" : "OPEN")
            : t.confirmed
              ? "confirmed, not checked yet"
              : "not checked yet";
        activeMap.set(key, { name: t.name, side: t.side, kind: t.kind, group: t.group, at: t.at, entry: t.entry, sl: t.sl, status });
      }
    const cutoff = since ?? Date.now() - FRESH_MS; // data loaded before this is treated as old
    const savedBook = read<{ at?: number; rows?: { name: string; buyPct: number; at?: number; fills: { buyPct: number } | null }[] }>("bitget-book-v1");
    const bookAt = savedBook?.at ?? null;
    const bookFresh = bookAt != null && bookAt >= cutoff;
    // Each coin can also have been updated on its own, so check its own time too
    const book = new Map((savedBook?.rows ?? []).filter((b) => (b.at ?? bookAt ?? 0) >= cutoff).map((b) => [b.name, b]));
    const signalsAt = Math.max(0, ...Object.values(signals).map((x) => (x.updatedAt ? Date.parse(x.updatedAt) : 0))) || null;
    const whaleFresh = whale != null && whale.at >= cutoff - 150_000; // the server caches the whale reading for up to 2 minutes
    const savedSupport = read<{ at?: number; rows?: { name: string; support30: number; distPct: number; at: boolean; near: boolean }[] }>("bitget-support30-v1");
    const supportAt = savedSupport?.at ?? null;
    const supportFresh = supportAt != null && supportAt >= cutoff;
    const supportMap = new Map((savedSupport?.rows ?? []).map((x) => [x.name, x]));
    const savedSma = read<{ at?: number; rows?: { name: string; sma20: number; distPct: number; near: boolean; touching: boolean; smaUp: boolean }[] }>("bitget-sma20-v1");
    const smaAt = savedSma?.at ?? null;
    const smaFresh = smaAt != null && smaAt >= cutoff;
    const smaMap = new Map((savedSma?.rows ?? []).map((x) => [x.name, x]));
    const savedPeers = read<{ at?: number; groups?: GroupBreadth[] }>("bitget-peerflow-v1");
    const peerAt = savedPeers?.at ?? null;
    const peerFresh = peerAt != null && peerAt >= cutoff;
    const peerGroups = savedPeers?.groups ?? [];
    // Group flow ("whale-style") from buyers-vs-sellers panel: recent buy share per official group
    type FlowDays = Record<number, number[]>;
    type FlowSaved = { at?: number; coins?: Record<string, FlowDays> };
    const savedFlow = read<FlowSaved>("bitget-flow-v5");
    const flowAt = savedFlow?.at ?? null;
    const flowFresh = flowAt != null && flowAt >= cutoff - 60_000;
    const groupFlow: { group: import("@/lib/coinGroups").CoinGroup; buyPct15: number | null; buyPct1h: number | null; side: "bullish" | "bearish" | "mixed" }[] = [];
    if (savedFlow?.coins && rows.length) {
      const now = Date.now();
      const slotNow = Math.floor(((now - new Date(now).setHours(0, 0, 0, 0)) / 9e5)); // 15m index today — may be wrong across midnight; use last non-zero instead
      const sumRecent = (days: FlowDays, nSlots: number): { buy: number; sell: number } => {
        let buy = 0, sell = 0;
        const entries = Object.entries(days).map(([ts, arr]) => ({ ts: Number(ts), arr })).sort((a, b) => b.ts - a.ts);
        // Walk newest day first; each day has 96 slots of buy,sell pairs
        let left = nSlots;
        for (const { arr } of entries) {
          for (let b = 95; b >= 0 && left > 0; b--) {
            const bb = arr[2 * b] || 0, ss = arr[2 * b + 1] || 0;
            if (bb + ss <= 0) continue;
            buy += bb; sell += ss; left--;
          }
          if (left <= 0) break;
        }
        return { buy, sell };
      };
      const byG = new Map<string, { buy15: number; sell15: number; buy1h: number; sell1h: number; n: number }>();
      for (const r of rows) {
        if (!r.available) continue;
        const g = peerGroupOf(r.name, r.bitgetSymbol || r.symbol);
        const days = savedFlow.coins[r.name] || savedFlow.coins[r.symbol];
        if (!days) continue;
        const s15 = sumRecent(days, 1);
        const s1h = sumRecent(days, 4);
        const cur = byG.get(g) || { buy15: 0, sell15: 0, buy1h: 0, sell1h: 0, n: 0 };
        cur.buy15 += s15.buy; cur.sell15 += s15.sell;
        cur.buy1h += s1h.buy; cur.sell1h += s1h.sell;
        cur.n += 1;
        byG.set(g, cur);
      }
      for (const [g, v] of byG) {
        const pct = (b: number, s: number) => (b + s > 0 ? (b / (b + s)) * 100 : null);
        const buyPct15 = pct(v.buy15, v.sell15);
        const buyPct1h = pct(v.buy1h, v.sell1h);
        const use = buyPct1h ?? buyPct15;
        let side: "bullish" | "bearish" | "mixed" = "mixed";
        if (use != null) {
          if (use >= 55) side = "bullish";
          else if (use <= 45) side = "bearish";
        }
        groupFlow.push({ group: g as import("@/lib/coinGroups").CoinGroup, buyPct15, buyPct1h, side });
      }
    }
    const sources: Source[] = [
      { name: "Prices", at: pricesAt, fresh: pricesAt != null && pricesAt >= cutoff, used: true },
      { name: "Signals", at: signalsAt, fresh: signalsAt != null && signalsAt >= cutoff, used: true },
      { name: "Order books and recent trades", at: bookAt, fresh: bookFresh, used: bookFresh || book.size > 0 },
      { name: "BTC whale flow", at: whale?.at ?? null, fresh: whaleFresh, used: whaleFresh },
      { name: "30-day support", at: supportAt, fresh: supportFresh, used: supportFresh || supportMap.size > 0 },
      { name: "SMA20 touch", at: smaAt, fresh: smaFresh, used: smaFresh || smaMap.size > 0 },
      { name: "Peer flow", at: peerAt, fresh: peerFresh, used: peerFresh || peerGroups.length > 0 },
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
        support30: (() => {
          const s = supportMap.get(r.name);
          if (!s) return null;
          return { low: s.support30, distPct: s.distPct, near: !!s.near, at: !!s.at };
        })(),
        sma20touch: (() => {
          const s = smaMap.get(r.name);
          if (!s) return null;
          return { sma20: s.sma20, distPct: s.distPct, near: !!s.near, touching: !!s.touching, smaUp: !!s.smaUp };
        })(),
        peerGroup: peerGroupOf(r.name, r.bitgetSymbol || r.symbol),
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
      whale: whaleFresh && whale ? { m15: whale.m15, h1: whale.h1 } : null, sources, priceAt: pricesAt ?? undefined, trendMd: buildTrendSection(rows, signals), active: [...activeMap.values()], staleLimit: since ? "this run" : "15 minutes", coins, leverage, mode: size?.mode === "cross" ? "cross" : "isolated", peerGroups, groupFlow,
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

  /**
   * Fetch candles for unfinished ideas.
   * - Hammer still on WATCH: look for a completed TF bar that closed past the confirm trigger → arm it.
   * - Armed ideas (lean, or confirmed hammer): simulate SL / TP1 / TP from the entry time.
   */
  const checkResults = async () => {
    if (checking) return;
    setError("");
    setCopied("");
    const pending = notesRef.current.flatMap((n) => (n.ideas ?? []).filter((t) => !isFinal(t.result) && Date.now() - t.at <= MAX_AGE));
    if (!pending.length) return setCopied("Nothing to check: every idea already has a final result, or there are no ideas yet.");
    const from = new Map<string, number>();
    for (const t of pending) {
      // For watch hammers, load from the pattern candle so we can see later closes
      const since = isWatch(t) && t.patternTs != null ? t.patternTs : t.at;
      from.set(t.symbol, Math.min(from.get(t.symbol) ?? Infinity, since));
    }
    const done = new Map<string, Result>();
    const patches = new Map<string, Partial<TrackedIdea>>();
    const fills = new Map<string, { filled: boolean; filledAt?: number; text: string }>();
    const failed: string[] = [];
    let n = 0;
    let newlyConfirmed = 0;
    let stillWatching = 0;
    for (const [symbol, since0] of from) {
      setChecking(`Checking ${++n} of ${from.size}`);
      try {
        const r = await fetch(`/api/bitget-track?symbol=${symbol}&since=${since0}`);
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        const bars = (j.bars as number[][]).map(([ts, high, low, close]) => ({ ts, high, low, close }));
        for (const t of pending.filter((x) => x.symbol === symbol)) {
          // --- Hammer confirm step ---
          if (isWatch(t) && t.trigger != null && t.tfMs != null && t.patternTs != null) {
            const patternClose = t.patternTs + t.tfMs;
            // Completed bars of this TF: open time aligned to tfMs, fully closed, after the pattern
            const closed = bars.filter((b) => b.ts >= patternClose && b.ts + t.tfMs! <= Date.now() + 60_000);
            // Prefer true TF opens when interval is fine-grained: take last bar whose open is on a TF boundary if possible
            const tfBars = closed.filter((b) => b.ts % t.tfMs! === 0);
            const candidates = tfBars.length ? tfBars : closed;
            let confirmBar: (typeof bars)[0] | null = null;
            for (const b of candidates) {
              const ok = t.side === "LONG" ? b.close > t.trigger! : b.close < t.trigger!;
              if (ok) { confirmBar = b; break; }
            }
            // Also accept: current price already through trigger and at least one full TF has passed since pattern
            if (!confirmBar && candidates.length === 0 && bars.length) {
              const last = bars[bars.length - 1];
              const through = t.side === "LONG" ? last.close > t.trigger! : last.close < t.trigger!;
              if (through && Date.now() >= patternClose + t.tfMs!) {
                // Not a clean close — keep watching, note price is through
                patches.set(t.id, {
                  watchNote: `Price is through ${px(t.trigger!)}, but no full ${t.tfMs === 36e5 ? "1H" : "4H"} close past the level yet. Still WATCH.`,
                });
                stillWatching++;
                continue;
              }
            }
            if (!confirmBar) {
              const last = bars[bars.length - 1];
              patches.set(t.id, {
                watchNote: last
                  ? `Still WATCH. Last price ${px(last.close)}; need a close ${t.side === "LONG" ? "above" : "below"} ${px(t.trigger!)}.`
                  : `Still WATCH. Need a close ${t.side === "LONG" ? "above" : "below"} ${px(t.trigger!)}.`,
              });
              stillWatching++;
              continue;
            }
            // Confirmed: arm the idea from the confirm bar close time
            const confirmedAt = confirmBar.ts + t.tfMs!;
            const g = t.side === "LONG" ? 1 : -1;
            patches.set(t.id, {
              confirmed: true,
              confirmedAt,
              at: confirmedAt,
              entry: confirmBar.close,
              be: confirmBar.close * (1 + g * BREAK_EVEN_FEE),
              watchNote: `Confirmed on close ${px(confirmBar.close)} at ${clock(confirmedAt)}. Levels live — next Check results tracks SL / TP.`,
              result: undefined,
            });
            newlyConfirmed++;
            continue;
          }

          // --- Armed ideas: normal SL / TP simulation ---
          // Level is side/entry/sl/tp1/tp/be only — start time is applied by filtering bars, not passed to simulateIdea
          if (!isArmed(t)) continue;
          const start = t.confirmedAt ?? t.at;
          const own = bars.filter((b) => b.ts >= start);
          done.set(t.id, {
            ...simulateIdea(t, own),
            checkedAt: Date.now(),
            partial: own.length === 0 || j.from > start + (STEP_MS[j.interval] ?? 0),
            interval: j.interval,
          });
          // Fill test uses edit time when present so a re-edited entry is judged only after that moment
          const fillSince = t.events?.editedAt ?? t.confirmedAt ?? t.at;
          const fill = entryFillStatus(t.side, t.entry, own.length ? own[own.length - 1].close : null, { since: fillSince, bars: own });
          fills.set(t.id, fill);
        }
      } catch (e) {
        failed.push(`${symbol.replace("USDT", "")}: ${(e as Error).message}`);
      }
      await sleep(250);
    }
    save(notesRef.current.map((nt) => ({
      ...nt,
      ideas: nt.ideas?.map((t) => {
        const patch = patches.get(t.id);
        const res = done.get(t.id);
        const fill = fills.get(t.id);
        if (!patch && !res && !fill) return t;
        const next: TrackedIdea = { ...t, ...patch };
        if (res) {
          next.result = res;
          next.events = eventsFromResult(next.events, res);
        }
        // Entry fill from bars after edit/entry time (not the same as OPEN)
        if (fill) {
          if (fill.filled) {
            next.entryFilled = true;
            next.events = {
              ...(next.events ?? {}),
              filledAt: next.events?.filledAt ?? fill.filledAt ?? res?.checkedAt,
            };
            if (!next.watchNote || next.watchNote.startsWith("Waiting for fill") || next.watchNote.startsWith("Entry")) {
              next.watchNote = fill.text;
            }
          } else if (!next.entryFilled) {
            next.watchNote = fill.text;
          }
        }
        return next;
      }),
    })));
    setChecking("");
    const bits: string[] = [];
    if (newlyConfirmed) bits.push(`${newlyConfirmed} pattern(s) confirmed — ready to enter`);
    if (stillWatching) bits.push(`${stillWatching} still on WATCH`);
    if (done.size) bits.push(`${done.size} level check(s) updated`);
    if (bits.length) setCopied(bits.join(" · "));
    if (failed.length) setError(`Could not check: ${failed.join("; ")}`);
  };

  // Win, break-even and lose counts for each kind of idea, so you can see which rules work
  const buildStats = (list: TrackedIdea[]) =>
    [...new Set(list.filter((t) => t.result).map(ideaGroupOf))].map((g) => {
      const items = list.filter((t) => t.result && ideaGroupOf(t) === g);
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
      return `| ${new Date(t.at).toLocaleString()} | ${t.name} | ${t.side} | ${ideaGroupOf(t)} | ${t.reversed ? "yes" : "no"} | ${t.edited ? "yes" : "no"} | ${px(t.entry)} | ${px(t.sl)} | ${px(t.tp1)} | ${px(t.tp)} | ${out} | ${r ? r.r.toFixed(1) : ""} | ${r?.ambiguous ? "two levels in one candle" : ""}${r?.partial ? " partial data" : ""} |`;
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
  const earlier = notes.slice(1);
  const runTitle = (n: Note) => new Date(n.at).toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  // null = nothing expanded; otherwise the id of the expanded run (latest starts expanded once)
  const [openRun, setOpenRun] = useState<number | null>(null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [dashOpen, setDashOpen] = useState(false);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const sectionRef = useRef<HTMLElement | null>(null);
  const scrollLock = useRef<number | null>(null);

  // Keep latest expanded when a new note arrives; do not force-open older runs
  useEffect(() => {
    if (latest && openRun === null) setOpenRun(latest.id);
  }, [latest?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Prevent page jump when expanding/collapsing a run (layout shift used to scroll to coin cards)
  useEffect(() => {
    if (scrollLock.current == null) return;
    const y = scrollLock.current;
    scrollLock.current = null;
    requestAnimationFrame(() => {
      window.scrollTo({ top: y, behavior: "instant" as ScrollBehavior });
    });
  }, [openRun, openGroup, dashOpen, earlierOpen, open]);

  const toggleRun = (id: number) => {
    scrollLock.current = window.scrollY;
    setOpenRun((cur) => (cur === id ? null : id));
  };

  // 1H structure per coin name for entry presets / SL-TP rebuild in Edit levels
  const sizeSaved = read<{ lev?: string; custom?: string; mode?: string }>("bitget-size-v1");
  const levDefault = sizeSaved?.lev === "custom" ? Number(sizeSaved.custom) || 20 : Number(sizeSaved?.lev) || 20;
  const modeDefault: "isolated" | "cross" = sizeSaved?.mode === "cross" ? "cross" : "isolated";
  const bookSaved = read<{ at?: number; rows?: { name: string; buyPct: number; fills: { buyPct: number } | null }[] }>("bitget-book-v1");
  const bookByName = new Map((bookSaved?.rows ?? []).map((b) => [b.name, b]));
  const entryCtxByName = new Map<string, EntryCtx>();
  for (const row of rows) {
    const h1 = signals[row.symbol]?.timeframes?.["1H"];
    const b = bookByName.get(row.name);
    entryCtxByName.set(row.name, {
      price: row.lastPrice,
      support: h1?.support ?? null,
      resistance: h1?.resistance ?? null,
      sma20: h1?.sma20 ?? null,
      atr: h1?.atr ?? null,
      candle: h1?.high != null && h1?.low != null ? { high: h1.high, low: h1.low } : null,
      leverage: levDefault,
      mode: modeDefault,
      book: b ? { bidsPct: b.buyPct, fillsBuyPct: b.fills?.buyPct ?? null } : null,
    });
  }

  const results = (n: Note) => (
    <div className="flex flex-col gap-1.5">
      <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Ideas in this run</p>
      {n.ideas?.length
        ? n.ideas.map((t) => (
            <Outcome
              key={t.id}
              t={t}
              ctx={entryCtxByName.get(t.name)}
              onChange={(patch) => updateIdea(n.id, t.id, patch)}
              onDelete={() => removeIdea(n.id, t.id)}
            />
          ))
        : <p className="text-slate-500">No tracked ideas in this run.</p>}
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
    const tile = (n: string | number, text: string, cls: string) => <div className={`rounded-md p-1.5 text-center ${cls}`}><div className="text-base font-extrabold leading-none">{n}</div><div className="mt-0.5 text-[10px]">{text}</div></div>;
    return (
      <div key={title}>
        <p className={`mb-1 text-[11px] font-bold ${tone}`}>{title}</p>
        <div className="grid grid-cols-5 gap-1">
          {tile(x.win, "Win", "bg-emerald-100 text-emerald-900")}
          {tile(x.be, "Break even", "bg-amber-100 text-amber-900")}
          {tile(x.lose, "Lose", "bg-rose-100 text-rose-900")}
          {tile(x.open, "Open", "bg-slate-100 text-slate-800")}
          {tile(x.avgR == null ? "n/a" : `${x.avgR >= 0 ? "+" : ""}${x.avgR.toFixed(1)}`, "Avg R", "bg-indigo-100 text-indigo-900")}
        </div>
        {x.monitoring > 0 && <p className="mt-1 text-[11px] text-amber-800">{x.monitoring} break-even idea(s) still monitoring after TP1.</p>}
      </div>
    );
  };
  const entries = notes.flatMap((n) => (n.ideas ?? []).map((t) => ({ n, t })));
  const badge = (n: number, text: string, cls: string) => (n > 0 ? <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${cls}`}>{n} {text}</span> : null);
  const leanTone = (lean: string) =>
    lean === "bullish" ? "bg-emerald-100 text-emerald-800"
      : lean === "bearish" ? "bg-rose-100 text-rose-800"
      : "bg-slate-100 text-slate-700";

  const renderRunBody = (n: Note) => (
    <div className="border-t border-slate-200 p-2">
      {results(n)}
      <details className="mt-2 rounded border border-slate-200 bg-white">
        <summary className="cursor-pointer select-none px-2 py-1.5 text-[11px] font-bold text-slate-700">Read the note</summary>
        <div className="border-t border-slate-100 px-2 py-1"><Markdown text={n.text} /></div>
      </details>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => {
            if (!confirm("Delete this entire run and all of its ideas? This cannot be undone.")) return;
            scrollLock.current = window.scrollY;
            save(notes.filter((z) => z.id !== n.id));
          }}
          className="mt-1 text-[11px] font-bold text-rose-700 underline"
        >
          Delete this run
        </button>
      </div>
    </div>
  );

  return (
    <section ref={sectionRef} className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
      {/* Compact header: title + lean + chevron */}
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900">Run summary</h2>
            {latest ? (
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${leanTone(latest.lean)}`}>
                {latest.lean}
              </span>
            ) : (
              <span className="text-[11px] text-slate-400">no note yet</span>
            )}
            {latest && (
              <span className="truncate text-[11px] text-slate-500">{runTitle(latest)}</span>
            )}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse run summary" : "Expand run summary"}
          onClick={() => { scrollLock.current = window.scrollY; setOpen(!open); }}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
        >
          <span className="text-sm leading-none" aria-hidden>{open ? "▲" : "▼"}</span>
        </button>
      </div>

      {open && (
        <div className="border-t border-slate-100 px-3 pb-3 pt-2">
          {/* Actions */}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <button type="button" disabled={!!checking} onClick={() => void make()} className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold hover:bg-slate-50 disabled:opacity-60">
              {checking || "Update + new note"}
            </button>
            <button type="button" disabled={!!checking} onClick={() => void checkResults()} className="rounded-md border border-indigo-500 bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-700 disabled:opacity-60">
              {checking || "Check results"}
            </button>
            {allIdeas.length > 0 && (
              <button type="button" onClick={() => void copyResults()} className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold hover:bg-slate-50">
                Copy results
              </button>
            )}
            {copied && <span className="text-[11px] font-bold text-indigo-700">{copied}</span>}
          </div>
          {error && <p role="alert" className="mb-2 text-rose-700">{error}</p>}
          {!latest && <p className="mb-2 text-slate-500">No note yet. Press Run all, or make one from whatever is loaded now.</p>}

          {/* Latest run — always first and visually distinct */}
          {latest && (
            <div className={`mb-3 overflow-hidden rounded-lg border-2 ${openRun === latest.id ? "border-indigo-400" : "border-indigo-200"} bg-indigo-50/40`}>
              <button
                type="button"
                aria-expanded={openRun === latest.id}
                onClick={() => toggleRun(latest.id)}
                className="flex w-full items-center gap-2 px-2.5 py-2 text-left"
              >
                <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">Latest</span>
                <span className="min-w-0 flex-1">
                  <span className="font-bold text-slate-900">{runTitle(latest)}</span>
                  <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-bold ${leanTone(latest.lean)}`}>{latest.lean}</span>
                </span>
                <span className="flex flex-wrap items-center gap-1">
                  {(() => {
                    const x = tally(latest.ideas ?? []);
                    return latest.ideas?.length
                      ? <>{badge(x.win, "win", "bg-emerald-100 text-emerald-900")}{badge(x.be, "be", "bg-amber-100 text-amber-900")}{badge(x.lose, "lose", "bg-rose-100 text-rose-900")}{badge(x.open, "open", "bg-slate-200 text-slate-800")}</>
                      : <span className="text-[11px] text-slate-500">no ideas</span>;
                  })()}
                </span>
                <span className="ml-1 text-slate-500" aria-hidden>{openRun === latest.id ? "▲" : "▼"}</span>
              </button>
              {openRun === latest.id && renderRunBody(latest)}
            </div>
          )}

          {/* Earlier runs — collapsed by default */}
          {earlier.length > 0 && (
            <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50/80">
              <button
                type="button"
                aria-expanded={earlierOpen}
                onClick={() => { scrollLock.current = window.scrollY; setEarlierOpen(!earlierOpen); }}
                className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left"
              >
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                  Earlier runs <span className="font-normal normal-case text-slate-400">({earlier.length})</span>
                </span>
                <span className="text-slate-400" aria-hidden>{earlierOpen ? "▲" : "▼"}</span>
              </button>
              {earlierOpen && (
                <div className="flex flex-col gap-1 border-t border-slate-200 px-2 pb-2 pt-1">
                  {earlier.map((n) => {
                    const x = tally(n.ideas ?? []);
                    const on = openRun === n.id;
                    return (
                      <div key={n.id} className={`overflow-hidden rounded-md border bg-white ${on ? "border-slate-400" : "border-slate-200"}`}>
                        <button
                          type="button"
                          aria-expanded={on}
                          onClick={() => toggleRun(n.id)}
                          className="flex w-full items-center gap-2 px-2 py-1.5 text-left"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            <span className="font-semibold text-slate-800">{runTitle(n)}</span>
                            <span className={`ml-1.5 rounded px-1 py-0.5 text-[10px] font-bold ${leanTone(n.lean)}`}>{n.lean}</span>
                          </span>
                          <span className="flex flex-wrap items-center gap-1">
                            {n.ideas?.length
                              ? <>{badge(x.win, "win", "bg-emerald-100 text-emerald-900")}{badge(x.lose, "lose", "bg-rose-100 text-rose-900")}{badge(x.open, "open", "bg-slate-100 text-slate-700")}</>
                              : null}
                          </span>
                          <span className="text-slate-400" aria-hidden>{on ? "▲" : "▼"}</span>
                        </button>
                        {on && renderRunBody(n)}
                      </div>
                    );
                  })}
                  {notes.length > 1 && (
                    <div className="mt-2 border-t border-slate-200 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (confirm("Delete ALL saved runs and ideas? This cannot be undone.")) save([]);
                        }}
                        className="text-[11px] font-bold text-rose-700 underline"
                      >
                        Delete all saved runs
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Tracking dashboard — nested collapse so it does not dominate */}
          {allIdeas.length > 0 && (
            <div className="rounded-lg border border-slate-200">
              <button
                type="button"
                aria-expanded={dashOpen}
                onClick={() => { scrollLock.current = window.scrollY; setDashOpen(!dashOpen); }}
                className="flex w-full items-center justify-between px-2.5 py-2 text-left"
              >
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                  Tracking overview <span className="font-normal normal-case text-slate-400">({allIdeas.length} ideas)</span>
                </span>
                <span className="text-slate-400" aria-hidden>{dashOpen ? "▲" : "▼"}</span>
              </button>
              {dashOpen && (
                <div className="flex flex-col gap-3 border-t border-slate-100 bg-slate-50/60 p-2">
                  {allIdeas.some((t) => t.reversed) && tiles("Reversed ideas", allIdeas.filter((t) => t.reversed), "text-violet-700")}
                  {tiles("All ideas", allIdeas, "text-slate-800")}
                  <div className="flex flex-col gap-1">
                    <p className="text-[11px] font-bold text-slate-600">By type</p>
                    {statsAll.map((x) => {
                      const on = openGroup === x.g;
                      return (
                        <div key={x.g}>
                          <button
                            type="button"
                            aria-expanded={on}
                            onClick={() => { scrollLock.current = window.scrollY; setOpenGroup(on ? null : x.g); }}
                            className={`flex w-full flex-wrap items-center justify-between gap-1 rounded border px-2 py-1 text-left ${on ? "border-indigo-400 bg-white" : "border-slate-200 bg-white"}`}
                          >
                            <b className="text-[11px]">{x.g}</b>
                            <span className="flex flex-wrap items-center gap-1">
                              {badge(x.win, "win", "bg-emerald-100 text-emerald-900")}
                              {badge(x.be, "be", "bg-amber-100 text-amber-900")}
                              {badge(x.lose, "lose", "bg-rose-100 text-rose-900")}
                              {badge(x.open, "open", "bg-slate-200 text-slate-800")}
                            </span>
                          </button>
                          {on && (
                            <div className="mt-1 flex flex-col gap-1">
                              {entries.filter((e) => ideaGroupOf(e.t) === x.g).map(({ n, t }) => (
                                <Outcome
                                  key={t.id}
                                  t={t}
                                  ctx={entryCtxByName.get(t.name)}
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
                  </div>
                  <p className="text-[10px] leading-snug text-slate-500">
                    Check looks at unfinished ideas only. Finished = TP (WIN), SL (LOSE), or break-even stop after TP1. Older than 10 days cannot be checked. Use Reverse for the opposite side; Delete this idea to drop one without removing the run.
                  </p>
                </div>
              )}
            </div>
          )}

          <p className="mt-3 text-[10px] leading-snug text-slate-400">
            Rule-based note from your data only — not a prediction. Last {MAX_NOTES} runs kept in this browser.
          </p>
        </div>
      )}
    </section>
  );
}
