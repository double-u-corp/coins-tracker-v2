export type Level = { side: "LONG" | "SHORT"; entry: number; sl: number; tp1: number; tp: number; be: number };
export type Bar = { ts: number; high: number; low: number; close: number };
export type Status = "OPEN" | "LOSE" | "BREAK EVEN" | "WIN";
export type Sim = {
  status: Status;
  tp1Hit: boolean; // TP1 was touched, so the SL moved to break-even
  running: boolean; // TP1 was hit and neither break-even nor TP has been reached yet
  ambiguous: boolean; // one candle touched two levels, so the order is a guess (counted against you)
  at: number | null; // candle time of the final event
  price: number | null; // latest price in the data
  r: number; // result in units of the risk (SL distance): LOSE -1, BREAK EVEN 0, WIN about +2
};

/**
 * Walks forward through candles after the entry and reports which level was reached first.
 * SL first = LOSE. TP1 first = the SL moves to break-even: BREAK EVEN if price comes back to it, WIN if TP is reached.
 * When one candle touches two levels the order is unknown, so the worse outcome is assumed.
 */
export function simulateIdea(l: Level, bars: Bar[]): Sim {
  const g = l.side === "LONG" ? 1 : -1;
  const risk = Math.abs(l.entry - l.sl) || 1;
  const adverse = (b: Bar, level: number) => (g > 0 ? b.low <= level : b.high >= level);
  const favorable = (b: Bar, level: number) => (g > 0 ? b.high >= level : b.low <= level);
  const last = bars.length ? bars[bars.length - 1] : null;
  const price = last ? last.close : null;
  const end = (status: Status, at: number, ambiguous: boolean, tp1Hit: boolean): Sim => ({
    status, tp1Hit, running: false, ambiguous, at, price,
    r: status === "LOSE" ? -1 : status === "WIN" ? Math.abs(l.tp - l.entry) / risk : 0,
  });

  let tp1Hit = false;
  for (const b of bars) {
    if (!tp1Hit) {
      const sl = adverse(b, l.sl), t1 = favorable(b, l.tp1), t = favorable(b, l.tp);
      if (sl) return end("LOSE", b.ts, t1 || t, false);
      if (t) return end("WIN", b.ts, false, true);
      if (t1) {
        tp1Hit = true;
        if (adverse(b, l.be)) return end("BREAK EVEN", b.ts, true, true); // it may have come back to break-even in the same candle
      }
    } else {
      const be = adverse(b, l.be), t = favorable(b, l.tp);
      if (be) return end("BREAK EVEN", b.ts, t, true);
      if (t) return end("WIN", b.ts, false, true);
    }
  }
  if (tp1Hit) return { status: "BREAK EVEN", tp1Hit: true, running: true, ambiguous: false, at: null, price, r: 0 };
  return { status: "OPEN", tp1Hit: false, running: false, ambiguous: false, at: null, price, r: price == null ? 0 : (g * (price - l.entry)) / risk };
}

/** Checks that the levels make sense for the side: a long needs SL < entry < TP1 < TP, a short the reverse. */
export function checkLevels(l: Level): string | null {
  const nums = [l.entry, l.sl, l.tp1, l.tp];
  if (nums.some((x) => !Number.isFinite(x) || x <= 0)) return "Enter a price above 0 in every box.";
  const ok = l.side === "LONG" ? l.sl < l.entry && l.entry < l.tp1 && l.tp1 < l.tp : l.sl > l.entry && l.entry > l.tp1 && l.tp1 > l.tp;
  return ok ? null : l.side === "LONG" ? "For a long the order must be SL, then entry, then TP1, then TP, from low to high." : "For a short the order must be SL, then entry, then TP1, then TP, from high to low.";
}
