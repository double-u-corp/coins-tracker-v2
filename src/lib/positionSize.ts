const MMR = 0.005; // assumed maintenance margin rate, for the liquidation estimate only

export type SizeInput = {
  budgetUsdt: number; leverage: number; entry: number; sl: number; tp?: number; // all prices in USDT
  mode: "isolated" | "cross";
};
type TpResult = null | { wrongSide: true } | { wrongSide: false; profitUsdt: number; rr: number };
export type SizeResult =
  | { ok: false; error: string }
  | {
      ok: true; side: "LONG" | "SHORT"; coins: number; marginUsdt: number; notionalUsdt: number;
      lossUsdt: number; lossPct: number; liq: number | null; liqFirst: boolean; mode: "isolated" | "cross";
      tp: TpResult;
    };

/** How many coins a fixed USDT margin buys at the chosen leverage, and what the stop loss costs. */
export function sizePosition(i: SizeInput): SizeResult {
  const err = (error: string): SizeResult => ({ ok: false, error });
  const { budgetUsdt: B, leverage: L, entry: E, sl: S, tp: T } = i;
  if (!(B > 0)) return err("Budget must be above 0.");
  if (!(L >= 1 && L <= 125)) return err("Leverage must be between 1 and 125.");
  if (!(E > 0) || !(S > 0)) return err("Enter a plan entry price and a plan SL price.");
  if (E === S) return err("Entry and SL cannot be the same price.");
  const side = S < E ? "LONG" : "SHORT";
  const dir = side === "LONG" ? 1 : -1;
  const coins = (B * L) / E;
  const loss = coins * Math.abs(E - S);
  const liq = L > 1 ? E * (1 - dir * (1 / L - MMR)) : null;
  const liqFirst = liq != null && (side === "LONG" ? S <= liq : S >= liq);
  let tp: TpResult = null;
  if (T != null && T > 0) {
    tp = (side === "LONG" ? T <= E : T >= E)
      ? { wrongSide: true }
      : { wrongSide: false, profitUsdt: coins * Math.abs(T - E), rr: Math.abs(T - E) / Math.abs(E - S) };
  }
  return { ok: true, side, coins, marginUsdt: B, notionalUsdt: B * L, lossUsdt: loss, lossPct: (loss / B) * 100, liq, liqFirst, mode: i.mode, tp };
}
