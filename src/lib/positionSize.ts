export const BUDGET_USDT = 10; // fixed margin per trade
const MMR = 0.005; // assumed maintenance margin rate, for the liquidation estimate only
export const BREAK_EVEN_FEE = 0.0012; // assumed round-trip fee as a fraction of price (about 0.06% each way)
const SL_ATR = 1.5; // suggested stop distance in average hourly ranges
const SPREAD = 0.15; // suggested levels are shown as a range of plus or minus 15%
const WICK_BUFFER = 0.1; // the SL sits this share of the candle range beyond the wick tip
const MAX_SL_ATR = 2.5; // never put the suggested SL farther than this many average hourly ranges

export type Range = { lo: number; hi: number };
export type PlanInput = {
  budgetUsdt: number; leverage: number; entry: number; dir: "LONG" | "SHORT";
  atr?: number | null; // the coin's average hourly range, in USDT, used when you give no SL
  candle?: { high: number; low: number } | null; // the last completed 1H candle, so the SL and TP1 can respect its wick
  sl?: number; tp?: number; // optional own levels, used exactly
  mode: "isolated" | "cross";
};
export type PlanResult =
  | { ok: false; error: string }
  | {
      ok: true; side: "LONG" | "SHORT"; mode: "isolated" | "cross"; basis: "atr" | "manual"; atrPct: number | null;
      slBasis: "atr" | "wick" | "wick-capped" | "manual"; tp1Basis: "1R" | "wick";
      coins: number; marginUsdt: number; notionalUsdt: number;
      sl: Range; loss: Range; lossPct: Range;
      tp1: Range; tp1Gain: Range; breakEven: number; smallProfit: Range;
      tp: Range; gain: Range;
      liq: number | null; liqFirst: boolean;
    };

/** Rough trade plan: coins for a fixed margin, a stop, a first target to watch, and a final target, with rough ranges. */
export function planTrade(i: PlanInput): PlanResult {
  const err = (error: string): PlanResult => ({ ok: false, error });
  const { budgetUsdt: B, leverage: L, entry: E } = i;
  if (!(B > 0)) return err("Budget must be above 0.");
  if (!(L >= 1 && L <= 125)) return err("Leverage must be between 1 and 125.");
  if (!(E > 0)) return err("Enter a plan entry price (or pick a coin).");
  const g = i.dir === "LONG" ? 1 : -1;

  let risk: number, spread: number, basis: "atr" | "manual";
  let slBasis: "atr" | "wick" | "wick-capped" | "manual" = "atr";
  if (i.sl != null && !Number.isNaN(i.sl)) {
    if (!(i.sl > 0) || (E - i.sl) * g <= 0) return err(`Your SL must be ${g > 0 ? "below" : "above"} the entry for a ${i.dir}.`);
    risk = Math.abs(E - i.sl); spread = 0; basis = "manual"; slBasis = "manual";
  } else if (i.atr != null && i.atr > 0) {
    risk = SL_ATR * i.atr; spread = SPREAD; basis = "atr";
    const c = i.candle;
    if (c && c.high > c.low) {
      // Put the stop just beyond the wick tip when that is farther than the average-range stop, but not absurdly far
      const buf = WICK_BUFFER * (c.high - c.low);
      const wickRisk = g > 0 ? E - (c.low - buf) : c.high + buf - E;
      if (wickRisk > risk) {
        risk = Math.min(wickRisk, MAX_SL_ATR * i.atr);
        slBasis = wickRisk > MAX_SL_ATR * i.atr ? "wick-capped" : "wick";
      }
    }
  } else return err("No price range for this coin yet. Fetch prices and signals and pick the coin, or enter your own SL.");

  // Small-profit mode: TP1 early (~0.75R), final TP ~1.25R with a gap so BE-after-TP1 still has room.
  let reward = 1.25 * risk, rewardSpread = spread;
  if (i.tp != null && !Number.isNaN(i.tp)) {
    if (!(i.tp > 0) || (i.tp - E) * g <= 0) return err(`Your TP must be ${g > 0 ? "above" : "below"} the entry for a ${i.dir}.`);
    reward = Math.abs(i.tp - E); rewardSpread = 0;
  }

  const coins = (B * L) / E;
  // a price range at distance d from the entry; side +1 = toward profit, -1 = toward loss
  const band = (d: number, s: number, side: 1 | -1): Range => {
    const a = E + side * g * d * (1 - s), b = E + side * g * d * (1 + s);
    return { lo: Math.min(a, b), hi: Math.max(a, b) };
  };
  const money = (d: number, s: number): Range => ({ lo: coins * d * (1 - s), hi: coins * d * (1 + s) });
  // TP1 defaults to 0.75R; wick tip only when it sits between ~0.5R and ~0.9R (always below final TP)
  let tp1Dist = 0.75 * risk, tp1Basis: "1R" | "wick" = "1R";
  if (i.candle && i.candle.high > i.candle.low) {
    const tipDist = g > 0 ? i.candle.high - E : E - i.candle.low;
    if (tipDist >= 0.5 * risk && tipDist <= 0.9 * risk) { tp1Dist = tipDist; tp1Basis = "wick"; }
  }
  // Keep a minimum gap between TP1 and TP when levels are suggested (not manual TP)
  if (i.tp == null || Number.isNaN(i.tp)) {
    reward = Math.max(reward, tp1Dist + 0.35 * risk);
  }
  const sl = band(risk, spread, -1);
  if (sl.lo <= 0) return err("The suggested SL would be below zero. Enter your own SL.");
  const loss = money(risk, spread);
  const liq = L > 1 ? E * (1 - g * (1 / L - MMR)) : null;
  return {
    ok: true, side: i.dir, mode: i.mode, basis, slBasis, tp1Basis, atrPct: i.atr ? (i.atr / E) * 100 : null,
    coins, marginUsdt: B, notionalUsdt: B * L,
    sl, loss, lossPct: { lo: (loss.lo / B) * 100, hi: (loss.hi / B) * 100 },
    tp1: band(tp1Dist, spread, 1), tp1Gain: money(tp1Dist, spread), breakEven: E * (1 + g * BREAK_EVEN_FEE), smallProfit: band(0.25 * risk, spread, 1),
    tp: band(reward, rewardSpread, 1), gain: money(reward, rewardSpread),
    liq, liqFirst: liq != null && (g > 0 ? sl.lo <= liq : sl.hi >= liq),
  };
}
